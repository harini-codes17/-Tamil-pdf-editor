# -*- coding: utf-8 -*-
"""Pure in-process PyMuPDF + BookBuilder Tamil PDF-to-DOCX engine."""

from __future__ import annotations

import io
import json
import math
import os
import re
import unicodedata
from typing import Any, Optional

import pymupdf

from .doc_builder import BLACK, MAGENTA, MUTED, BookBuilder, clean_xml_text

PDF_MAGIC = b"%PDF-"
TAMIL_CODEPOINT_RE = re.compile(r"[\u0B80-\u0BFF]")
LEGACY_TAMIL_FONT_PATTERNS = (
    re.compile(r"bamini", re.IGNORECASE),
    re.compile(r"tscii", re.IGNORECASE),
    re.compile(r"\btab\b", re.IGNORECASE),
    re.compile(r"\btam\b", re.IGNORECASE),
    re.compile(r"ltm", re.IGNORECASE),
    re.compile(r"vanavil", re.IGNORECASE),
    re.compile(r"mylai", re.IGNORECASE),
)

# Doubled vowel-sign OCR artifacts -> single vowel sign
_DOUBLED_VOWEL_REPLACEMENTS = (
    ("\u0bbe\u0bbe", "\u0bbe"),  # ாா -> ா
    ("\u0bc6\u0bc6", "\u0bc6"),  # ெெ -> ெ
    ("\u0bc7\u0bc7", "\u0bc7"),  # ேே -> ே
    ("\u0bcb\u0bcb", "\u0bcb"),  # ோோ -> ோ
    ("\u0bc8\u0bc8", "\u0bc8"),  # ைை -> ை
)

# Visual-order pre-base vowel sign appearing before a Tamil consonant without a preceding Tamil consonant
_VISUAL_ORDER_ANOMALY_RE = re.compile(r"(?:^|[^\u0b95-\u0bb9])[\u0bc6\u0bc7\u0bc8][\u0b95-\u0bb9]")

# Structured book / Q&A patterns
_QUESTION_RE = re.compile(r"^(\d+[\.\)]|\([அஆஇஈஉஊ]\)|Q\d+[\.\):]?)\s+(.+)$")
_BULLET_RE = re.compile(r"^([❖•●▪▸►\-–—\*])\s+(.+)$")
_MCQ_OPT_RE = re.compile(r"^(\([அஆஇஈa-dA-D]\)|[அஆஇஈa-dA-D][\.\)])\s+")
_ANSWER_LINE_RE = re.compile(r"^(விடை|Answer|Ans)\s*[:\-–]", re.IGNORECASE)
_BOLD_PREFIX_RE = re.compile(r"^([^:\n]{2,48}:)\s+(.+)$")


class TamilConversionError(Exception):
    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: Optional[Any] = None,
        headers: Optional[dict[str, str]] = None,
    ):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details
        self.headers = headers or {}


def _get_max_pages() -> int:
    try:
        from app.config import MAX_PAGES  # type: ignore
        return int(MAX_PAGES)
    except Exception:
        return int(os.getenv("CHUVADI_MAX_PAGES", "500"))


def _parse_page_range_indices(range_str: str | None, total_pages: int) -> list[int]:
    if not range_str or not range_str.strip() or range_str.strip().lower() == "all":
        return list(range(total_pages))
    pages: set[int] = set()
    for part in range_str.split(","):
        p = part.strip()
        if not p:
            continue
        if "-" in p:
            bounds = p.split("-", 1)
            try:
                start = int(bounds[0].strip()) if bounds[0].strip() else 1
                end = int(bounds[1].strip()) if bounds[1].strip() else total_pages
            except ValueError:
                raise TamilConversionError(400, "INVALID_PAGE_RANGE", f"Invalid page range: '{p}'")
            if start < 1 or end < start or end > total_pages:
                raise TamilConversionError(
                    400,
                    "INVALID_PAGE_RANGE",
                    f"Page range '{p}' out of bounds (1-{total_pages}).",
                )
            pages.update(range(start - 1, end))
        else:
            try:
                num = int(p)
            except ValueError:
                raise TamilConversionError(400, "INVALID_PAGE_RANGE", f"Invalid page number: '{p}'")
            if num < 1 or num > total_pages:
                raise TamilConversionError(
                    400,
                    "INVALID_PAGE_RANGE",
                    f"Page {num} out of bounds (1-{total_pages}).",
                )
            pages.add(num - 1)
    if not pages:
        raise TamilConversionError(400, "INVALID_PAGE_RANGE", "Page range matched no pages.")
    return sorted(pages)


