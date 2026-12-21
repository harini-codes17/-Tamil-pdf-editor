import math
from typing import Any, Optional
import pymupdf

from ..security import AppError, parse_page_range
from .pdf_core import open_pdf_checked
from .tamil_pdf_fonts import needs_unicode_shaping, render_invisible_ocr_text


def _require_finite_number(val: Any, field: str) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise AppError(400, "INVALID_REQUEST_PARAMS", f"OCR coordinate '{field}' must be a number.")
    f = float(val)
    if not math.isfinite(f):
        raise AppError(400, "INVALID_REQUEST_PARAMS", f"OCR coordinate '{field}' must be finite.")
    return f


def _normalize_word_item(w: Any) -> Optional[dict[str, Any]]:
    if not isinstance(w, dict):
        raise AppError(400, "INVALID_REQUEST_PARAMS", "Each OCR word entry must be an object.")

    raw_text = w.get("text")
    if raw_text is not None and not isinstance(raw_text, str):
        raise AppError(400, "INVALID_REQUEST_PARAMS", "OCR word 'text' must be a string.")

    bbox = w.get("bbox")
    if bbox is not None:
        if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
            raise AppError(400, "INVALID_REQUEST_PARAMS", "OCR word 'bbox' must be a 4-element numeric array.")
        x0 = _require_finite_number(bbox[0], "bbox[0]")
        y0 = _require_finite_number(bbox[1], "bbox[1]")
        x1 = _require_finite_number(bbox[2], "bbox[2]")
        y1 = _require_finite_number(bbox[3], "bbox[3]")
        left = x0
        top = y0
        height = max(4.0, abs(y1 - y0))
        width = max(4.0, abs(x1 - x0))
    else:
        raw_left = w.get("left", w.get("x"))
        raw_top = w.get("top", w.get("y"))
        raw_height = w.get("height")
        raw_width = w.get("width")
        left = _require_finite_number(raw_left, "left") if raw_left is not None else 0.0
        top = _require_finite_number(raw_top, "top") if raw_top is not None else 0.0
        height = max(4.0, _require_finite_number(raw_height, "height")) if raw_height is not None else 12.0
        width = max(4.0, _require_finite_number(raw_width, "width")) if raw_width is not None else None

    txt = (raw_text or "").strip()
    if not txt:
        return None
    return {"text": txt, "left": left, "top": top, "height": height, "width": width}


def _normalize_word_boxes_map(raw_map: Any) -> dict[str, dict[str, Any]]:
    if not isinstance(raw_map, dict):
        raise AppError(
            400,
            "INVALID_REQUEST_PARAMS",
            "word_boxes_json must be a JSON object mapping page numbers to word entries.",
        )

    normalized: dict[str, dict[str, Any]] = {}
    for k, entry in raw_map.items():
        key_str = str(k)
        if isinstance(entry, list):
            raw_words = entry
            page_w = None
            page_h = None
        elif isinstance(entry, dict):
            raw_w = entry.get("width")
            raw_h = entry.get("height")
            page_w = _require_finite_number(raw_w, "width") if raw_w is not None else None
            page_h = _require_finite_number(raw_h, "height") if raw_h is not None else None
            if page_w is not None and page_w <= 0:
                raise AppError(400, "INVALID_REQUEST_PARAMS", "Page entry 'width' must be positive.")
            if page_h is not None and page_h <= 0:
                raise AppError(400, "INVALID_REQUEST_PARAMS", "Page entry 'height' must be positive.")
            raw_words = entry.get("words", [])
            if not isinstance(raw_words, list):
                raise AppError(400, "INVALID_REQUEST_PARAMS", "Page entry 'words' must be an array.")
        else:
            raise AppError(
                400,
                "INVALID_REQUEST_PARAMS",
                f"Page '{key_str}' in word_boxes_json must be an object or array.",
            )

        words = []
        for w in raw_words:
            norm_w = _normalize_word_item(w)
            if norm_w is not None:
                words.append(norm_w)

        normalized[key_str] = {
            "width": page_w,
            "height": page_h,
            "words": words,
        }
    return normalized


