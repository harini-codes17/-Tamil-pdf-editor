import base64
import math
import re
from typing import Optional
import pymupdf
from ..security import AppError, hex_to_rgb_float
from .pdf_core import open_pdf_checked

_SAFE_LINK_URI_RE = re.compile(r"^(?:https?://|mailto:|#page=)", re.IGNORECASE)


def _validate_link_uri(raw_uri: object) -> str:
    uri = str(raw_uri).strip()
    if not uri or any(ord(ch) < 32 or ord(ch) == 127 for ch in uri) or not _SAFE_LINK_URI_RE.match(uri):
        raise AppError(
            400,
            "INVALID_LINK_URI",
            "Link URI must start with http://, https://, or mailto:.",
        )
    return uri


def _require_int(val, field: str) -> int:
    if isinstance(val, bool):
        raise AppError(400, "INVALID_REQUEST_PARAMS", f"'{field}' must be an integer.")
    if isinstance(val, int):
        return val
    if isinstance(val, float) and val.is_integer():
        return int(val)
    if isinstance(val, str):
        s = val.strip()
        if s.lstrip("+-").isdigit():
            return int(s)
    raise AppError(400, "INVALID_REQUEST_PARAMS", f"'{field}' must be an integer.")


def _require_float(val, field: str) -> float:
    if isinstance(val, bool):
        raise AppError(400, "INVALID_REQUEST_PARAMS", f"'{field}' must be a number.")
    try:
        f = float(val)
    except (TypeError, ValueError):
        raise AppError(400, "INVALID_REQUEST_PARAMS", f"'{field}' must be a number.")
    if not math.isfinite(f):
        raise AppError(400, "INVALID_REQUEST_PARAMS", f"'{field}' must be a finite number.")
    return f


FONT_MAP = {
    "Helvetica": "helv",
    "Arial": "helv",
    "Inter": "helv",
    "Times": "tiro",
    "Times New Roman": "tiro",
    "Courier": "cour",
    "Courier New": "cour",
    "helv": "helv",
    "tiro": "tiro",
    "cour": "cour",
    "symb": "symb",
}


def _decode_data_url(data_url: str) -> bytes:
    if not data_url:
        return b""
    if "," in data_url and data_url.startswith("data:"):
        _, b64 = data_url.split(",", 1)
    else:
        b64 = data_url
    return base64.b64decode(b64)


