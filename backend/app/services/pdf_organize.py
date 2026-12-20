import io
import zipfile
from typing import Optional
import pymupdf
from PIL import Image, ImageEnhance, ImageOps, UnidentifiedImageError

from ..config import PDF_CREATOR, PDF_PRODUCER
from ..security import AppError, parse_page_range
from .pdf_core import open_pdf_checked


def _stamp_chuvadi_meta(doc: pymupdf.Document) -> None:
    meta = dict(doc.metadata or {})
    meta["producer"] = PDF_PRODUCER
    meta["creator"] = PDF_CREATOR
    doc.set_metadata(meta)


def merge_pdfs(pdf_items: list[tuple[bytes, str, Optional[str]]]) -> bytes:
    if len(pdf_items) < 2:
        raise AppError(400, "MIN_FILES_REQUIRED", "Please upload at least 2 PDF files to merge.")
    out = pymupdf.open()
    try:
        for data, name, pwd in pdf_items:
            src = open_pdf_checked(data, pwd)
            try:
                out.insert_pdf(src)
            finally:
                src.close()
        _stamp_chuvadi_meta(out)
        return out.tobytes(garbage=3, deflate=True)
    finally:
        out.close()


def split_pdf(
    pdf_bytes: bytes,
    mode: str = "ranges",
    ranges: Optional[str] = None,
    max_size_mb: float = 5.0,
    password: Optional[str] = None,
) -> tuple[bytes, str, str]:
    """Returns (bytes, media_type, suggested_filename)."""
    src = open_pdf_checked(pdf_bytes, password)
    try:
        total = src.page_count
        if mode == "ranges":
            if not ranges or not ranges.strip():
                raise AppError(
                    400,
                    "INVALID_PAGE_RANGE",
                    "Please specify at least one page range (e.g. 1-3, 4-6).",
                )
            groups = [g.strip() for g in ranges.split(";") if g.strip()]
            if len(groups) == 1:
                pages = parse_page_range(groups[0], total)
                out = pymupdf.open()
                for p in pages:
                    out.insert_pdf(src, from_page=p, to_page=p)
                _stamp_chuvadi_meta(out)
                data = out.tobytes(garbage=3, deflate=True)
                out.close()
                return data, "application/pdf", "split_pages.pdf"
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
                for idx, g in enumerate(groups, 1):
                    pages = parse_page_range(g, total)
                    out = pymupdf.open()
                    for p in pages:
                        out.insert_pdf(src, from_page=p, to_page=p)
                    _stamp_chuvadi_meta(out)
                    zf.writestr(
                        f"part_{idx}_pages_{g.replace(',', '_').replace(' ', '')}.pdf",
                        out.tobytes(garbage=3, deflate=True),
                    )
                    out.close()
            return buf.getvalue(), "application/zip", "split_ranges.zip"

        elif mode == "every_page":
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
                for p in range(total):
                    out = pymupdf.open()
                    out.insert_pdf(src, from_page=p, to_page=p)
                    _stamp_chuvadi_meta(out)
                    zf.writestr(f"page_{p+1:03d}.pdf", out.tobytes(garbage=3, deflate=True))
                    out.close()
            return buf.getvalue(), "application/zip", "split_every_page.zip"

        elif mode == "by_size":
            limit_bytes = max(100_000, int(max_size_mb * 1024 * 1024))
            parts: list[bytes] = []
            cur = pymupdf.open()
            for p in range(total):
                cur.insert_pdf(src, from_page=p, to_page=p)
                cur_bytes = cur.tobytes(garbage=2, deflate=True)
                if len(cur_bytes) > limit_bytes and cur.page_count > 1:
                    cur.delete_page(cur.page_count - 1)
                    _stamp_chuvadi_meta(cur)
                    parts.append(cur.tobytes(garbage=3, deflate=True))
                    cur.close()
                    cur = pymupdf.open()
                    cur.insert_pdf(src, from_page=p, to_page=p)
            if cur.page_count > 0:
                _stamp_chuvadi_meta(cur)
                parts.append(cur.tobytes(garbage=3, deflate=True))
            cur.close()
            if len(parts) == 1:
                return parts[0], "application/pdf", "split_part_1.pdf"
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
                for idx, part in enumerate(parts, 1):
                    zf.writestr(f"part_{idx:02d}.pdf", part)
            return buf.getvalue(), "application/zip", "split_by_size.zip"
        else:
            raise AppError(400, "UNSUPPORTED_MODE", f"Unsupported split mode: {mode}")
    finally:
        src.close()