def normalize_tamil_text(text: str, clean_ocr_artifacts: bool = True) -> tuple[str, int, int]:
    """
    Strip XML-illegal chars, apply Unicode NFC normalization, optionally clean doubled
    vowel-sign artifacts, and count visual-order vowel anomalies.
    Returns (cleaned_text, doubled_vowels_cleaned, visual_order_warnings).
    """
    cleaned = clean_xml_text(text).replace("\u00a0", " ")
    cleaned = unicodedata.normalize("NFC", cleaned)
    doubled_cleaned = 0
    if clean_ocr_artifacts:
        for bad, good in _DOUBLED_VOWEL_REPLACEMENTS:
            while bad in cleaned:
                cnt = cleaned.count(bad)
                doubled_cleaned += cnt
                cleaned = cleaned.replace(bad, good)
    visual_warnings = len(_VISUAL_ORDER_ANOMALY_RE.findall(cleaned))
    return cleaned, doubled_cleaned, visual_warnings


def _inspect_pdf_tamil_state(doc: pymupdf.Document, pdf_bytes: bytes, page_indices: list[int]) -> dict[str, Any]:
    latin1 = pdf_bytes.decode("latin-1", errors="ignore")
    has_tounicode_marker = "/ToUnicode" in latin1

    font_names: list[str] = []
    seen_fonts: set[str] = set()
    legacy_hint: Optional[str] = None
    extracted_pages_text: list[str] = []
    tamil_char_count = 0
    total_char_count = 0

    for idx in page_indices:
        page = doc[idx]
        for f in page.get_fonts(full=True):
            basefont = str(f[3] or f[4] or "").strip()
            if "+" in basefont:
                basefont = basefont.split("+", 1)[1]
            if basefont and basefont not in seen_fonts:
                seen_fonts.add(basefont)
                font_names.append(basefont)
        txt = page.get_text("text") or ""
        extracted_pages_text.append(txt)
        tamil_char_count += len(TAMIL_CODEPOINT_RE.findall(txt))
        total_char_count += len(txt.strip())

    # Also catch raw /BaseFont tokens if page.get_fonts returned subsets or none
    for m in re.finditer(r"/BaseFont\s*/([A-Za-z0-9_+\-]+)", latin1):
        fname = m.group(1)
        if "+" in fname:
            fname = fname.split("+", 1)[1]
        if fname and fname not in seen_fonts:
            seen_fonts.add(fname)
            font_names.append(fname)

    for fname in font_names:
        if any(pat.search(fname) for pat in LEGACY_TAMIL_FONT_PATTERNS):
            legacy_hint = fname
            break

    has_tamil_unicode = tamil_char_count > 0

    if legacy_hint and not has_tounicode_marker and not has_tamil_unicode:
        assessment = "glyph_warning"
    elif has_tamil_unicode and (has_tounicode_marker or total_char_count > 0):
        assessment = "unicode_ready"
    elif total_char_count > 0 and not legacy_hint:
        # Digital Unicode PDF (English or mixed) with extractable text
        assessment = "unicode_ready"
    elif font_names and not has_tounicode_marker:
        assessment = "ocr_recommended"
    else:
        assessment = "no_text_detected"

    return {
        "assessment": assessment,
        "hasToUnicodeCMap": has_tounicode_marker,
        "hasTamilUnicodeCodepoints": has_tamil_unicode,
        "tamilCharCount": tamil_char_count,
        "totalCharCount": total_char_count,
        "legacyTamilFontHint": legacy_hint,
        "fontNamesDetected": font_names[:20],
    }


def _require_finite_coord(val: Any, field: str) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise TamilConversionError(
            400,
            "INVALID_WORD_BOXES_JSON",
            f"word_boxes_json coordinate '{field}' must be a number.",
        )
    f = float(val)
    if not math.isfinite(f):
        raise TamilConversionError(
            400,
            "INVALID_WORD_BOXES_JSON",
            f"word_boxes_json coordinate '{field}' must be finite.",
        )
    return f


