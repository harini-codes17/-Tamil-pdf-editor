import io
from typing import Optional
import pymupdf
from PIL import Image, UnidentifiedImageError

from ..security import AppError, hex_to_rgb_float, parse_page_range
from .pdf_core import open_pdf_checked
from .tamil_pdf_fonts import (
    clean_font_family,
    measure_shaped_text_width,
    needs_unicode_shaping,
    overlay_shaped_tamil_text,
    resolve_font_for_text,
)


COMPRESSION_PRESETS = {
    "smallest": {"max_dim": 900, "jpeg_quality": 42, "recompress": True},
    "balanced": {"max_dim": 1400, "jpeg_quality": 68, "recompress": True},
    "high_quality": {"max_dim": 2200, "jpeg_quality": 85, "recompress": True},
    "keep_original": {"max_dim": 0, "jpeg_quality": 95, "recompress": False},
}


def compress_pdf(
    pdf_bytes: bytes,
    preset: str = "balanced",
    password: Optional[str] = None,
) -> tuple[bytes, dict]:
    p = (preset or "balanced").lower()
    if p not in COMPRESSION_PRESETS:
        raise AppError(400, "INVALID_PRESET", f"Unknown compression preset: {preset}")
    cfg = COMPRESSION_PRESETS[p]
    orig_size = len(pdf_bytes)
    doc = open_pdf_checked(pdf_bytes, password)
    images_processed = 0
    try:
        if cfg["recompress"]:
            seen = set()
            for page in doc:
                for info in page.get_images(full=True):
                    xref = info[0]
                    if xref in seen:
                        continue
                    seen.add(xref)
                    try:
                        base = doc.extract_image(xref)
                        raw = base["image"]
                        im = Image.open(io.BytesIO(raw)).convert("RGB")
                        max_d = cfg["max_dim"]
                        if max_d and max(im.size) > max_d:
                            im.thumbnail((max_d, max_d), Image.Resampling.LANCZOS)
                        ibuf = io.BytesIO()
                        im.save(ibuf, format="JPEG", quality=cfg["jpeg_quality"], optimize=True)
                        new_raw = ibuf.getvalue()
                        if len(new_raw) < len(raw):
                            page.replace_image(xref, stream=new_raw)
                            images_processed += 1
                    except Exception:
                        continue
        out_bytes = doc.tobytes(
            garbage=4,
            deflate=True,
            deflate_images=True,
            deflate_fonts=True,
            clean=True,
        )
        new_size = len(out_bytes)
        saved_pct = round((1.0 - new_size / orig_size) * 100, 1) if orig_size > 0 else 0.0
        return out_bytes, {
            "preset": p,
            "original_size": orig_size,
            "compressed_size": new_size,
            "saved_percent": saved_pct,
            "images_recompressed": images_processed,
        }
    finally:
        doc.close()


def flatten_pdf(
    pdf_bytes: bytes,
    mode: str = "annotations",
    dpi: int = 150,
    password: Optional[str] = None,
) -> tuple[bytes, dict]:
    doc = open_pdf_checked(pdf_bytes, password)
    try:
        if mode == "rasterize":
            dpi = max(72, min(300, int(dpi)))
            out = pymupdf.open()
            try:
                for page in doc:
                    pix = page.get_pixmap(dpi=dpi, alpha=False)
                    np = out.new_page(width=page.rect.width, height=page.rect.height)
                    np.insert_image(np.rect, stream=pix.tobytes("jpeg", jpg_quality=90))
                data = out.tobytes(garbage=3, deflate=True)
                return data, {"mode": "rasterize", "pages": out.page_count, "dpi": dpi}
            finally:
                out.close()
        else:
            count = 0
            for page in doc:
                count += sum(1 for _ in (page.annots() or []))
                count += sum(1 for _ in (page.widgets() or []))
            doc.bake(annots=True, widgets=True)
            data = doc.tobytes(garbage=3, deflate=True)
            return data, {"mode": "annotations", "items_flattened": count, "pages": doc.page_count}
    finally:
        doc.close()


