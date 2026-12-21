import base64
import math
import re
from typing import Optional
import pymupdf
from ..security import AppError, hex_to_rgb_float
from .pdf_core import open_pdf_checked
from .tamil_pdf_fonts import (
    clean_font_family,
    measure_shaped_text_width,
    needs_unicode_shaping,
    overlay_shaped_tamil_text,
    resolve_font_for_text,
)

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


def _build_page_font_index(page: pymupdf.Page) -> dict[str, tuple[int, str]]:
    """Map font name/basefont lowercased -> (xref, clean_basefont)."""
    index: dict[str, tuple[int, str]] = {}
    try:
        for f in page.get_fonts(full=True) or []:
            xref = int(f[0] or 0)
            raw_bf = str(f[3] or f[4] or "").strip()
            clean_bf = raw_bf.split("+", 1)[1] if "+" in raw_bf else raw_bf
            fam, _, _ = clean_font_family(clean_bf)
            for key in (raw_bf, clean_bf, str(f[4] or ""), fam):
                if key:
                    index.setdefault(key.lower(), (xref, clean_bf))
    except Exception:
        pass
    return index


def _inspect_span_context(
    page: pymupdf.Page,
    rect: pymupdf.Rect,
    span_id: Optional[str] = None,
) -> dict:
    """
    Inspect existing spans on `page` before redaction to capture:
      - matched target span's font, xref, size, color, bold, italic, origin
      - containing block bbox
      - nearest sibling spans (left, right, above, below) for collision-free redaction & reflow
    """
    font_index = _build_page_font_index(page)
    td = page.get_text("dict")
    all_spans: list[dict] = []
    block_idx = 0
    for b in td.get("blocks", []):
        if b.get("type") != 0:
            continue
        b_bbox = pymupdf.Rect(b.get("bbox", [0, 0, 0, 0]))
        raw_items: list[dict] = []
        for ln in b.get("lines", []):
            for sp in ln.get("spans", []):
                t = sp.get("text", "")
                if not t:
                    continue
                sb = pymupdf.Rect(sp.get("bbox", [0, 0, 0, 0]))
                so = sp.get("origin", [sb.x0, sb.y1])
                raw_items.append({
                    "sp": sp,
                    "bbox": sb,
                    "origin_y": float(so[1]) if len(so) >= 2 else float(sb.y1),
                    "x0": sb.x0,
                    "size": float(sp.get("size", 11.0)),
                })
        if not raw_items:
            continue
        raw_items.sort(key=lambda it: (round(it["origin_y"], 1), it["x0"]))
        vis_lines: list[list[dict]] = []
        for it in raw_items:
            if not vis_lines or abs(it["origin_y"] - vis_lines[-1][0]["origin_y"]) > max(2.5, vis_lines[-1][0]["size"] * 0.45):
                vis_lines.append([it])
            else:
                vis_lines[-1].append(it)

        for l_idx, vline in enumerate(vis_lines):
            vline.sort(key=lambda it: it["x0"])
            for s_idx, it in enumerate(vline):
                sp = it["sp"]
                sid = f"p{page.number + 1}_b{block_idx}_l{l_idx}_s{s_idx}"
                all_spans.append({
                    "span_id": sid,
                    "bbox": it["bbox"],
                    "origin_y": it["origin_y"],
                    "sp": sp,
                    "block_bbox": b_bbox,
                    "line_index": l_idx,
                })
        block_idx += 1

    target = None
    if span_id:
        for item in all_spans:
            if item["span_id"] == span_id:
                target = item
                break
    if target is None:
        best_area = 0.0
        for item in all_spans:
            inter = item["bbox"] & rect
            if not inter.is_empty:
                area = inter.width * inter.height
                if area > best_area:
                    best_area = area
                    target = item

    ctx: dict = {
        "origin_y": None,
        "font": None,
        "font_xref": None,
        "size": None,
        "color_rgb": None,
        "bold": None,
        "italic": None,
        "block_bbox": None,
        "target_bbox": None,
        "right_sib_x0": None,
        "left_sib_x1": None,
        "above_sib_y1": None,
        "below_sib_y0": None,
    }
    if target is not None:
        sp = target["sp"]
        sp_font = str(sp.get("font") or "")
        sp_clean = sp_font.split("+", 1)[1] if "+" in sp_font else sp_font
        sp_fam, nb, ni = clean_font_family(sp_clean)
        flags = int(sp.get("flags", 0))
        c_int = int(sp.get("color", 0))
        fx_info = font_index.get(sp_clean.lower()) or font_index.get(sp_fam.lower())

        ctx["origin_y"] = target["origin_y"]
        ctx["font"] = sp_clean or sp_font
        ctx["font_xref"] = fx_info[0] if fx_info else None
        ctx["size"] = float(sp.get("size", 12.0))
        ctx["color_rgb"] = (
            ((c_int >> 16) & 255) / 255.0,
            ((c_int >> 8) & 255) / 255.0,
            (c_int & 255) / 255.0,
        )
        ctx["bold"] = bool(flags & 16) or nb
        ctx["italic"] = bool(flags & 2) or ni
        ctx["block_bbox"] = target["block_bbox"]
        ctx["target_bbox"] = target["bbox"]

        tb = target["bbox"]
        tol_y = max(3.0, ctx["size"] * 0.45)
        for item in all_spans:
            if item is target:
                continue
            sb = item["bbox"]
            # Same visual baseline?
            if abs(item["origin_y"] - target["origin_y"]) <= tol_y:
                if sb.x0 >= tb.x1 - 1.5:
                    if ctx["right_sib_x0"] is None or sb.x0 < ctx["right_sib_x0"]:
                        ctx["right_sib_x0"] = sb.x0
                elif sb.x1 <= tb.x0 + 1.5:
                    if ctx["left_sib_x1"] is None or sb.x1 > ctx["left_sib_x1"]:
                        ctx["left_sib_x1"] = sb.x1
            else:
                # Check horizontal overlap for vertical neighbors
                if sb.x1 > rect.x0 + 1.0 and sb.x0 < rect.x1 - 1.0:
                    if sb.y1 <= tb.y0 + 1.5:
                        if ctx["above_sib_y1"] is None or sb.y1 > ctx["above_sib_y1"]:
                            ctx["above_sib_y1"] = sb.y1
                    elif sb.y0 >= tb.y1 - 1.5:
                        if ctx["below_sib_y0"] is None or sb.y0 < ctx["below_sib_y0"]:
                            ctx["below_sib_y0"] = sb.y0
    return ctx