def _normalize_word_box_entry(w: Any) -> Optional[dict[str, Any]]:
    if not isinstance(w, dict):
        raise TamilConversionError(
            400,
            "INVALID_WORD_BOXES_JSON",
            "Each word item in word_boxes_json must be an object.",
        )
    raw_text = w.get("text")
    if raw_text is not None and not isinstance(raw_text, str):
        raise TamilConversionError(
            400,
            "INVALID_WORD_BOXES_JSON",
            "Word item 'text' must be a string.",
        )

    bbox = w.get("bbox")
    if bbox is not None:
        if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
            raise TamilConversionError(
                400,
                "INVALID_WORD_BOXES_JSON",
                "Word item 'bbox' must be a 4-element numeric array.",
            )
        x0 = _require_finite_coord(bbox[0], "bbox[0]")
        y0 = _require_finite_coord(bbox[1], "bbox[1]")
        _require_finite_coord(bbox[2], "bbox[2]")
        y1 = _require_finite_coord(bbox[3], "bbox[3]")
        left = x0
        top = y0
        height = max(4.0, abs(y1 - y0))
    else:
        raw_left = w.get("left", w.get("x"))
        raw_top = w.get("top", w.get("y"))
        raw_height = w.get("height")
        raw_width = w.get("width")
        left = _require_finite_coord(raw_left, "left") if raw_left is not None else 0.0
        top = _require_finite_coord(raw_top, "top") if raw_top is not None else 0.0
        height = max(4.0, _require_finite_coord(raw_height, "height")) if raw_height is not None else 14.0
        if raw_width is not None:
            _require_finite_coord(raw_width, "width")

    txt = (raw_text or "").strip()
    if not txt:
        return None
    return {"text": txt, "left": left, "top": top, "height": height}


def _parse_word_boxes_payload(word_boxes_json: Any) -> dict[str, dict[str, Any]]:
    if word_boxes_json is None:
        return {}
    if isinstance(word_boxes_json, str):
        raw = word_boxes_json.strip()
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
        except Exception as exc:
            raise TamilConversionError(400, "INVALID_WORD_BOXES_JSON", f"Invalid word_boxes_json: {exc}")
    elif isinstance(word_boxes_json, dict):
        parsed = word_boxes_json
    else:
        raise TamilConversionError(400, "INVALID_WORD_BOXES_JSON", "word_boxes_json must be a JSON object.")

    if not isinstance(parsed, dict):
        raise TamilConversionError(400, "INVALID_WORD_BOXES_JSON", "word_boxes_json must map page numbers to word lists.")

    normalized: dict[str, dict[str, Any]] = {}
    for k, v in parsed.items():
        if isinstance(v, list):
            raw_words = v
        elif isinstance(v, dict):
            raw_w = v.get("width")
            raw_h = v.get("height")
            if raw_w is not None:
                _require_finite_coord(raw_w, "width")
            if raw_h is not None:
                _require_finite_coord(raw_h, "height")
            raw_words = v.get("words", [])
            if not isinstance(raw_words, list):
                raise TamilConversionError(
                    400,
                    "INVALID_WORD_BOXES_JSON",
                    f"Page '{k}' 'words' field must be an array.",
                )
        else:
            raise TamilConversionError(
                400,
                "INVALID_WORD_BOXES_JSON",
                f"Page '{k}' in word_boxes_json must be an object or array.",
            )

        norm_words = []
        for w in raw_words:
            nw = _normalize_word_box_entry(w)
            if nw is not None:
                norm_words.append(nw)
        normalized[str(k)] = {"words": norm_words}
    return normalized