def split_down_the_middle(
    pdf_bytes: bytes,
    split_ratio: float = 0.5,
    rtl: bool = False,
    page_range: Optional[str] = None,
    password: Optional[str] = None,
) -> bytes:
    """Split dual-page landscape spreads vertically into two separate pages."""
    ratio = max(0.15, min(0.85, float(split_ratio)))
    src = open_pdf_checked(pdf_bytes, password)
    out = pymupdf.open()
    try:
        target_set = set(parse_page_range(page_range, src.page_count))
        for idx in range(src.page_count):
            page = src[idx]
            r = page.rect
            if idx not in target_set:
                out.insert_pdf(src, from_page=idx, to_page=idx)
                continue
            mid_x = r.x0 + r.width * ratio
            left_clip = pymupdf.Rect(r.x0, r.y0, mid_x, r.y1)
            right_clip = pymupdf.Rect(mid_x, r.y0, r.x1, r.y1)
            halves = [right_clip, left_clip] if rtl else [left_clip, right_clip]
            for clip in halves:
                np = out.new_page(width=clip.width, height=clip.height)
                np.show_pdf_page(np.rect, src, idx, clip=clip)
        _stamp_chuvadi_meta(out)
        return out.tobytes(garbage=3, deflate=True)
    finally:
        out.close()
        src.close()


def organize_pages(
    pdf_bytes: bytes,
    plan: list[dict],
    extra_pdfs: Optional[dict[str, bytes]] = None,
    password: Optional[str] = None,
) -> bytes:
    """
    plan items:
      {"kind": "source", "page": 1, "rotation": 0}
      {"kind": "blank", "width": 595, "height": 842, "rotation": 0}
      {"kind": "extra", "file_key": "extra_0", "page": 1, "rotation": 0}
    """
    if not plan:
        raise AppError(400, "EMPTY_PLAN", "Organized document must contain at least one page.")
    src = open_pdf_checked(pdf_bytes, password)
    extra_docs: dict[str, pymupdf.Document] = {}
    out = pymupdf.open()
    try:
        if extra_pdfs:
            for k, b in extra_pdfs.items():
                extra_docs[k] = open_pdf_checked(b)
        for item in plan:
            if not isinstance(item, dict):
                raise AppError(400, "INVALID_REQUEST_PARAMS", "Each organize plan item must be an object.")
            kind = item.get("kind", "source")
            raw_rot = item.get("rotation", 0)
            if isinstance(raw_rot, bool):
                raise AppError(400, "INVALID_REQUEST_PARAMS", "rotation must be an integer.")
            try:
                rot = int(raw_rot) % 360
            except (TypeError, ValueError):
                raise AppError(400, "INVALID_REQUEST_PARAMS", "rotation must be an integer.")
            if kind == "blank":
                try:
                    w = float(item.get("width", 595.28))
                    h = float(item.get("height", 841.89))
                except (TypeError, ValueError):
                    raise AppError(400, "INVALID_REQUEST_PARAMS", "Blank page width/height must be numeric.")
                np = out.new_page(width=w, height=h)
                if rot:
                    np.set_rotation(rot)
            elif kind == "extra":
                fk = item.get("file_key", "")
                if fk not in extra_docs:
                    continue
                edoc = extra_docs[fk]
                raw_p = item.get("page", 1)
                if isinstance(raw_p, bool):
                    raise AppError(400, "INVALID_REQUEST_PARAMS", "page must be an integer.")
                try:
                    p = int(raw_p) - 1
                except (TypeError, ValueError):
                    raise AppError(400, "INVALID_REQUEST_PARAMS", "page must be an integer.")
                if 0 <= p < edoc.page_count:
                    out.insert_pdf(edoc, from_page=p, to_page=p)
                    if rot:
                        base_rot = out[-1].rotation
                        out[-1].set_rotation((base_rot + rot) % 360)
            else:
                raw_p = item.get("page", 1)
                if isinstance(raw_p, bool):
                    raise AppError(400, "INVALID_REQUEST_PARAMS", "page must be an integer.")
                try:
                    p = int(raw_p) - 1
                except (TypeError, ValueError):
                    raise AppError(400, "INVALID_REQUEST_PARAMS", "page must be an integer.")
                if p < 0 or p >= src.page_count:
                    raise AppError(
                        400,
                        "INVALID_PAGE_RANGE",
                        f"Page number {p + 1} is out of range (1-{src.page_count}).",
                    )
                out.insert_pdf(src, from_page=p, to_page=p)
                if rot:
                    base_rot = out[-1].rotation
                    out[-1].set_rotation((base_rot + rot) % 360)
        if out.page_count == 0:
            raise AppError(400, "EMPTY_DOCUMENT", "Resulting document has zero pages.")
        _stamp_chuvadi_meta(out)
        return out.tobytes(garbage=3, deflate=True)
    finally:
        for d in extra_docs.values():
            d.close()
        out.close()
        src.close()


def rotate_pdf(
    pdf_bytes: bytes,
    angle: int = 90,
    page_range: Optional[str] = None,
    password: Optional[str] = None,
) -> bytes:
    if angle not in (90, 180, 270):
        raise AppError(400, "INVALID_ROTATION", "Angle must be 90, 180, or 270 degrees.")
    doc = open_pdf_checked(pdf_bytes, password)
    try:
        pages = parse_page_range(page_range, doc.page_count)
        for idx in pages:
            page = doc[idx]
            page.set_rotation((page.rotation + angle) % 360)
        _stamp_chuvadi_meta(doc)
        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()