def commit_editor_operations(
    pdf_bytes: bytes,
    operations: list[dict],
    bookmarks: Optional[list[dict]] = None,
    metadata: Optional[dict] = None,
    password: Optional[str] = None,
) -> tuple[bytes, dict]:
    """
    Applies real PDF mutations from the browser editor workspace.
    Supports all 14 operation types:
      text_add, text_replace, draw_path, shape, markup, sticky_note,
      image, signature, stamp, link, form_field, redact_box, page_rotate, page_delete
    """
    doc = open_pdf_checked(pdf_bytes, password)
    applied = 0
    errors = []
    redact_pages = set()
    delete_pages = set()

    try:
        for op in operations:
            if not isinstance(op, dict):
                raise AppError(400, "INVALID_REQUEST_PARAMS", "Each operation must be an object.")
            otype = op.get("type", "")
            p_num = _require_int(op.get("page", 1), "page")
            if otype == "page_delete":
                if 1 <= p_num <= doc.page_count:
                    delete_pages.add(p_num - 1)
                    applied += 1
                continue
            if p_num < 1 or p_num > doc.page_count:
                continue
            page = doc[p_num - 1]
            try:
                if otype == "text_add":
                    x = float(op.get("x", 50))
                    y = float(op.get("y", 50))
                    w = max(30.0, float(op.get("width", 220)))
                    h = max(20.0, float(op.get("height", 80)))
                    txt = str(op.get("text", ""))
                    if not txt:
                        continue
                    fname = FONT_MAP.get(op.get("font", "Helvetica"), "helv")
                    fsize = max(6.0, min(96.0, float(op.get("fontSize", 14))))
                    rgb = hex_to_rgb_float(op.get("color"), (0.0, 0.0, 0.0))
                    align_map = {"left": 0, "center": 1, "right": 2, "justify": 3}
                    align = align_map.get(str(op.get("align", "left")).lower(), 0)
                    rect = pymupdf.Rect(x, y, x + w, y + h)
                    rc = page.insert_textbox(
                        rect, txt, fontsize=fsize, fontname=fname, color=rgb, align=align, overlay=True
                    )
                    if rc < 0:
                        page.insert_text(
                            pymupdf.Point(x, y + fsize), txt, fontsize=fsize, fontname=fname, color=rgb, overlay=True
                        )
                    applied += 1

                elif otype == "text_replace":
                    rv = op.get("rect")
                    if not rv or len(rv) != 4:
                        continue
                    rect = pymupdf.Rect(*[float(v) for v in rv])
                    bg = hex_to_rgb_float(op.get("fill"), (1.0, 1.0, 1.0))
                    page.add_redact_annot(rect, fill=bg)
                    page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE)
                    txt = str(op.get("text", ""))
                    if txt:
                        fname = FONT_MAP.get(op.get("font", "Helvetica"), "helv")
                        fsize = max(6.0, min(96.0, float(op.get("fontSize", 12))))
                        rgb = hex_to_rgb_float(op.get("color"), (0.0, 0.0, 0.0))
                        align_map = {"left": 0, "center": 1, "right": 2, "justify": 3}
                        align = align_map.get(str(op.get("align", "left")).lower(), 0)
                        box = pymupdf.Rect(
                            rect.x0, rect.y0, max(rect.x1, rect.x0 + 40), rect.y1 + max(18.0, fsize * 1.5)
                        )
                        rc = page.insert_textbox(
                            box, txt, fontsize=fsize, fontname=fname, color=rgb, align=align, overlay=True
                        )
                        if rc < 0:
                            page.insert_text(
                                pymupdf.Point(rect.x0, rect.y0 + fsize),
                                txt,
                                fontsize=fsize,
                                fontname=fname,
                                color=rgb,
                                overlay=True,
                            )
                    applied += 1

                elif otype == "draw_path":
                    pts = op.get("points", [])
                    if len(pts) < 2:
                        continue
                    rgb = hex_to_rgb_float(op.get("color"), (0.0, 0.5, 1.0))
                    width = max(0.5, min(60.0, float(op.get("width", 2.5))))
                    opacity = max(0.05, min(1.0, float(op.get("opacity", 1.0))))
                    if op.get("highlighter"):
                        opacity = min(opacity, 0.4)
                        width = max(width, 10.0)
                    shape = page.new_shape()
                    p0 = pymupdf.Point(float(pts[0][0]), float(pts[0][1]))
                    for pt in pts[1:]:
                        p1 = pymupdf.Point(float(pt[0]), float(pt[1]))
                        shape.draw_line(p0, p1)
                        p0 = p1
                    shape.finish(color=rgb, width=width, stroke_opacity=opacity, lineCap=1, lineJoin=1)
                    shape.commit(overlay=True)
                    applied += 1

                elif otype == "shape":
                    st = str(op.get("shape", "rect")).lower()
                    rgb = hex_to_rgb_float(op.get("color"), (0.0, 0.4, 0.9))
                    fill_hex = op.get("fillColor")
                    fill_rgb = hex_to_rgb_float(fill_hex) if fill_hex and fill_hex != "transparent" else None
                    sw = max(0.5, min(30.0, float(op.get("strokeWidth", 2.0))))
                    opacity = max(0.05, min(1.0, float(op.get("opacity", 1.0))))
                    shape = page.new_shape()
                    if st == "rect":
                        r = pymupdf.Rect(
                            float(op["x"]),
                            float(op["y"]),
                            float(op["x"]) + float(op["width"]),
                            float(op["y"]) + float(op["height"]),
                        )
                        shape.draw_rect(r)
                        shape.finish(color=rgb, fill=fill_rgb, width=sw, stroke_opacity=opacity, fill_opacity=opacity)
                    elif st == "ellipse":
                        r = pymupdf.Rect(
                            float(op["x"]),
                            float(op["y"]),
                            float(op["x"]) + float(op["width"]),
                            float(op["y"]) + float(op["height"]),
                        )
                        shape.draw_oval(r)
                        shape.finish(color=rgb, fill=fill_rgb, width=sw, stroke_opacity=opacity, fill_opacity=opacity)
                    elif st in ("line", "arrow"):
                        p1 = pymupdf.Point(float(op["x"]), float(op["y"]))
                        p2 = pymupdf.Point(
                            float(op.get("x2", op["x"] + op.get("width", 50))),
                            float(op.get("y2", op["y"] + op.get("height", 0))),
                        )
                        shape.draw_line(p1, p2)
                        if st == "arrow":
                            ang = math.atan2(p2.y - p1.y, p2.x - p1.x)
                            head = max(8.0, sw * 3.8)
                            a1 = pymupdf.Point(p2.x - head * math.cos(ang - 0.45), p2.y - head * math.sin(ang - 0.45))
                            a2 = pymupdf.Point(p2.x - head * math.cos(ang + 0.45), p2.y - head * math.sin(ang + 0.45))
                            shape.draw_line(p2, a1)
                            shape.draw_line(p2, a2)
                        shape.finish(color=rgb, width=sw, stroke_opacity=opacity, lineCap=1)
                    shape.commit(overlay=True)
                    applied += 1

                elif otype == "markup":
                    rv = op.get("rect")
                    if not rv or len(rv) != 4:
                        continue
                    r = pymupdf.Rect(*[float(v) for v in rv])
                    sub = str(op.get("subtype", "highlight")).lower()
                    rgb = hex_to_rgb_float(op.get("color"), (1.0, 0.92, 0.23))
                    opacity = max(0.1, min(1.0, float(op.get("opacity", 0.45))))
                    if sub == "highlight":
                        annot = page.add_highlight_annot(r)
                        annot.set_colors(stroke=rgb)
                        annot.set_opacity(opacity)
                        annot.update()
                    elif sub == "underline":
                        annot = page.add_underline_annot(r)
                        annot.set_colors(stroke=rgb)
                        annot.update()
                    elif sub == "squiggly":
                        annot = page.add_squiggly_annot(r)
                        annot.set_colors(stroke=rgb)
                        annot.update()
                    elif sub == "strikeout":
                        annot = page.add_strikeout_annot(r)
                        annot.set_colors(stroke=rgb)
                        annot.update()
                    applied += 1

                elif otype == "sticky_note":
                    x = float(op.get("x", 50))
                    y = float(op.get("y", 50))
                    txt = str(op.get("text", "")).strip()
                    author = str(op.get("author", "Chuvadi Studio User"))
                    annot = page.add_text_annot(pymupdf.Point(x, y), txt or "Note")
                    annot.set_info(title=author, content=txt or "Note")
                    annot.update()
                    applied += 1

                elif otype in ("image", "signature"):
                    raw = _decode_data_url(op.get("dataUrl", ""))
                    if not raw:
                        continue
                    x = float(op.get("x", 40))
                    y = float(op.get("y", 40))
                    w = max(10.0, float(op.get("width", 140)))
                    h = max(10.0, float(op.get("height", 60)))
                    r = pymupdf.Rect(x, y, x + w, y + h)
                    page.insert_image(r, stream=raw, rotate=int(op.get("rotate", 0)), overlay=True)
                    applied += 1

                elif otype == "stamp":
                    x = float(op.get("x", 50))
                    y = float(op.get("y", 50))
                    w = max(60.0, float(op.get("width", 150)))
                    h = max(24.0, float(op.get("height", 44)))
                    txt = str(op.get("text", "APPROVED")).upper()
                    rgb = hex_to_rgb_float(op.get("color"), (0.86, 0.15, 0.15))
                    opacity = max(0.15, min(1.0, float(op.get("opacity", 0.85))))
                    r = pymupdf.Rect(x, y, x + w, y + h)
                    sh = page.new_shape()
                    sh.draw_rect(r)
                    sh.finish(color=rgb, width=2.2, stroke_opacity=opacity)
                    sh.commit(overlay=True)
                    fs = min(22.0, max(9.0, h * 0.45))
                    tw = pymupdf.get_text_length(txt, fontname="helv", fontsize=fs)
                    page.insert_text(
                        pymupdf.Point(x + (w - tw) / 2, y + (h + fs * 0.72) / 2),
                        txt,
                        fontsize=fs,
                        fontname="helv",
                        color=rgb,
                        fill_opacity=opacity,
                        overlay=True,
                    )
                    applied += 1

                elif otype == "link":
                    validated_uri = _validate_link_uri(op["uri"]) if op.get("uri") else None
                    rv = op.get("rect")
                    if not rv or len(rv) != 4:
                        continue
                    r = pymupdf.Rect(*[float(v) for v in rv])
                    if op.get("kind") == "goto" and op.get("targetPage"):
                        page.insert_link({
                            "kind": pymupdf.LINK_GOTO,
                            "from": r,
                            "page": max(0, int(op["targetPage"]) - 1),
                        })
                    elif validated_uri is not None:
                        page.insert_link({
                            "kind": pymupdf.LINK_URI,
                            "from": r,
                            "uri": validated_uri,
                        })
                    applied += 1

                elif otype == "form_field":
                    rv = op.get("rect")
                    if not rv or len(rv) != 4:
                        continue
                    r = pymupdf.Rect(*[float(v) for v in rv])
                    ft = str(op.get("fieldType", "text")).lower()
                    w = pymupdf.Widget()
                    w.rect = r
                    w.field_name = str(op.get("name") or f"field_{p_num}_{applied+1}")
                    if ft == "checkbox":
                        w.field_type = pymupdf.PDF_WIDGET_TYPE_CHECKBOX
                        w.field_value = bool(op.get("value", False))
                    elif ft == "radio":
                        w.field_type = pymupdf.PDF_WIDGET_TYPE_RADIOBUTTON
                        w.field_value = bool(op.get("value", False))
                    elif ft in ("dropdown", "combobox"):
                        w.field_type = pymupdf.PDF_WIDGET_TYPE_COMBOBOX
                        w.choice_values = [str(o) for o in (op.get("options") or ["Option 1", "Option 2"])]
                        w.field_value = str(op.get("value") or (w.choice_values[0] if w.choice_values else ""))
                    elif ft == "listbox":
                        w.field_type = pymupdf.PDF_WIDGET_TYPE_LISTBOX
                        w.choice_values = [str(o) for o in (op.get("options") or ["Item 1", "Item 2"])]
                    elif ft == "signature":
                        w.field_type = pymupdf.PDF_WIDGET_TYPE_SIGNATURE
                    else:
                        w.field_type = pymupdf.PDF_WIDGET_TYPE_TEXT
                        w.field_value = str(op.get("value") or "")
                    w.border_color = (0.05, 0.11, 0.24)
                    w.border_width = 1.0
                    w.fill_color = (0.97, 0.99, 1.0)
                    page.add_widget(w)
                    applied += 1

                elif otype == "redact_box":
                    rv = op.get("rect")
                    if not rv or len(rv) != 4:
                        continue
                    r = pymupdf.Rect(*[float(v) for v in rv])
                    fill = hex_to_rgb_float(op.get("color"), (0.0, 0.0, 0.0))
                    lum = 0.299 * fill[0] + 0.587 * fill[1] + 0.114 * fill[2]
                    tcol = (1.0, 1.0, 1.0) if lum < 0.5 else (0.0, 0.0, 0.0)
                    page.add_redact_annot(
                        r,
                        text=op.get("overlayText") or None,
                        fill=fill,
                        text_color=tcol,
                    )
                    redact_pages.add(p_num - 1)
                    applied += 1

                elif otype == "page_rotate":
                    deg = _require_int(op.get("degrees", 90), "degrees")
                    page.set_rotation((page.rotation + deg) % 360)
                    applied += 1
            except AppError:
                raise
            except Exception as exc:
                errors.append(f"op '{otype}' on page {p_num}: {str(exc)[:120]}")

        for idx in redact_pages:
            doc[idx].apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_REMOVE)

        if bookmarks is not None:
            toc = []
            for bm in bookmarks:
                if not isinstance(bm, dict):
                    raise AppError(400, "INVALID_REQUEST_PARAMS", "Each bookmark must be an object.")
                lvl = max(1, _require_int(bm.get("level", 1), "bookmark.level"))
                title = str(bm.get("title", "")).strip() or "Bookmark"
                pg = max(1, min(doc.page_count, _require_int(bm.get("page", 1), "bookmark.page")))
                toc.append([lvl, title, pg])
            doc.set_toc(toc)

        if metadata is not None:
            cur = dict(doc.metadata or {})
            for k in ("title", "author", "subject", "keywords", "creator", "producer"):
                if k in metadata and metadata[k] is not None:
                    cur[k] = str(metadata[k])
            doc.set_metadata(cur)

        for idx in sorted(delete_pages, reverse=True):
            if doc.page_count > 1:
                doc.delete_page(idx)

        out_bytes = doc.tobytes(garbage=3, deflate=True)
        return out_bytes, {"operations_applied": applied, "errors": errors, "page_count": doc.page_count}
    finally:
        doc.close()