def make_pdf_searchable(
    pdf_bytes: bytes,
    mode: str = "word_boxes",
    lang: str = "eng",
    page_range: Optional[str] = None,
    word_boxes_by_page: Optional[dict] = None,
    skip_text_pages: bool = True,
    dpi: int = 200,
    password: Optional[str] = None,
) -> tuple[bytes, dict]:
    """
    Pure in-process invisible searchable text-layer embedder (render_mode=3).
    Never invokes external CLI tools or subprocesses.
    - mode='word_boxes': embeds client-supplied word bounding boxes into the PDF.
      Supports both:
        {"1": {"width": 595, "height": 842, "words": [{"text": "...", "left": ..., "top": ..., "height": ...}]}}
      and:
        {"1": [{"text": "...", "bbox": [x0, y0, x1, y1]}]}
    - mode='auto_tesseract': returns 503 OCR_CLIENT_BOXES_REQUIRED (external CLI disabled).
    """
    normalized_mode = (mode or "auto_tesseract").strip().lower()
    if normalized_mode == "auto_tesseract":
        raise AppError(
            503,
            "OCR_CLIENT_BOXES_REQUIRED",
            "Server-side external OCR CLI execution is disabled. Supply client-side OCR word_boxes_json with mode='word_boxes'.",
        )
    if normalized_mode != "word_boxes":
        raise AppError(
            400,
            "UNSUPPORTED_OCR_MODE",
            f"Unsupported OCR mode '{mode}'. Use 'word_boxes'.",
        )
    if word_boxes_by_page is None:
        raise AppError(
            400,
            "WORD_BOXES_REQUIRED",
            "word_boxes_json is required when mode='word_boxes'.",
        )

    normalized_boxes = _normalize_word_boxes_map(word_boxes_by_page)

    doc = open_pdf_checked(pdf_bytes, password)
    embedded_pages = 0
    skipped_pages = 0
    total_words = 0
    try:
        target_pages = parse_page_range(page_range, doc.page_count)
        for idx in target_pages:
            page = doc[idx]
            if skip_text_pages and page.get_text("text").strip():
                skipped_pages += 1
                continue

            entry = normalized_boxes.get(str(idx + 1))
            if not entry or not entry["words"]:
                skipped_pages += 1
                continue
            img_w = float(entry["width"]) if entry["width"] is not None else float(page.rect.width)
            img_h = float(entry["height"]) if entry["height"] is not None else float(page.rect.height)
            words = entry["words"]

            sx = page.rect.width / max(1.0, img_w)
            sy = page.rect.height / max(1.0, img_h)
            for w in words:
                x0 = w["left"] * sx
                y0 = w["top"] * sy
                bh = max(4.0, w["height"] * sy)
                fs = max(4.0, bh * 0.85)
                if needs_unicode_shaping(w["text"]):
                    bw = (w["width"] * sx) if w.get("width") is not None else max(80.0, len(w["text"]) * fs * 1.2)
                    box = pymupdf.Rect(x0, y0, min(page.rect.width, x0 + max(24.0, bw)), min(page.rect.height, y0 + bh + 4.0))
                    render_invisible_ocr_text(page, box, w["text"], font_size=fs, baseline_y=y0 + bh * 0.85)
                else:
                    page.insert_text(
                        pymupdf.Point(x0, y0 + bh * 0.85),
                        w["text"],
                        fontsize=fs,
                        fontname="helv",
                        render_mode=3,
                        overlay=True,
                    )
                total_words += 1
            embedded_pages += 1

        out_bytes = doc.tobytes(garbage=3, deflate=True)
        return out_bytes, {
            "embedded_pages": embedded_pages,
            "skipped_pages": skipped_pages,
            "total_words": total_words,
            "mode": normalized_mode,
            "lang": lang,
        }
    finally:
        doc.close()