def apply_watermark(
    pdf_bytes: bytes,
    text: str = "CONFIDENTIAL",
    opacity: float = 0.25,
    angle: float = -45.0,
    font_size: float = 48.0,
    color: str = "#0D1B3E",
    position: str = "center",
    tile: bool = False,
    page_range: Optional[str] = None,
    image_bytes: Optional[bytes] = None,
    image_scale: float = 0.35,
    password: Optional[str] = None,
) -> bytes:
    opacity = max(0.05, min(1.0, float(opacity)))
    font_size = max(8.0, min(180.0, float(font_size)))
    rgb = hex_to_rgb_float(color, (0.05, 0.11, 0.24))
    doc = open_pdf_checked(pdf_bytes, password)
    try:
        pages = parse_page_range(page_range, doc.page_count)
        for idx in pages:
            page = doc[idx]
            r = page.rect
            if image_bytes:
                try:
                    im = Image.open(io.BytesIO(image_bytes))
                    im.load()
                    im = im.convert("RGBA")
                except (UnidentifiedImageError, OSError, ValueError, SyntaxError) as exc:
                    raise AppError(422, "CORRUPT_IMAGE", "Watermark image is corrupted or cannot be decoded.") from exc
                alpha = im.getchannel("A")
                alpha = alpha.point(lambda a: int(a * opacity))
                im.putalpha(alpha)
                ibuf = io.BytesIO()
                im.save(ibuf, format="PNG")
                w = r.width * max(0.05, min(1.0, float(image_scale)))
                h = w * (im.height / max(1, im.width))
                x0 = (r.width - w) / 2
                y0 = (r.height - h) / 2
                if position == "top-left":
                    x0, y0 = 24, 24
                elif position == "top-right":
                    x0, y0 = r.width - w - 24, 24
                elif position == "bottom-left":
                    x0, y0 = 24, r.height - h - 24
                elif position == "bottom-right":
                    x0, y0 = r.width - w - 24, r.height - h - 24
                page.insert_image(pymupdf.Rect(x0, y0, x0 + w, y0 + h), stream=ibuf.getvalue(), overlay=True)
            else:
                if not text or not text.strip():
                    continue
                if needs_unicode_shaping(text):
                    rf = resolve_font_for_text(doc, font_family="Nirmala UI", bold=True, text=text)
                    if tile:
                        wm_fs = font_size * 0.65
                        tw = max(40.0, measure_shaped_text_width(text, resolved_font=rf, font_size=wm_fs))
                        step_x = max(140.0, tw * 1.35)
                        step_y = max(110.0, wm_fs * 2.8)
                        side = max(tw + 24.0, wm_fs * 2.4) * 1.35
                        y = 60.0
                        while y < r.height + 60:
                            x = 40.0
                            while x < r.width + 40:
                                cx_t = x + tw / 2.0
                                cy_t = y
                                box = pymupdf.Rect(cx_t - side / 2, cy_t - side / 2, cx_t + side / 2, cy_t + side / 2)
                                overlay_shaped_tamil_text(
                                    page,
                                    box,
                                    text,
                                    resolved_font=rf,
                                    font_size=wm_fs,
                                    color_rgb=rgb,
                                    align=1,
                                    opacity=opacity,
                                    angle=float(angle),
                                    pivot=None,
                                    single_line=True,
                                    center_vertically=True,
                                )
                                x += step_x
                            y += step_y
                    else:
                        cx, cy = r.width / 2, r.height / 2
                        if position == "top":
                            cy = r.height * 0.2
                        elif position == "bottom":
                            cy = r.height * 0.8
                        tw = max(40.0, measure_shaped_text_width(text, resolved_font=rf, font_size=font_size))
                        side = max(tw + 32.0, font_size * 2.5) * 1.35
                        box = pymupdf.Rect(cx - side / 2, cy - side / 2, cx + side / 2, cy + side / 2)
                        overlay_shaped_tamil_text(
                            page,
                            box,
                            text,
                            resolved_font=rf,
                            font_size=font_size,
                            color_rgb=rgb,
                            align=1,
                            opacity=opacity,
                            angle=float(angle),
                            pivot=None,
                            single_line=True,
                            center_vertically=True,
                        )
                elif tile:
                    step_x = max(140.0, font_size * max(3, len(text)) * 0.55)
                    step_y = max(110.0, font_size * 2.8)
                    y = 60.0
                    while y < r.height + 60:
                        x = 40.0
                        while x < r.width + 40:
                            mat = pymupdf.Matrix(float(angle))
                            page.insert_text(
                                pymupdf.Point(x, y),
                                text,
                                fontsize=font_size * 0.65,
                                fontname="helv",
                                color=rgb,
                                fill_opacity=opacity,
                                morph=(pymupdf.Point(x, y), mat),
                                overlay=True,
                            )
                            x += step_x
                        y += step_y
                else:
                    cx, cy = r.width / 2, r.height / 2
                    if position == "top":
                        cy = r.height * 0.2
                    elif position == "bottom":
                        cy = r.height * 0.8
                    tw = pymupdf.get_text_length(text, fontname="helv", fontsize=font_size)
                    start = pymupdf.Point(cx - tw / 2, cy + font_size * 0.35)
                    pivot = pymupdf.Point(cx, cy)
                    mat = pymupdf.Matrix(float(angle))
                    page.insert_text(
                        start,
                        text,
                        fontsize=font_size,
                        fontname="helv",
                        color=rgb,
                        fill_opacity=opacity,
                        morph=(pivot, mat),
                        overlay=True,
                    )
        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()