def _reconstruct_lines_from_word_boxes(entry: dict[str, Any]) -> list[str]:
    words = entry.get("words") or []
    if not isinstance(words, list) or not words:
        return []
    sortable = []
    for w in words:
        if not isinstance(w, dict):
            continue
        txt = str(w.get("text") or "").strip()
        if not txt:
            continue
        top = float(w.get("top", 0.0))
        left = float(w.get("left", 0.0))
        height = float(w.get("height", 14.0))
        sortable.append((top, left, height, txt))
    if not sortable:
        return []
    sortable.sort(key=lambda item: (item[0], item[1]))

    lines: list[list[tuple[float, float, float, str]]] = []
    for item in sortable:
        if not lines:
            lines.append([item])
            continue
        prev_top = lines[-1][0][0]
        tol = max(8.0, lines[-1][0][2] * 0.65)
        if abs(item[0] - prev_top) <= tol:
            lines[-1].append(item)
        else:
            lines.append([item])

    out_lines: list[str] = []
    for line in lines:
        line.sort(key=lambda item: item[1])
        joined = " ".join(item[3] for item in line).strip()
        if joined:
            out_lines.append(joined)
    return out_lines


def _emit_line_styled(
    builder: BookBuilder,
    line_text: str,
    max_font_size: float,
    is_bold_block: bool,
    style_preset: str,
) -> None:
    if not line_text.strip():
        return
    if style_preset == "book_qa":
        if max_font_size >= 14.5 and len(line_text) < 120:
            builder.heading(line_text, level=1, color=MAGENTA)
            return
        if max_font_size >= 12.2 and len(line_text) < 120:
            builder.subheading(line_text, indent_cm=0.0)
            return
        bm = _BULLET_RE.match(line_text)
        if bm:
            builder.bullet(bm.group(2), marker=bm.group(1))
            return
        qm = _QUESTION_RE.match(line_text)
        if qm and not _MCQ_OPT_RE.match(line_text):
            builder.question(qm.group(1), qm.group(2))
            return
        if _ANSWER_LINE_RE.match(line_text):
            pm = _BOLD_PREFIX_RE.match(line_text)
            if pm:
                builder.bold_prefix_answer(pm.group(1) + " ", pm.group(2))
                return
        if is_bold_block and len(line_text) < 110:
            builder.subheading(line_text)
            return
        builder.answer(line_text)
    else:
        # clean_document preset
        if max_font_size >= 15.0 and len(line_text) < 140:
            builder.heading(line_text, level=1, color=BLACK)
        elif max_font_size >= 12.5 and len(line_text) < 140:
            builder.heading(line_text, level=2, color=BLACK)
        else:
            bm = _BULLET_RE.match(line_text)
            if bm:
                builder.bullet(bm.group(2), marker=bm.group(1), indent_cm=0.8)
            else:
                builder.paragraph(line_text, bold=is_bold_block)