def _resolve_redact_fill(op: dict) -> tuple[float, float, float] | bool:
    """
    Preserve colored banners / table cells when `fill` is null/transparent/omitted,
    while honoring explicit hex colors when supplied.
    """
    if "fill" not in op:
        return False
    raw = op.get("fill")
    if raw is None:
        return False
    if isinstance(raw, str) and raw.strip().lower() in ("", "none", "transparent", "null"):
        return False
    return hex_to_rgb_float(raw, (1.0, 1.0, 1.0))


def _apply_single_text_replace(doc: pymupdf.Document, page: pymupdf.Page, op: dict) -> bool:
    rv = op.get("rect")
    if not rv or len(rv) != 4:
        return False
    rect = pymupdf.Rect(*[float(v) for v in rv])
    span_id = op.get("span_id")
    preserve_others = bool(op.get("preserve_other_spans", True))

    ctx = _inspect_span_context(page, rect, span_id=span_id)
    txt = str(op.get("text", ""))

    req_font_xref = op.get("fontXref") if op.get("fontXref") is not None else ctx["font_xref"]
    req_font_family = op.get("fontFamily") or op.get("font") or ctx["font"] or "Helvetica"
    req_font_name = op.get("font") or ctx["font"]
    req_bold = op.get("bold") if op.get("bold") is not None else ctx["bold"]
    req_italic = op.get("italic") if op.get("italic") is not None else ctx["italic"]
    fsize = max(6.0, min(96.0, float(op.get("fontSize") if op.get("fontSize") is not None else (ctx["size"] or 12.0))))
    default_rgb = ctx["color_rgb"] or (0.0, 0.0, 0.0)
    rgb = hex_to_rgb_float(op.get("color"), default_rgb) if op.get("color") else default_rgb
    align_map = {"left": 0, "center": 1, "right": 2, "justify": 3}
    align = align_map.get(str(op.get("align", "left")).lower(), 0)

    # Resolve font BEFORE redaction so embedded font bytes are extracted safely
    resolved_font = resolve_font_for_text(
        doc,
        font_xref=req_font_xref,
        font_name=req_font_name,
        font_family=req_font_family,
        bold=req_bold,
        italic=req_italic,
        text=txt,
    )

    redact_rect = pymupdf.Rect(rect)
    if preserve_others:
        tb = ctx["target_bbox"]
        if ctx["right_sib_x0"] is not None and ctx["right_sib_x0"] >= redact_rect.x0 + 4.0:
            redact_rect.x1 = min(redact_rect.x1, ctx["right_sib_x0"] - 0.1)
        if ctx["left_sib_x1"] is not None and ctx["left_sib_x1"] <= redact_rect.x1 - 4.0:
            redact_rect.x0 = max(redact_rect.x0, ctx["left_sib_x1"] + 0.1)
        if ctx["above_sib_y1"] is not None and ctx["above_sib_y1"] > redact_rect.y0 - 0.2:
            inset_top = min(0.5, max(0.0, ctx["above_sib_y1"] - redact_rect.y0 + 0.1))
            if tb is None or (redact_rect.y0 + inset_top) <= tb.y0 + 0.5:
                redact_rect.y0 += inset_top
        if ctx["below_sib_y0"] is not None and ctx["below_sib_y0"] < redact_rect.y1 + 0.2:
            inset_bot = min(0.5, max(0.0, redact_rect.y1 - ctx["below_sib_y0"] + 0.1))
            if tb is None or (redact_rect.y1 - inset_bot) >= tb.y1 - 0.5:
                redact_rect.y1 -= inset_bot

    redact_fill = _resolve_redact_fill(op)
    page.add_redact_annot(redact_rect, fill=redact_fill)
    page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE)

    if not txt:
        return True

    use_shaped = (
        needs_unicode_shaping(txt)
        or resolved_font.font_bytes is not None
        or resolved_font.source == "mupdf_noto_serif_tamil"
    )

    block_bbox = ctx["block_bbox"]
    page_right = page.rect.width - 24.0
    if ctx["right_sib_x0"] is not None:
        max_avail_x1 = max(rect.x1, ctx["right_sib_x0"] - 3.0)
        has_right_sib = True
    else:
        blk_x1 = block_bbox.x1 if block_bbox is not None else rect.x1
        max_avail_x1 = min(page_right, max(rect.x1, blk_x1, page.rect.width - 36.0))
        has_right_sib = False

    if use_shaped:
        text_w = measure_shaped_text_width(txt, resolved_font=resolved_font, font_size=fsize)
        if text_w <= rect.width + 2.5:
            target_box = pymupdf.Rect(rect.x0, rect.y0, max(rect.x1 + 3.0, rect.x0 + text_w + 2.0), rect.y1)
            single_line = True
        elif not has_right_sib and text_w <= (max_avail_x1 - rect.x0) + 2.5:
            target_box = pymupdf.Rect(rect.x0, rect.y0, min(page_right, rect.x0 + text_w + 4.0), rect.y1)
            single_line = True
        else:
            # Wrap cleanly within available width without colliding with sibling spans
            wrap_x1 = max(rect.x1, max_avail_x1) if not has_right_sib else max(rect.width + rect.x0, max_avail_x1)
            wrap_y1 = ctx["below_sib_y0"] - 2.0 if ctx["below_sib_y0"] is not None else max(rect.y1 + fsize * 3.0, page.rect.height - 24.0)
            target_box = pymupdf.Rect(rect.x0, rect.y0, wrap_x1, max(rect.y1 + fsize * 1.6, wrap_y1))
            single_line = False

        overlay_shaped_tamil_text(
            page,
            target_box,
            txt,
            resolved_font=resolved_font,
            font_size=fsize,
            color_rgb=rgb,
            align=align,
            target_baseline_y=ctx["origin_y"] if single_line else None,
            single_line=single_line,
        )
    else:
        fname = FONT_MAP.get(resolved_font.font_name, FONT_MAP.get(op.get("font", "Helvetica"), "helv"))
        box_x1 = max_avail_x1 if not has_right_sib else max(rect.x1, max_avail_x1)
        box = pymupdf.Rect(rect.x0, rect.y0, max(box_x1, rect.x0 + 40), rect.y1 + max(18.0, fsize * 1.5))
        rc = page.insert_textbox(box, txt, fontsize=fsize, fontname=fname, color=rgb, align=align, overlay=True)
        if rc < 0:
            base_y = ctx["origin_y"] if ctx["origin_y"] is not None else (rect.y0 + fsize)
            page.insert_text(
                pymupdf.Point(rect.x0, base_y),
                txt,
                fontsize=fsize,
                fontname=fname,
                color=rgb,
                overlay=True,
            )
    return True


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
                    fsize = max(6.0, min(96.0, float(op.get("fontSize", 14))))
                    rgb = hex_to_rgb_float(op.get("color"), (0.0, 0.0, 0.0))
                    align_map = {"left": 0, "center": 1, "right": 2, "justify": 3}
                    align = align_map.get(str(op.get("align", "left")).lower(), 0)
                    rect = pymupdf.Rect(x, y, x + w, y + h)

                    req_font_fam = op.get("fontFamily") or op.get("font")
                    req_font_xref = op.get("fontXref")
                    req_bold = op.get("bold")
                    req_italic = op.get("italic")
                    if (
                        needs_unicode_shaping(txt)
                        or req_font_xref is not None
                        or op.get("fontFamily") is not None
                        or (req_font_fam and req_font_fam not in FONT_MAP)
                    ):
                        rf = resolve_font_for_text(
                            doc,
                            font_xref=req_font_xref,
                            font_name=op.get("font"),
                            font_family=req_font_fam,
                            bold=req_bold,
                            italic=req_italic,
                            text=txt,
                        )
                        if rf.font_bytes is not None or rf.source == "mupdf_noto_serif_tamil" or needs_unicode_shaping(txt):
                            overlay_shaped_tamil_text(
                                page,
                                rect,
                                txt,
                                resolved_font=rf,
                                font_size=fsize,
                                color_rgb=rgb,
                                align=align,
                            )
                            applied += 1
                            continue

                    fname = FONT_MAP.get(op.get("font", "Helvetica"), "helv")
                    rc = page.insert_textbox(
                        rect, txt, fontsize=fsize, fontname=fname, color=rgb, align=align, overlay=True
                    )
                    if rc < 0:
                        page.insert_text(
                            pymupdf.Point(x, y + fsize), txt, fontsize=fsize, fontname=fname, color=rgb, overlay=True
                        )
                    applied += 1

                elif otype == "text_replace":
                    spans_arr = op.get("spans")
                    if isinstance(spans_arr, list) and spans_arr:
                        any_ok = False
                        for sp_op in spans_arr:
                            if isinstance(sp_op, dict):
                                merged_sp = {**op, **sp_op}
                                merged_sp.pop("spans", None)
                                if _apply_single_text_replace(doc, page, merged_sp):
                                    any_ok = True
                        if any_ok:
                            applied += 1
                    else:
                        if _apply_single_text_replace(doc, page, op):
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