def apply_header_footer_bates(
    pdf_bytes: bytes,
    header_left: str = "",
    header_center: str = "",
    header_right: str = "",
    footer_left: str = "",
    footer_center: str = "",
    footer_right: str = "",
    bates_enabled: bool = False,
    bates_prefix: str = "DOC-",
    bates_suffix: str = "",
    bates_start: int = 1,
    bates_digits: int = 6,
    bates_position: str = "footer_right",
    font_size: float = 9.0,
    color: str = "#334155",
    margin: float = 28.0,
    page_range: Optional[str] = None,
    password: Optional[str] = None,
) -> bytes:
    """Supports tokens: {page}, {total}, {bates}."""
    rgb = hex_to_rgb_float(color, (0.2, 0.25, 0.33))
    font_size = max(6.0, min(24.0, float(font_size)))
    margin = max(12.0, min(90.0, float(margin)))
    doc = open_pdf_checked(pdf_bytes, password)
    try:
        total = doc.page_count
        pages = parse_page_range(page_range, total)
        bates_counter = int(bates_start)
        digits = max(1, min(12, int(bates_digits)))
        for idx in pages:
            page = doc[idx]
            r = page.rect
            bates_str = f"{bates_prefix}{str(bates_counter).zfill(digits)}{bates_suffix}"
            bates_counter += 1

            def expand(s: str) -> str:
                return (
                    (s or "")
                    .replace("{page}", str(idx + 1))
                    .replace("{total}", str(total))
                    .replace("{bates}", bates_str)
                )

            slots = {
                "header_left": expand(header_left),
                "header_center": expand(header_center),
                "header_right": expand(header_right),
                "footer_left": expand(footer_left),
                "footer_center": expand(footer_center),
                "footer_right": expand(footer_right),
            }
            if bates_enabled and bates_position in slots:
                existing = slots[bates_position]
                slots[bates_position] = f"{existing}  {bates_str}".strip() if existing else bates_str

            def draw_slot(txt: str, x_align: str, y: float):
                if not txt:
                    return
                if needs_unicode_shaping(txt):
                    rf = resolve_font_for_text(doc, font_family="Nirmala UI", text=txt)
                    tw = measure_shaped_text_width(txt, resolved_font=rf, font_size=font_size)
                    if x_align == "left":
                        x = margin
                    elif x_align == "center":
                        x = (r.width - tw) / 2
                    else:
                        x = r.width - margin - tw
                    box = pymupdf.Rect(
                        max(4.0, x),
                        max(2.0, y - font_size),
                        min(r.width - 4.0, max(x + tw + 12.0, x + 40.0)),
                        min(r.height - 2.0, y + font_size * 0.6),
                    )
                    overlay_shaped_tamil_text(
                        page,
                        box,
                        txt,
                        resolved_font=rf,
                        font_size=font_size,
                        color_rgb=rgb,
                        target_baseline_y=y,
                        single_line=True,
                    )
                    return
                tw = pymupdf.get_text_length(txt, fontname="helv", fontsize=font_size)
                if x_align == "left":
                    x = margin
                elif x_align == "center":
                    x = (r.width - tw) / 2
                else:
                    x = r.width - margin - tw
                page.insert_text(
                    pymupdf.Point(x, y), txt, fontsize=font_size, fontname="helv", color=rgb, overlay=True
                )

            draw_slot(slots["header_left"], "left", margin)
            draw_slot(slots["header_center"], "center", margin)
            draw_slot(slots["header_right"], "right", margin)
            draw_slot(slots["footer_left"], "left", r.height - margin + font_size * 0.4)
            draw_slot(slots["footer_center"], "center", r.height - margin + font_size * 0.4)
            draw_slot(slots["footer_right"], "right", r.height - margin + font_size * 0.4)
        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()