def apply_image_filter(
    img: Image.Image,
    preset: str = "original",
    rotate: int = 0,
    crop: Optional[list[float]] = None,
) -> Image.Image:
    """Apply image filter presets: original, document, enhance, bw, photo, sepia, vivid."""
    im = ImageOps.exif_transpose(img).convert("RGB")
    if crop and len(crop) == 4:
        x0, y0, x1, y1 = crop
        w, h = im.size
        if max(x0, y0, x1, y1) <= 1.001:
            box = (int(max(0, x0) * w), int(max(0, y0) * h), int(min(1, x1) * w), int(min(1, y1) * h))
        else:
            box = (int(max(0, x0)), int(max(0, y0)), int(min(w, x1)), int(min(h, y1)))
        if box[2] > box[0] + 4 and box[3] > box[1] + 4:
            im = im.crop(box)
    if rotate % 360 != 0:
        im = im.rotate(-rotate, expand=True)

    p = (preset or "original").lower()
    if p == "document":
        gray = ImageOps.grayscale(im)
        gray = ImageOps.autocontrast(gray, cutoff=2)
        gray = ImageEnhance.Contrast(gray).enhance(1.65)
        gray = ImageEnhance.Sharpness(gray).enhance(1.5)
        im = gray.convert("RGB")
    elif p == "enhance":
        im = ImageOps.autocontrast(im, cutoff=1)
        im = ImageEnhance.Contrast(im).enhance(1.25)
        im = ImageEnhance.Sharpness(im).enhance(1.35)
        im = ImageEnhance.Brightness(im).enhance(1.06)
    elif p in ("bw", "blackandwhite", "black_and_white"):
        gray = ImageOps.grayscale(im)
        gray = ImageOps.autocontrast(gray, cutoff=2)
        gray = gray.point(lambda x: 255 if x > 145 else 0)
        im = gray.convert("RGB")
    elif p == "photo":
        im = ImageEnhance.Color(im).enhance(1.08)
        im = ImageEnhance.Contrast(im).enhance(1.1)
    elif p == "sepia":
        gray = ImageOps.grayscale(im)
        r = gray.point(lambda x: min(255, int(x * 1.15 + 24)))
        g = gray.point(lambda x: min(255, int(x * 0.96 + 12)))
        b = gray.point(lambda x: min(255, int(x * 0.72)))
        im = Image.merge("RGB", (r, g, b))
    elif p == "vivid":
        im = ImageEnhance.Color(im).enhance(1.45)
        im = ImageEnhance.Contrast(im).enhance(1.18)
        im = ImageEnhance.Sharpness(im).enhance(1.2)
    return im


def create_pdf_from_images(
    images: list[tuple[bytes, str]],
    options: Optional[list[dict]] = None,
    page_size: str = "fit",
    margin: float = 18.0,
) -> bytes:
    if not images:
        raise AppError(400, "MIN_FILES_REQUIRED", "Please upload at least one image.")
    PAGE_SIZES = {
        "a4": (595.28, 841.89),
        "a4_landscape": (841.89, 595.28),
        "letter": (612.0, 792.0),
        "legal": (612.0, 1008.0),
    }
    doc = pymupdf.open()
    try:
        for idx, (data, name) in enumerate(images):
            opt = (options[idx] if options and idx < len(options) else {}) or {}
            if not isinstance(opt, dict):
                raise AppError(400, "INVALID_REQUEST_PARAMS", "Each image option entry must be an object.")
            try:
                img = Image.open(io.BytesIO(data))
                img.load()
                img = apply_image_filter(
                    img,
                    preset=opt.get("filter", "original"),
                    rotate=int(opt.get("rotate", 0)),
                    crop=opt.get("crop"),
                )
            except AppError:
                raise
            except (UnidentifiedImageError, OSError, ValueError, SyntaxError, TypeError) as exc:
                raise AppError(
                    422,
                    "CORRUPT_IMAGE",
                    f"Image '{name}' is corrupted or cannot be decoded.",
                ) from exc
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=90, optimize=True)
            img_bytes = buf.getvalue()
            iw, ih = img.size

            if page_size.lower() in PAGE_SIZES:
                pw, ph = PAGE_SIZES[page_size.lower()]
                page = doc.new_page(width=pw, height=ph)
                m = max(0.0, min(72.0, float(margin)))
                avail_w = max(10, pw - 2 * m)
                avail_h = max(10, ph - 2 * m)
                scale = min(avail_w / iw, avail_h / ih)
                dw, dh = iw * scale, ih * scale
                x0 = (pw - dw) / 2
                y0 = (ph - dh) / 2
                page.insert_image(pymupdf.Rect(x0, y0, x0 + dw, y0 + dh), stream=img_bytes)
            else:
                pw = max(72.0, iw * 72.0 / 120.0)
                ph = max(72.0, ih * 72.0 / 120.0)
                page = doc.new_page(width=pw, height=ph)
                page.insert_image(page.rect, stream=img_bytes)
        _stamp_chuvadi_meta(doc)
        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()