def convert_tamil_pdf_to_docx(
    pdf_bytes: bytes,
    *,
    password: Optional[str] = None,
    page_range: Optional[str] = None,
    style_preset: str = "book_qa",
    include_page_borders: bool = True,
    clean_ocr_artifacts: bool = True,
    ocr_fallback: bool = False,
    strict_unicode: bool = False,
    word_boxes_json: Any = None,
    filename: str = "document.pdf",
) -> tuple[bytes, dict[str, Any]]:
    """
    Convert a Tamil (or multilingual) PDF in memory to a styled .docx document.
    Returns (docx_bytes, stats_dict).
    Never spawns external subprocesses or writes files outside in-memory BytesIO.
    """
    if not pdf_bytes:
        raise TamilConversionError(400, "EMPTY_FILE", f"'{filename}' is empty.")
    if PDF_MAGIC not in pdf_bytes[:1024]:
        raise TamilConversionError(
            415,
            "INVALID_PDF_SIGNATURE",
            "Unsupported or invalid PDF file (missing %PDF- header).",
        )

    preset = (style_preset or "book_qa").strip().lower()
    if preset not in ("book_qa", "clean_document"):
        raise TamilConversionError(
            400,
            "INVALID_STYLE_PRESET",
            f"Unsupported style_preset '{style_preset}'. Use 'book_qa' or 'clean_document'.",
        )

    try:
        doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    except Exception:
        raise TamilConversionError(
            422,
            "CORRUPT_PDF",
            "Could not open PDF file. It may be corrupted or not a valid PDF.",
        )

    try:
        if doc.needs_pass:
            if not password:
                raise TamilConversionError(
                    401,
                    "PASSWORD_REQUIRED",
                    "PASSWORD_REQUIRED",
                    headers={"X-PDF-Encrypted": "true"},
                )
            if not doc.authenticate(password):
                raise TamilConversionError(
                    401,
                    "PASSWORD_INCORRECT",
                    "PASSWORD_INCORRECT",
                    headers={"X-PDF-Encrypted": "true"},
                )

        max_pages = _get_max_pages()
        if doc.page_count > max_pages:
            raise TamilConversionError(
                400,
                "PAGE_LIMIT_EXCEEDED",
                f"Document exceeds maximum allowed page count ({max_pages}).",
            )

        page_indices = _parse_page_range_indices(page_range, doc.page_count)
        word_boxes_map = _parse_word_boxes_payload(word_boxes_json)
        inspection = _inspect_pdf_tamil_state(doc, pdf_bytes, page_indices)
        assessment = inspection["assessment"]

        has_word_boxes = any(
            str(idx + 1) in word_boxes_map and bool(word_boxes_map[str(idx + 1)].get("words"))
            for idx in page_indices
        )

        # Deterministic non-Unicode / scanned handling (no external CLI)
        is_non_unicode_case = assessment in ("glyph_warning", "no_text_detected") or (
            assessment == "ocr_recommended" and inspection["totalCharCount"] == 0
        )

        if is_non_unicode_case and not has_word_boxes:
            if ocr_fallback:
                raise TamilConversionError(
                    503,
                    "OCR_CLIENT_BOXES_REQUIRED",
                    "Server-side external OCR CLI is disabled. Provide client-side word_boxes_json or disable ocr_fallback to export rendered page images.",
                )
            if strict_unicode:
                raise TamilConversionError(
                    422,
                    "TAMIL_UNICODE_REQUIRED",
                    f"PDF failed strict Unicode validation ({assessment}). No extractable Tamil Unicode text found.",
                    details={"assessment": assessment, "legacyTamilFontHint": inspection["legacyTamilFontHint"]},
                )

        builder = BookBuilder(include_page_borders=include_page_borders)
        doubled_vowels_cleaned = 0
        visual_order_warnings = 0
        paragraphs_written = 0
        tables_written = 0
        images_embedded = 0
        pages_converted = 0
        mode_used = "unicode_extract"

        if has_word_boxes and is_non_unicode_case:
            mode_used = "client_word_boxes"
        elif is_non_unicode_case:
            mode_used = "rendered_image_fallback"

        for pos, idx in enumerate(page_indices):
            if pos > 0:
                builder.page_break()
            page = doc[idx]
            pages_converted += 1

            if preset == "book_qa":
                builder.header_line(filename, f"Page {idx + 1} / {doc.page_count}")

            if mode_used == "client_word_boxes":
                entry = word_boxes_map.get(str(idx + 1)) or {}
                lines = _reconstruct_lines_from_word_boxes(entry)
                if not lines:
                    builder.notice_banner(
                        f"Page {idx + 1} — No OCR words supplied",
                        "No client OCR word boxes were supplied for this page.",
                    )
                else:
                    for ln in lines:
                        norm, d_cnt, v_cnt = normalize_tamil_text(ln, clean_ocr_artifacts=clean_ocr_artifacts)
                        doubled_vowels_cleaned += d_cnt
                        visual_order_warnings += v_cnt
                        _emit_line_styled(builder, norm, 10.5, False, preset)
                        paragraphs_written += 1
                continue

            if mode_used == "rendered_image_fallback":
                reason_label = (
                    f"Legacy glyph font detected ({inspection['legacyTamilFontHint']}) without /ToUnicode CMap."
                    if assessment == "glyph_warning"
                    else "No extractable Unicode text layer detected (scanned or image-only page)."
                )
                builder.notice_banner(
                    f"Diagnostic Notice (Page {idx + 1} — {assessment})",
                    f"{reason_label} Embedded rendered page image below for visual reference. Supply client OCR word_boxes_json for editable text reconstruction.",
                )
                paragraphs_written += 1
                raw_txt = (page.get_text("text") or "").strip()
                if raw_txt:
                    norm, d_cnt, v_cnt = normalize_tamil_text(raw_txt, clean_ocr_artifacts=clean_ocr_artifacts)
                    doubled_vowels_cleaned += d_cnt
                    visual_order_warnings += v_cnt
                    if norm.strip():
                        builder.paragraph(norm, size_pt=9.5, color=MUTED)
                        paragraphs_written += 1
                pix = page.get_pixmap(dpi=150, alpha=False)
                builder.add_image_bytes(
                    pix.tobytes("png"),
                    width_inches=6.0,
                    caption=f"Page {idx + 1} rendered at 150 DPI",
                )
                images_embedded += 1
                continue

            # unicode_extract path
            table_bboxes: list[pymupdf.Rect] = []
            try:
                tabs = page.find_tables()
                for t in tabs.tables:
                    rows = t.extract()
                    if not rows or not any(any(c for c in r) for r in rows):
                        continue
                    table_bboxes.append(pymupdf.Rect(t.bbox))
                    cleaned_rows: list[list[str]] = []
                    for row in rows:
                        cleaned_row: list[str] = []
                        for cell in row:
                            norm, d_cnt, v_cnt = normalize_tamil_text(
                                str(cell) if cell is not None else "",
                                clean_ocr_artifacts=clean_ocr_artifacts,
                            )
                            doubled_vowels_cleaned += d_cnt
                            visual_order_warnings += v_cnt
                            cleaned_row.append(norm)
                        cleaned_rows.append(cleaned_row)
                    builder.add_table(cleaned_rows)
                    tables_written += 1
            except Exception:
                pass

            td = page.get_text("dict")
            blocks = sorted(td.get("blocks", []), key=lambda b: (round(b["bbox"][1], 1), b["bbox"][0]))
            for b in blocks:
                if b.get("type") == 0:
                    br = pymupdf.Rect(b["bbox"])
                    if any(br.intersects(tb) for tb in table_bboxes):
                        continue
                    lines_out: list[str] = []
                    max_size = 0.0
                    bold_chars = 0
                    total_chars = 0
                    for ln in b.get("lines", []):
                        span_parts: list[str] = []
                        for sp in ln.get("spans", []):
                            st = sp.get("text", "")
                            if not st:
                                continue
                            span_parts.append(st)
                            sz = float(sp.get("size", 10.5))
                            max_size = max(max_size, sz)
                            flags = int(sp.get("flags", 0))
                            total_chars += len(st.strip())
                            if flags & 16:
                                bold_chars += len(st.strip())
                        joined_line = "".join(span_parts).strip()
                        if joined_line:
                            lines_out.append(joined_line)

                    if not lines_out:
                        continue
                    is_bold_block = total_chars > 0 and (bold_chars / total_chars) >= 0.7
                    for raw_line in lines_out:
                        norm, d_cnt, v_cnt = normalize_tamil_text(raw_line, clean_ocr_artifacts=clean_ocr_artifacts)
                        doubled_vowels_cleaned += d_cnt
                        visual_order_warnings += v_cnt
                        if norm.strip():
                            _emit_line_styled(builder, norm, max_size, is_bold_block, preset)
                            paragraphs_written += 1
                elif b.get("type") == 1 and b.get("image"):
                    try:
                        bw_in = max(0.8, min(6.0, (b["bbox"][2] - b["bbox"][0]) / 72.0))
                        builder.add_image_bytes(b["image"], width_inches=bw_in)
                        images_embedded += 1
                    except Exception:
                        pass

        docx_bytes = builder.to_bytes()
        stats = {
            "filename": filename,
            "style_preset": preset,
            "mode_used": mode_used,
            "assessment": assessment,
            "pages_converted": pages_converted,
            "total_pages": doc.page_count,
            "tamil_char_count": inspection["tamilCharCount"],
            "has_tounicode_cmap": inspection["hasToUnicodeCMap"],
            "legacy_tamil_font_hint": inspection["legacyTamilFontHint"],
            "paragraphs_written": paragraphs_written,
            "tables_written": tables_written,
            "images_embedded": images_embedded,
            "doubled_vowels_cleaned": doubled_vowels_cleaned,
            "visual_order_warnings": visual_order_warnings,
            "output_bytes": len(docx_bytes),
        }
        return docx_bytes, stats
    finally:
        doc.close()