def update_metadata(
    pdf_bytes: bytes,
    title: Optional[str] = None,
    author: Optional[str] = None,
    subject: Optional[str] = None,
    keywords: Optional[str] = None,
    creator: Optional[str] = None,
    producer: Optional[str] = None,
    clear_all: bool = False,
    password: Optional[str] = None,
) -> bytes:
    doc = open_pdf_checked(pdf_bytes, password)
    try:
        if clear_all:
            doc.set_metadata({})
            try:
                doc.del_xml_metadata()
            except Exception:
                pass
        else:
            meta = dict(doc.metadata or {})
            for k, v in (
                ("title", title),
                ("author", author),
                ("subject", subject),
                ("keywords", keywords),
                ("creator", creator),
                ("producer", producer),
            ):
                if v is not None:
                    meta[k] = v
            doc.set_metadata(meta)
        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()


def apply_find_replace(
    pdf_bytes: bytes,
    replacements: list[dict],
    password: Optional[str] = None,
) -> tuple[bytes, int]:
    """
    replacements: [{"page": 1, "rect": [x0,y0,x1,y1], "replace_with": "...", "color": "#000000"}]
    Permanently removes matched text using redaction and inserts replacement text at original baseline.
    """
    doc = open_pdf_checked(pdf_bytes, password)
    applied = 0
    try:
        by_page: dict[int, list[dict]] = {}
        for item in replacements:
            if not isinstance(item, dict):
                raise AppError(400, "INVALID_REQUEST_PARAMS", "Each replacement item must be an object.")
            raw_p = item.get("page", 1)
            if isinstance(raw_p, bool):
                raise AppError(400, "INVALID_REQUEST_PARAMS", "Replacement page must be an integer.")
            try:
                p = int(raw_p)
            except (TypeError, ValueError):
                raise AppError(400, "INVALID_REQUEST_PARAMS", "Replacement page must be an integer.")
            by_page.setdefault(p, []).append(item)

        for p_num, items in by_page.items():
            if p_num < 1 or p_num > doc.page_count:
                continue
            page = doc[p_num - 1]
            font_index: dict[str, int] = {}
            try:
                for f in page.get_fonts(full=True) or []:
                    fx = int(f[0] or 0)
                    raw_bf = str(f[3] or f[4] or "").strip()
                    clean_bf = raw_bf.split("+", 1)[1] if "+" in raw_bf else raw_bf
                    fam, _, _ = clean_font_family(clean_bf)
                    for k in (raw_bf, clean_bf, str(f[4] or ""), fam):
                        if k:
                            font_index.setdefault(k.lower(), fx)
            except Exception:
                pass

            inserts = []
            for it in items:
                rect_vals = it.get("rect")
                if not isinstance(rect_vals, list) or len(rect_vals) != 4:
                    continue
                try:
                    coords = [float(v) for v in rect_vals]
                except (TypeError, ValueError):
                    raise AppError(400, "INVALID_REQUEST_PARAMS", "Replacement rect must contain 4 numeric coordinates.")
                rect = pymupdf.Rect(*coords)
                est_size = max(7.0, min(48.0, rect.height * 0.82))
                color_rgb = hex_to_rgb_float(it.get("color"), (0.0, 0.0, 0.0))
                span_font_name = None
                span_font_xref = None
                span_bold = None
                span_italic = None
                origin_y = rect.y1 - max(1.2, est_size * 0.16)
                try:
                    td = page.get_text("dict", clip=rect)
                    for b in td.get("blocks", []):
                        for ln in b.get("lines", []):
                            for sp in ln.get("spans", []):
                                if not sp.get("text"):
                                    continue
                                est_size = float(sp.get("size", est_size))
                                c = int(sp.get("color", 0))
                                color_rgb = (
                                    ((c >> 16) & 255) / 255.0,
                                    ((c >> 8) & 255) / 255.0,
                                    (c & 255) / 255.0,
                                )
                                sp_font = str(sp.get("font") or "")
                                span_font_name = sp_font.split("+", 1)[1] if "+" in sp_font else sp_font
                                fam, nb, ni = clean_font_family(span_font_name)
                                flags = int(sp.get("flags", 0))
                                span_bold = bool(flags & 16) or nb
                                span_italic = bool(flags & 2) or ni
                                span_font_xref = font_index.get(span_font_name.lower()) or font_index.get(fam.lower())
                                so = sp.get("origin")
                                if so and len(so) >= 2:
                                    origin_y = float(so[1])
                                raise StopIteration
                except StopIteration:
                    pass
                except Exception:
                    pass

                rep = it.get("replace_with", "")
                resolved_font = None
                if rep:
                    resolved_font = resolve_font_for_text(
                        doc,
                        font_xref=span_font_xref,
                        font_name=span_font_name,
                        font_family=span_font_name,
                        bold=span_bold,
                        italic=span_italic,
                        text=rep,
                    )

                fill_val = hex_to_rgb_float(it["fill"]) if it.get("fill") else False
                page.add_redact_annot(rect, fill=fill_val)
                if rep:
                    inserts.append((rect, rep, est_size, color_rgb, resolved_font, origin_y))
                applied += 1
            page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE)
            for rect, rep, sz, rgb, rf, origin_y in inserts:
                if needs_unicode_shaping(rep) or (rf is not None and (rf.font_bytes is not None or rf.source == "mupdf_noto_serif_tamil")):
                    tw = measure_shaped_text_width(rep, resolved_font=rf, font_size=sz)
                    box = pymupdf.Rect(
                        rect.x0,
                        rect.y0,
                        min(page.rect.width - 12.0, max(rect.x1 + 4.0, rect.x0 + tw + 4.0)),
                        rect.y1 + max(4.0, sz * 0.4),
                    )
                    overlay_shaped_tamil_text(
                        page,
                        box,
                        rep,
                        resolved_font=rf,
                        font_size=sz,
                        color_rgb=rgb,
                        target_baseline_y=origin_y,
                        single_line=True,
                    )
                else:
                    page.insert_text(
                        pymupdf.Point(rect.x0, origin_y),
                        rep,
                        fontsize=sz,
                        fontname="helv",
                        color=rgb,
                        overlay=True,
                    )
        return doc.tobytes(garbage=3, deflate=True), applied
    finally:
        doc.close()
