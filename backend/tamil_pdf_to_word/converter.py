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

from .doc_builder import (
    BLACK,
    FONT_NAME,
    MAGENTA,
    MUTED,
    BookBuilder,
    clean_xml_text,
    rgb_int_to_color,
)
from .tamil_dataset import resolve_tamil_sequence

try:
    from docx.enum.text import WD_ALIGN_PARAGRAPH
except Exception:  # pragma: no cover
    WD_ALIGN_PARAGRAPH = None

try:
    from app.services.tamil_legacy_encoding import (
        count_visual_order_anomalies,
        decode_legacy_tamil,
        detect_legacy_encoding,
        reorder_visual_tamil_and_normalize,
    )
    from app.services.tamil_pdf_fonts import (
        clean_font_family,
        contains_tamil,
        overlay_shaped_tamil_text,
        render_invisible_ocr_text,
        resolve_font_for_text,
    )
except Exception:
    detect_legacy_encoding = None  # type: ignore
    decode_legacy_tamil = None  # type: ignore
    reorder_visual_tamil_and_normalize = None  # type: ignore
    count_visual_order_anomalies = None  # type: ignore
    clean_font_family = None  # type: ignore
    contains_tamil = None  # type: ignore
    overlay_shaped_tamil_text = None  # type: ignore
    render_invisible_ocr_text = None  # type: ignore
    resolve_font_for_text = None  # type: ignore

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
    vowel-sign artifacts, count visual-order vowel anomalies before repair, and then
    deterministically reorder visual-order pre-base vowels (`ெகா` -> `கொ`).
    Returns (cleaned_text, doubled_vowels_cleaned, visual_order_warnings).
    """
    cleaned = clean_xml_text(text).replace("\u00a0", " ")
    if clean_ocr_artifacts:
        # Strip ghost replacement chars (\ufffd) and TAU-Paalai WinAnsi 'F' (0x46) before Tamil vowel signs
        cleaned = re.sub(r"([\u0b80-\u0bff])\ufffd+", r"\1", cleaned)
        cleaned = re.sub(r"\ufffd+([\u0b80-\u0bff])", r"\1", cleaned)
        cleaned = re.sub(r"([\u0b95-\u0bb9])F([\u0bca\u0bcb\u0bcc])", r"\1\2", cleaned)
        cleaned = cleaned.replace("\u0bcd\u0bcd", "\u0bcd")
    cleaned = unicodedata.normalize("NFC", cleaned)
    doubled_cleaned = 0
    if clean_ocr_artifacts:
        for bad, good in _DOUBLED_VOWEL_REPLACEMENTS:
            while bad in cleaned:
                cnt = cleaned.count(bad)
                doubled_cleaned += cnt
                cleaned = cleaned.replace(bad, good)
        cleaned = cleaned.replace("\u0bcd\u0bcd", "\u0bcd")
    if count_visual_order_anomalies is not None:
        visual_warnings = count_visual_order_anomalies(cleaned)
    else:
        visual_warnings = len(_VISUAL_ORDER_ANOMALY_RE.findall(cleaned))
    if reorder_visual_tamil_and_normalize is not None:
        cleaned = reorder_visual_tamil_and_normalize(cleaned)
    else:
        cleaned = re.sub(
            r"(^|[^\u0b95-\u0bb9])([\u0bc6\u0bc7\u0bc8])([\u0b95-\u0bb9])([\u0bbe\u0bd7])?",
            lambda m: f"{m.group(1)}{m.group(3)}{m.group(2)}{m.group(4) or ''}",
            cleaned,
        )
        cleaned = unicodedata.normalize("NFC", cleaned)
    cleaned = resolve_tamil_sequence(cleaned)
    return cleaned, doubled_cleaned, visual_warnings


def _repair_tamil_type0_cmaps(doc: pymupdf.Document, page_indices: list[int]) -> None:
    """
    In-memory repair for Type0 Tamil fonts (e.g. InDesign TAU-Paalai / TAU-Mullai)
    whose /ToUnicode CMap drops pulli (0x0BCD) on pulli-consonant ligatures or emits
    <FFFD> for pre-base vowel placeholders. Uses TTFont['glyf'] yMax geometry.
    """
    try:
        from fontTools.ttLib import TTFont
    except Exception:
        return

    repaired_tu_xrefs: set[int] = set()
    for idx in page_indices:
        try:
            fonts = doc[idx].get_fonts(full=True) or []
        except Exception:
            continue
        for f in fonts:
            xref, _, subtype, font_name, _, _, _ = f
            if subtype != "Type0":
                continue
            low_name = (font_name or "").lower()
            if not any(tok in low_name for tok in ("tau", "tamil", "latha", "vijaya", "nirmala", "noto")):
                continue
            try:
                obj = doc.xref_object(xref)
                m = re.search(r"/ToUnicode\s+(\d+)\s+0\s+R", obj)
                if not m:
                    continue
                tu_xref = int(m.group(1))
                if tu_xref in repaired_tu_xrefs:
                    continue
                repaired_tu_xrefs.add(tu_xref)

                cmap_txt = doc.xref_stream(tu_xref).decode("latin1", errors="replace")
                _, _, _, font_buf = doc.extract_font(xref)
                if not font_buf:
                    continue
                tt = TTFont(io.BytesIO(font_buf))
                if "glyf" not in tt:
                    continue
                glyf = tt["glyf"]

                consonant_gids: dict[int, list[int]] = {}
                for gm in re.finditer(r"<([0-9A-Fa-f]{4})>\s*<([0-9A-Fa-f]{4})>", cmap_txt):
                    gid = int(gm.group(1), 16)
                    cp = int(gm.group(2), 16)
                    if 0x0B95 <= cp <= 0x0BB9:
                        consonant_gids.setdefault(cp, []).append(gid)

                patches: dict[int, str] = {}
                for cp, gids in consonant_gids.items():
                    if len(gids) < 2:
                        continue
                    ymax_map: dict[int, int] = {}
                    for g in gids:
                        try:
                            gname = tt.getGlyphName(g)
                            if gname in glyf and hasattr(glyf[gname], "yMax"):
                                ymax_map[g] = int(glyf[gname].yMax)
                        except Exception:
                            continue
                    if not ymax_map:
                        continue
                    min_y = min(ymax_map.values())
                    for g, y in ymax_map.items():
                        if min_y > 0 and y > min_y * 1.25:
                            patches[g] = f"{cp:04X}0BCD"

                new_cmap = cmap_txt
                for g, repl in patches.items():
                    new_cmap = re.sub(
                        rf"<{g:04X}>\s*<[0-9A-Fa-f]+>",
                        f"<{g:04X}> <{repl}>",
                        new_cmap,
                        flags=re.IGNORECASE,
                    )
                if "<FFFD>" in new_cmap or "<fffd>" in new_cmap:
                    new_cmap = new_cmap.replace("<FFFD>", "<>").replace("<fffd>", "<>")
                if new_cmap != cmap_txt:
                    doc.update_stream(tu_xref, new_cmap.encode("latin1"))
            except Exception:
                continue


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


def _clean_font_family_safe(font_name: Optional[str]) -> tuple[str, bool, bool]:
    raw = (font_name or "").strip()
    if clean_font_family is not None:
        return clean_font_family(raw)
    if "+" in raw:
        raw = raw.split("+", 1)[1].strip()
    low = raw.lower()
    is_bold = any(tok in low for tok in ("bold", "gras", "semibold", "demi", "heavy", "black", "-bd"))
    is_italic = any(tok in low for tok in ("italic", "oblique", "slant", "-it", "boldit"))
    cleaned = re.sub(
        r"[\s,\-]*(?:Regular|Normal|BoldItalic|BoldOblique|Bold|Gras|Semibold|Semilight|Light|Italic|Oblique|MT|PSMT|PS)+$",
        "",
        raw,
        flags=re.IGNORECASE,
    ).strip(" -_,")
    return (cleaned or raw or FONT_NAME), is_bold, is_italic


def _build_page_font_lookup(doc: pymupdf.Document, page: pymupdf.Page) -> dict[str, dict[str, Any]]:
    lookup: dict[str, dict[str, Any]] = {}
    try:
        raw_fonts = page.get_fonts(full=True) or []
    except Exception:
        raw_fonts = []
    for f in raw_fonts:
        xref = int(f[0] or 0)
        raw_bf = str(f[3] or f[4] or "").strip()
        res_name = str(f[4] or "").strip()
        clean_bf = raw_bf.split("+", 1)[1] if "+" in raw_bf else raw_bf
        fam, _, _ = _clean_font_family_safe(clean_bf)
        has_tu = False
        if xref > 0:
            try:
                has_tu = doc.xref_get_key(xref, "ToUnicode")[0] != "null"
            except Exception:
                has_tu = False
        legacy_enc = detect_legacy_encoding(clean_bf) if (detect_legacy_encoding and not has_tu) else None
        entry = {
            "xref": xref,
            "basefont": clean_bf,
            "family": fam,
            "has_tounicode": has_tu,
            "legacy_enc": legacy_enc,
        }
        for key in (raw_bf, clean_bf, res_name, fam):
            if key:
                lookup.setdefault(key.lower(), entry)
    return lookup


def _decode_and_normalize_span_text(
    raw_text: str,
    *,
    legacy_enc: Optional[str],
    decode_legacy: bool,
    clean_ocr_artifacts: bool,
) -> tuple[str, int, int, bool]:
    """Decode legacy Tamil text if enabled, then normalize & repair visual-order Tamil."""
    if legacy_enc and decode_legacy and decode_legacy_tamil is not None:
        decoded = decode_legacy_tamil(raw_text, legacy_enc)
        norm, d_cnt, v_cnt = normalize_tamil_text(decoded, clean_ocr_artifacts=clean_ocr_artifacts)
        return norm, d_cnt, v_cnt, True
    norm, d_cnt, v_cnt = normalize_tamil_text(raw_text, clean_ocr_artifacts=clean_ocr_artifacts)
    return norm, d_cnt, v_cnt, False


def _cluster_spans_to_visual_lines(
    raw_spans: list[dict[str, Any]],
    font_lookup: dict[str, dict[str, Any]],
    *,
    decode_legacy: bool,
    clean_ocr_artifacts: bool,
) -> tuple[list[dict[str, Any]], int, int, set[str], set[str]]:
    """
    Cluster spans by visual y-baseline, merge adjacent same-style spans (repairing
    HarfBuzz/kerning splits like `ெ`+`கா`), decode legacy Tamil fonts, and return:
      (lines_list, doubled_cleaned, visual_warnings, font_families_used, legacy_fonts_decoded)
    Each entry in `lines_list` is:
      {"x0": float, "x1": float, "y_base": float, "runs": list[dict]}
    """
    if not raw_spans:
        return [], 0, 0, set(), set()

    sortable: list[dict[str, Any]] = []
    for sp in raw_spans:
        t = sp.get("text", "")
        if not t:
            continue
        sb = sp.get("bbox", [0, 0, 0, 0])
        so = sp.get("origin", [sb[0], sb[3]])
        y_base = float(so[1]) if len(so) >= 2 else float(sb[3])
        sortable.append({
            "sp": sp,
            "text": t,
            "x0": float(sb[0]),
            "x1": float(sb[2]),
            "y0": float(sb[1]),
            "y1": float(sb[3]),
            "y_base": y_base,
            "size": float(sp.get("size", 10.5)),
        })

    if not sortable:
        return [], 0, 0, set(), set()

    sortable.sort(key=lambda item: (round(item["y_base"], 1), item["x0"]))
    vis_lines: list[list[dict[str, Any]]] = []
    for item in sortable:
        if not vis_lines:
            vis_lines.append([item])
            continue
        prev_y = vis_lines[-1][0]["y_base"]
        tol = max(2.5, vis_lines[-1][0]["size"] * 0.45)
        if abs(item["y_base"] - prev_y) <= tol:
            vis_lines[-1].append(item)
        else:
            vis_lines.append([item])

    doubled_total = 0
    visual_total = 0
    families_used: set[str] = set()
    legacy_decoded_fonts: set[str] = set()
    out_lines: list[dict[str, Any]] = []

    for vline in vis_lines:
        vline.sort(key=lambda item: item["x0"])

        # Build styled tokens and merge adjacent same-style spans before decoding/normalization
        # so split Tamil sequences (`ெ` + `கா` or split legacy tokens) repair seamlessly.
        merged_raw: list[dict[str, Any]] = []
        for item in vline:
            sp = item["sp"]
            raw_font = str(sp.get("font") or FONT_NAME)
            clean_sp_font = raw_font.split("+", 1)[1] if "+" in raw_font else raw_font
            fam, name_b, name_i = _clean_font_family_safe(clean_sp_font)
            flags = int(sp.get("flags", 0))
            bold = bool(flags & 16) or name_b
            italic = bool(flags & 2) or name_i
            sz = round(float(sp.get("size", 10.5)), 2)
            color_int = int(sp.get("color", 0))

            matched_pf = font_lookup.get(clean_sp_font.lower()) or font_lookup.get(fam.lower())
            legacy_enc = matched_pf["legacy_enc"] if matched_pf else None
            if legacy_enc is None and decode_legacy and detect_legacy_encoding is not None:
                has_tu = matched_pf["has_tounicode"] if matched_pf else False
                if not has_tu:
                    legacy_enc = detect_legacy_encoding(clean_sp_font, item["text"])

            eff_fam = FONT_NAME if (legacy_enc and decode_legacy) else fam
            style_key = (eff_fam, round(sz, 1), color_int, bold, italic, legacy_enc or "")
            raw_txt = item["text"]
            col_gap_thresh = max(18.0, sz * 1.5)

            gap = (item["x0"] - merged_raw[-1]["x1"]) if merged_raw else 0.0
            is_col_break = bool(merged_raw and gap > col_gap_thresh)

            if merged_raw and merged_raw[-1]["style_key"] == style_key and not is_col_break:
                prev = merged_raw[-1]
                if gap > max(2.2, sz * 0.25):
                    if not prev["raw_text"].endswith((" ", "\t", "\u00a0")) and not raw_txt.startswith((" ", "\t", "\u00a0")):
                        prev["raw_text"] += " "
                prev["raw_text"] += raw_txt
                prev["x1"] = max(prev["x1"], item["x1"])
            else:
                if merged_raw and not is_col_break:
                    prev = merged_raw[-1]
                    if gap > max(2.2, sz * 0.25):
                        if not prev["raw_text"].endswith((" ", "\t", "\u00a0")) and not raw_txt.startswith((" ", "\t", "\u00a0")):
                            prev["raw_text"] += " "
                merged_raw.append({
                    "style_key": style_key,
                    "raw_text": raw_txt,
                    "font_family": eff_fam,
                    "orig_font": clean_sp_font,
                    "size_pt": sz,
                    "color_int": color_int,
                    "bold": bold,
                    "italic": italic,
                    "legacy_enc": legacy_enc,
                    "x0": item["x0"],
                    "x1": item["x1"],
                    "col_break": is_col_break,
                })

        runs: list[dict[str, Any]] = []
        col_segments: list[dict[str, Any]] = []
        for seg in merged_raw:
            norm_txt, d_cnt, v_cnt, did_legacy = _decode_and_normalize_span_text(
                seg["raw_text"],
                legacy_enc=seg["legacy_enc"],
                decode_legacy=decode_legacy,
                clean_ocr_artifacts=clean_ocr_artifacts,
            )
            doubled_total += d_cnt
            visual_total += v_cnt
            if not norm_txt:
                continue
            if did_legacy:
                legacy_decoded_fonts.add(seg["orig_font"] or seg["legacy_enc"] or "legacy")
            families_used.add(seg["font_family"])

            stripped = norm_txt.strip()
            if stripped:
                if not col_segments or seg.get("col_break"):
                    col_segments.append({
                        "x0": round(float(seg["x0"]), 2),
                        "x1": round(float(seg["x1"]), 2),
                        "text": stripped,
                    })
                else:
                    prev_cs = col_segments[-1]
                    need_sp = not prev_cs["text"].endswith(" ") and not norm_txt.startswith(" ")
                    prev_cs["text"] = (prev_cs["text"] + (" " if need_sp else "") + stripped).strip()
                    prev_cs["x1"] = max(prev_cs["x1"], round(float(seg["x1"]), 2))

            run_txt = ("   " + norm_txt.lstrip()) if seg.get("col_break") else norm_txt
            runs.append({
                "text": run_txt,
                "font_name": seg["font_family"],
                "size_pt": seg["size_pt"],
                "bold": seg["bold"],
                "italic": seg["italic"],
                "color": rgb_int_to_color(seg["color_int"]),
            })

        if runs and any(r["text"].strip() for r in runs):
            out_lines.append({
                "x0": min(it["x0"] for it in vline),
                "x1": max(it["x1"] for it in vline),
                "y_base": vline[0]["y_base"],
                "runs": runs,
                "col_segments": col_segments,
            })

    return out_lines, doubled_total, visual_total, families_used, legacy_decoded_fonts


def _infer_line_alignment(
    line_x0: float,
    line_x1: float,
    page_width: float,
    left_margin: float,
    right_margin: float,
):
    if WD_ALIGN_PARAGRAPH is None:
        return 0
    printable_w = max(72.0, page_width - left_margin - right_margin)
    line_w = max(0.0, line_x1 - line_x0)
    if line_w < printable_w * 0.78:
        line_cx = (line_x0 + line_x1) / 2.0
        page_cx = page_width / 2.0
        if abs(line_cx - page_cx) <= 22.0 and (line_x0 - left_margin) > 20.0:
            return WD_ALIGN_PARAGRAPH.CENTER
        if abs((page_width - right_margin) - line_x1) <= 18.0 and (line_x0 - left_margin) > printable_w * 0.35:
            return WD_ALIGN_PARAGRAPH.RIGHT
    return WD_ALIGN_PARAGRAPH.LEFT


def _extract_styled_table(
    t,
    all_page_spans: list[dict[str, Any]],
    font_lookup: dict[str, dict[str, Any]],
    *,
    decode_legacy: bool,
    clean_ocr_artifacts: bool,
) -> tuple[list[list[list[list[dict[str, Any]]]]], list[float], int, int, set[str], set[str]]:
    """
    Match each detected table cell bbox against `page.get_text("dict")` spans so
    Word table cells preserve exact multi-font runs and decode legacy Tamil fonts.
    """
    raw_rows = t.extract() or []
    doubled_total = 0
    visual_total = 0
    families_used: set[str] = set()
    legacy_fonts: set[str] = set()

    table_rows = getattr(t, "rows", None) or []
    if not table_rows:
        # Fallback to plain extracted strings
        rows_cells: list[list[list[list[dict[str, Any]]]]] = []
        for r_i, row in enumerate(raw_rows):
            row_out = []
            for cell_val in row:
                norm, d_cnt, v_cnt = normalize_tamil_text(
                    str(cell_val) if cell_val is not None else "",
                    clean_ocr_artifacts=clean_ocr_artifacts,
                )
                doubled_total += d_cnt
                visual_total += v_cnt
                families_used.add(FONT_NAME)
                cell_lines = [[{"text": norm.strip(), "font_name": FONT_NAME, "size_pt": 9.5, "bold": (r_i == 0), "italic": False, "color": BLACK}]] if norm.strip() else []
                row_out.append(cell_lines)
            rows_cells.append(row_out)
        return rows_cells, [], doubled_total, visual_total, families_used, legacy_fonts

    ncols = max((len(r.cells) for r in table_rows), default=0)
    if ncols == 0:
        return [], [], 0, 0, set(), set()

    # Detect thin empty separator columns sometimes emitted by find_tables
    keep_cols: list[int] = []
    col_widths: list[float] = []
    for c_i in range(ncols):
        widths_c = []
        has_content = False
        for r_i, tr in enumerate(table_rows):
            cb = tr.cells[c_i] if c_i < len(tr.cells) else None
            if cb is not None:
                widths_c.append(float(cb[2]) - float(cb[0]))
            if r_i < len(raw_rows) and c_i < len(raw_rows[r_i]) and str(raw_rows[r_i][c_i] or "").strip():
                has_content = True
        avg_w = (sum(widths_c) / len(widths_c)) if widths_c else 0.0
        if avg_w < 4.5 and not has_content and ncols > 1:
            continue
        keep_cols.append(c_i)
        col_widths.append(max(24.0, avg_w))

    if not keep_cols:
        keep_cols = list(range(ncols))

    rows_cells_out: list[list[list[list[dict[str, Any]]]]] = []
    for r_i, tr in enumerate(table_rows):
        row_out: list[list[list[dict[str, Any]]]] = []
        for c_i in keep_cols:
            cb = tr.cells[c_i] if c_i < len(tr.cells) else None
            matched_spans: list[dict[str, Any]] = []
            if cb is not None:
                crect = pymupdf.Rect(cb) + (-1.5, -1.5, 1.5, 1.5)
                for sp in all_page_spans:
                    sb = sp.get("bbox", [0, 0, 0, 0])
                    cx = (float(sb[0]) + float(sb[2])) / 2.0
                    cy = (float(sb[1]) + float(sb[3])) / 2.0
                    if crect.contains(pymupdf.Point(cx, cy)):
                        matched_spans.append(sp)
            if matched_spans:
                lines, d_cnt, v_cnt, fams, leg = _cluster_spans_to_visual_lines(
                    matched_spans,
                    font_lookup,
                    decode_legacy=decode_legacy,
                    clean_ocr_artifacts=clean_ocr_artifacts,
                )
                doubled_total += d_cnt
                visual_total += v_cnt
                families_used.update(fams)
                legacy_fonts.update(leg)
                row_out.append([ln["runs"] for ln in lines])
            else:
                raw_txt = ""
                if r_i < len(raw_rows) and c_i < len(raw_rows[r_i]) and raw_rows[r_i][c_i] is not None:
                    raw_txt = str(raw_rows[r_i][c_i])
                norm, d_cnt, v_cnt = normalize_tamil_text(raw_txt, clean_ocr_artifacts=clean_ocr_artifacts)
                doubled_total += d_cnt
                visual_total += v_cnt
                if norm.strip():
                    families_used.add(FONT_NAME)
                    row_out.append([[{
                        "text": norm.strip(),
                        "font_name": FONT_NAME,
                        "size_pt": 9.5,
                        "bold": (r_i == 0),
                        "italic": False,
                        "color": BLACK,
                    }]])
                else:
                    row_out.append([])
        rows_cells_out.append(row_out)

    return rows_cells_out, col_widths, doubled_total, visual_total, families_used, legacy_fonts


def _emit_line_styled(
    builder: BookBuilder,
    line_text: str,
    max_font_size: float,
    is_bold_block: bool,
    style_preset: str,
    line_runs: Optional[list[dict[str, Any]]] = None,
) -> None:
    if not line_text.strip():
        return
    primary_font = FONT_NAME
    if line_runs:
        distinct = [r["font_name"] for r in line_runs if r.get("text", "").strip()]
        if distinct:
            primary_font = distinct[0]

    if style_preset == "book_qa":
        if max_font_size >= 14.5 and len(line_text) < 120:
            builder.heading(line_text, level=1, color=MAGENTA)
            return
        if max_font_size >= 12.2 and len(line_text) < 120:
            builder.subheading(line_text, indent_cm=0.0)
            return
        bm = _BULLET_RE.match(line_text)
        if bm:
            builder.bullet(bm.group(2), marker=bm.group(1), font_name=primary_font)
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
            builder.subheading(line_text, font_name=primary_font)
            return
        if line_runs and len({r["font_name"] for r in line_runs if r.get("text", "").strip()}) > 1:
            builder.add_multi_run_paragraph(line_runs, left_indent_pt=22.7)
            return
        builder.answer(line_text, font_name=primary_font)
    else:
        # clean_document preset
        if max_font_size >= 15.0 and len(line_text) < 140:
            builder.heading(line_text, level=1, color=BLACK)
        elif max_font_size >= 12.5 and len(line_text) < 140:
            builder.heading(line_text, level=2, color=BLACK)
        else:
            bm = _BULLET_RE.match(line_text)
            if bm:
                builder.bullet(bm.group(2), marker=bm.group(1), indent_cm=0.8, font_name=primary_font)
            elif line_runs and len({r["font_name"] for r in line_runs if r.get("text", "").strip()}) > 1:
                builder.add_multi_run_paragraph(line_runs)
            else:
                builder.paragraph(line_text, bold=is_bold_block, font_name=primary_font)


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
    decode_legacy_fonts: Optional[bool] = None,
    word_boxes_json: Any = None,
    visual_ocr: bool = False,
    filename: str = "document.pdf",
) -> tuple[bytes, dict[str, Any]]:
    """
    Convert a Tamil (or multilingual) PDF in memory to a styled .docx document.
    Supports `style_preset`:
      - `'preserve_template'`: mirrors source page size/margins, reading-order interleaving,
        multi-font spans, styled table cells, proportional images, and legacy Tamil decoding.
      - `'book_qa'` / `'clean_document'`: backward-compatible Q&A / clean document styling.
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
    if preset not in ("book_qa", "clean_document", "preserve_template"):
        raise TamilConversionError(
            400,
            "INVALID_STYLE_PRESET",
            f"Unsupported style_preset '{style_preset}'. Use 'book_qa', 'clean_document', or 'preserve_template'.",
        )

    eff_decode_legacy = bool(decode_legacy_fonts) if decode_legacy_fonts is not None else (preset == "preserve_template")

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
        if clean_ocr_artifacts:
            _repair_tamil_type0_cmaps(doc, page_indices)
            # Re-open in-memory if any ToUnicode stream was patched so MuPDF picks up the updated CMaps
            doc = pymupdf.open(stream=doc.tobytes(), filetype="pdf")
        word_boxes_map = _parse_word_boxes_payload(word_boxes_json)
        inspection = _inspect_pdf_tamil_state(doc, pdf_bytes, page_indices)
        assessment = inspection["assessment"]

        has_word_boxes = any(
            str(idx + 1) in word_boxes_map and bool(word_boxes_map[str(idx + 1)].get("words"))
            for idx in page_indices
        )

        # Deterministic non-Unicode / scanned handling (no external CLI).
        # Backward compatibility: `glyph_warning` triggers fallback/422/503 unless `decode_legacy_fonts` is enabled.
        is_non_unicode_case = (
            (assessment == "glyph_warning" and not eff_decode_legacy)
            or assessment == "no_text_detected"
            or (assessment == "ocr_recommended" and inspection["totalCharCount"] == 0 and not eff_decode_legacy)
        )

        eff_borders = include_page_borders and (preset != "preserve_template")

        if visual_ocr and (is_non_unicode_case or not inspection["hasTamilUnicodeCodepoints"]) and not has_word_boxes:
            from .layout_analyzer import analyze_tamil_pdf, export_analysis_to_docx

            analysis = analyze_tamil_pdf(
                pdf_bytes,
                filename=filename,
                password=password,
                page_range=page_range,
                analysis_mode="auto",
                decode_legacy_fonts=eff_decode_legacy,
                clean_ocr_artifacts=clean_ocr_artifacts,
                word_boxes_json=word_boxes_json,
                include_page_images=False,
            )
            if any(p.mode_used in ("visual_ocr", "hybrid") and p.characters for p in analysis.pages):
                docx_bytes = export_analysis_to_docx(
                    analysis,
                    style_preset=preset,
                    include_page_borders=eff_borders,
                )
                stats = {
                    "filename": filename,
                    "style_preset": preset,
                    "mode_used": analysis.mode_used,
                    "assessment": analysis.assessment,
                    "pages_converted": len(analysis.pages),
                    "total_pages": doc.page_count,
                    "tamil_char_count": analysis.stats.get("tamil_char_count", 0),
                    "has_tounicode_cmap": inspection["hasToUnicodeCMap"],
                    "legacy_tamil_font_hint": inspection["legacyTamilFontHint"],
                    "paragraphs_written": analysis.stats.get("line_count", 0),
                    "tables_written": sum(1 for p in analysis.pages for r in p.regions if r.kind == "table"),
                    "images_embedded": 0,
                    "doubled_vowels_cleaned": analysis.stats.get("doubled_vowels_cleaned", 0),
                    "visual_order_warnings": analysis.stats.get("visual_order_warnings", 0),
                    "font_families_preserved": analysis.stats.get("font_families_preserved", []),
                    "legacy_fonts_decoded": analysis.stats.get("legacy_fonts_decoded", []),
                    "output_bytes": len(docx_bytes),
                }
                return docx_bytes, stats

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

        builder = BookBuilder(include_page_borders=eff_borders, style_preset=preset)
        doubled_vowels_cleaned = 0
        visual_order_warnings = 0
        paragraphs_written = 0
        tables_written = 0
        images_embedded = 0
        pages_converted = 0
        font_families_preserved: set[str] = set()
        legacy_fonts_decoded: set[str] = set()
        mode_used = "unicode_extract"

        if has_word_boxes and is_non_unicode_case:
            mode_used = "client_word_boxes"
        elif is_non_unicode_case:
            mode_used = "rendered_image_fallback"
        elif assessment == "glyph_warning" and eff_decode_legacy:
            mode_used = "legacy_decode"

        for pos, idx in enumerate(page_indices):
            page = doc[idx]
            pages_converted += 1

            if preset == "preserve_template":
                td = page.get_text("dict")
                raw_blocks = td.get("blocks", [])
                content_rects = [pymupdf.Rect(b["bbox"]) for b in raw_blocks if b.get("bbox")]
                if content_rects:
                    min_x0 = min(r.x0 for r in content_rects)
                    max_x1 = max(r.x1 for r in content_rects)
                    min_y0 = min(r.y0 for r in content_rects)
                    max_y1 = max(r.y1 for r in content_rects)
                    lm = max(24.0, min(96.0, min_x0))
                    rm = max(24.0, min(96.0, page.rect.width - max_x1))
                    tm = max(24.0, min(96.0, min_y0))
                    bm = max(24.0, min(96.0, page.rect.height - max_y1))
                else:
                    lm = rm = tm = bm = 48.0
                builder.configure_page_section(
                    pos,
                    width_pt=page.rect.width,
                    height_pt=page.rect.height,
                    left_margin_pt=lm,
                    right_margin_pt=rm,
                    top_margin_pt=tm,
                    bottom_margin_pt=bm,
                )
            else:
                if pos > 0:
                    builder.page_break()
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
                        font_families_preserved.add(FONT_NAME)
                        if preset == "preserve_template":
                            builder.paragraph(norm, font_name=FONT_NAME)
                        else:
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

            font_lookup = _build_page_font_lookup(doc, page)
            td = page.get_text("dict")
            all_page_spans: list[dict[str, Any]] = []
            for b in td.get("blocks", []):
                if b.get("type") == 0:
                    for ln in b.get("lines", []):
                        for sp in ln.get("spans", []):
                            if sp.get("text"):
                                all_page_spans.append(sp)

            table_bboxes: list[pymupdf.Rect] = []
            table_elements: list[tuple[str, tuple[float, float], Any]] = []
            try:
                tabs = page.find_tables()
                for t in tabs.tables:
                    rows = t.extract()
                    if not rows or not any(any(c for c in r) for r in rows):
                        continue
                    tb = pymupdf.Rect(t.bbox)
                    table_bboxes.append(tb)
                    table_elements.append(("table", (round(tb.y0, 1), tb.x0), t))
            except Exception:
                pass

            if preset == "preserve_template":
                elements: list[tuple[str, tuple[float, float], Any]] = list(table_elements)
                for b in td.get("blocks", []):
                    btype = b.get("type")
                    if btype == 0:
                        br = pymupdf.Rect(b["bbox"])
                        if any((br & tb).get_area() > 0.25 * max(1.0, br.get_area()) for tb in table_bboxes):
                            continue
                        elements.append(("text", (round(br.y0, 1), br.x0), b))
                    elif btype == 1 and b.get("image"):
                        br = pymupdf.Rect(b["bbox"])
                        elements.append(("image", (round(br.y0, 1), br.x0), b))

                elements.sort(key=lambda el: el[1])
                printable_max_in = max(2.0, (page.rect.width - lm - rm) / 72.0)

                for kind, _, payload in elements:
                    if kind == "table":
                        rows_cells, col_widths, d_cnt, v_cnt, fams, leg = _extract_styled_table(
                            payload,
                            all_page_spans,
                            font_lookup,
                            decode_legacy=eff_decode_legacy,
                            clean_ocr_artifacts=clean_ocr_artifacts,
                        )
                        doubled_vowels_cleaned += d_cnt
                        visual_order_warnings += v_cnt
                        font_families_preserved.update(fams)
                        legacy_fonts_decoded.update(leg)
                        if rows_cells:
                            builder.add_styled_table(rows_cells, col_widths_pt=col_widths)
                            tables_written += 1
                    elif kind == "text":
                        block_spans = [
                            sp
                            for ln in payload.get("lines", [])
                            for sp in ln.get("spans", [])
                            if sp.get("text")
                        ]
                        vis_lines, d_cnt, v_cnt, fams, leg = _cluster_spans_to_visual_lines(
                            block_spans,
                            font_lookup,
                            decode_legacy=eff_decode_legacy,
                            clean_ocr_artifacts=clean_ocr_artifacts,
                        )
                        doubled_vowels_cleaned += d_cnt
                        visual_order_warnings += v_cnt
                        font_families_preserved.update(fams)
                        legacy_fonts_decoded.update(leg)
                        for ln_obj in vis_lines:
                            align = _infer_line_alignment(
                                ln_obj["x0"],
                                ln_obj["x1"],
                                page.rect.width,
                                lm,
                                rm,
                            )
                            indent_pt = max(0.0, ln_obj["x0"] - lm) if align == WD_ALIGN_PARAGRAPH.LEFT else 0.0
                            builder.add_multi_run_paragraph(
                                ln_obj["runs"],
                                align=align,
                                space_before_pt=0.0,
                                space_after_pt=2.0,
                                left_indent_pt=indent_pt if indent_pt > 8.0 else 0.0,
                            )
                            paragraphs_written += 1
                    elif kind == "image":
                        try:
                            bb = payload["bbox"]
                            bw_in = max(0.4, min(printable_max_in, (bb[2] - bb[0]) / 72.0))
                            img_cx = (bb[0] + bb[2]) / 2.0
                            img_align = WD_ALIGN_PARAGRAPH.CENTER if abs(img_cx - page.rect.width / 2.0) <= 32.0 else WD_ALIGN_PARAGRAPH.LEFT
                            builder.add_image_bytes(
                                payload["image"],
                                width_inches=bw_in,
                                align=img_align,
                                max_width_inches=printable_max_in,
                            )
                            images_embedded += 1
                        except Exception:
                            pass
            else:
                # book_qa / clean_document preset (preserving backward compatibility)
                for _, _, t_obj in table_elements:
                    rows = t_obj.extract()
                    if eff_decode_legacy:
                        rows_cells, col_widths, d_cnt, v_cnt, fams, leg = _extract_styled_table(
                            t_obj,
                            all_page_spans,
                            font_lookup,
                            decode_legacy=True,
                            clean_ocr_artifacts=clean_ocr_artifacts,
                        )
                        doubled_vowels_cleaned += d_cnt
                        visual_order_warnings += v_cnt
                        font_families_preserved.update(fams)
                        legacy_fonts_decoded.update(leg)
                        if rows_cells:
                            builder.add_styled_table(rows_cells, col_widths_pt=col_widths)
                            tables_written += 1
                    else:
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

                blocks = sorted(td.get("blocks", []), key=lambda b: (round(b["bbox"][1], 1), b["bbox"][0]))
                for b in blocks:
                    if b.get("type") == 0:
                        br = pymupdf.Rect(b["bbox"])
                        if any(br.intersects(tb) for tb in table_bboxes):
                            continue
                        block_spans = [
                            sp
                            for ln in b.get("lines", [])
                            for sp in ln.get("spans", [])
                            if sp.get("text")
                        ]
                        vis_lines, d_cnt, v_cnt, fams, leg = _cluster_spans_to_visual_lines(
                            block_spans,
                            font_lookup,
                            decode_legacy=eff_decode_legacy,
                            clean_ocr_artifacts=clean_ocr_artifacts,
                        )
                        doubled_vowels_cleaned += d_cnt
                        visual_order_warnings += v_cnt
                        font_families_preserved.update(fams)
                        legacy_fonts_decoded.update(leg)
                        if not vis_lines:
                            continue

                        max_size = max(
                            (r["size_pt"] for ln_obj in vis_lines for r in ln_obj["runs"]),
                            default=10.5,
                        )
                        total_chars = sum(len(r["text"].strip()) for ln_obj in vis_lines for r in ln_obj["runs"])
                        bold_chars = sum(
                            len(r["text"].strip())
                            for ln_obj in vis_lines
                            for r in ln_obj["runs"]
                            if r["bold"]
                        )
                        is_bold_block = total_chars > 0 and (bold_chars / total_chars) >= 0.7

                        for ln_obj in vis_lines:
                            joined_line = "".join(r["text"] for r in ln_obj["runs"]).strip()
                            if joined_line:
                                _emit_line_styled(
                                    builder,
                                    joined_line,
                                    max_size,
                                    is_bold_block,
                                    preset,
                                    line_runs=ln_obj["runs"],
                                )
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
            "font_families_preserved": sorted(font_families_preserved),
            "legacy_fonts_decoded": sorted(legacy_fonts_decoded),
            "output_bytes": len(docx_bytes),
        }
        return docx_bytes, stats
    finally:
        doc.close()


def upgrade_pdf_to_editable_tamil(
    pdf_bytes: bytes,
    *,
    password: Optional[str] = None,
    page_range: Optional[str] = None,
    decode_legacy_fonts: bool = True,
    clean_ocr_artifacts: bool = True,
    word_boxes_json: Any = None,
    filename: str = "document.pdf",
) -> tuple[bytes, dict[str, Any]]:
    """
    Upgrade a PDF into an editable, HarfBuzz-shaped, /ToUnicode-valid Tamil PDF:
      - Legacy-encoded spans (Bamini/TSCII/TAB/TAM/Vanavil) or spans with visual-order
        anomalies are redacted tightly (`PDF_REDACT_IMAGE_NONE`, preserving background/borders)
        and re-overlaid with HarfBuzz-shaped + /ToUnicode-patched + /ActualText-wrapped Tamil text.
      - Image-only pages with `word_boxes_json` receive an invisible (`3 Tr`) HarfBuzz Tamil OCR layer.
      - Already-valid Unicode spans, tables, vector graphics, and images remain untouched.
    """
    if not pdf_bytes:
        raise TamilConversionError(400, "EMPTY_FILE", f"'{filename}' is empty.")
    if PDF_MAGIC not in pdf_bytes[:1024]:
        raise TamilConversionError(
            415,
            "INVALID_PDF_SIGNATURE",
            "Unsupported or invalid PDF file (missing %PDF- header).",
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
        if clean_ocr_artifacts:
            _repair_tamil_type0_cmaps(doc, page_indices)
            # Re-open in-memory if any ToUnicode stream was patched so MuPDF picks up the updated CMaps
            doc = pymupdf.open(stream=doc.tobytes(), filetype="pdf")
        word_boxes_map = _parse_word_boxes_payload(word_boxes_json)

        spans_upgraded = 0
        ocr_words_embedded = 0
        legacy_fonts_upgraded: set[str] = set()

        for idx in page_indices:
            page = doc[idx]
            font_lookup = _build_page_font_lookup(doc, page)
            td = page.get_text("dict")
            raw_spans: list[dict[str, Any]] = []
            for b in td.get("blocks", []):
                if b.get("type") == 0:
                    for ln in b.get("lines", []):
                        for sp in ln.get("spans", []):
                            if sp.get("text"):
                                raw_spans.append(sp)

            if not raw_spans:
                wb_entry = word_boxes_map.get(str(idx + 1))
                if wb_entry and wb_entry.get("words") and render_invisible_ocr_text is not None:
                    for w in wb_entry["words"]:
                        w_txt, _, _ = normalize_tamil_text(w["text"], clean_ocr_artifacts=clean_ocr_artifacts)
                        if not w_txt:
                            continue
                        x0 = float(w["left"])
                        y0 = float(w["top"])
                        bh = max(4.0, float(w["height"]))
                        fs = max(6.0, bh * 0.85)
                        bw = max(32.0, len(w_txt) * fs * 1.15)
                        box = pymupdf.Rect(x0, y0, min(page.rect.width, x0 + bw), min(page.rect.height, y0 + bh + 4.0))
                        render_invisible_ocr_text(page, box, w_txt, font_size=fs, baseline_y=y0 + bh * 0.85)
                        ocr_words_embedded += 1
                continue

            # Cluster spans on visual lines so split legacy or visual-order spans repair together
            sortable = []
            for sp in raw_spans:
                t = sp.get("text", "")
                if not t:
                    continue
                sb = sp.get("bbox", [0, 0, 0, 0])
                so = sp.get("origin", [sb[0], sb[3]])
                y_base = float(so[1]) if len(so) >= 2 else float(sb[3])
                sortable.append({
                    "sp": sp,
                    "text": t,
                    "x0": float(sb[0]),
                    "y0": float(sb[1]),
                    "x1": float(sb[2]),
                    "y1": float(sb[3]),
                    "y_base": y_base,
                    "size": float(sp.get("size", 11.0)),
                })

            sortable.sort(key=lambda item: (round(item["y_base"], 1), item["x0"]))
            vis_lines: list[list[dict[str, Any]]] = []
            for item in sortable:
                if not vis_lines or abs(item["y_base"] - vis_lines[-1][0]["y_base"]) > max(2.5, vis_lines[-1][0]["size"] * 0.45):
                    vis_lines.append([item])
                else:
                    vis_lines[-1].append(item)

            pending_replacements: list[dict[str, Any]] = []
            for vline in vis_lines:
                vline.sort(key=lambda item: item["x0"])
                # Group consecutive spans that need upgrade and share the same style
                cur_group: Optional[dict[str, Any]] = None

                def flush_group() -> None:
                    nonlocal cur_group
                    if cur_group is not None:
                        pending_replacements.append(cur_group)
                        cur_group = None

                for item in vline:
                    sp = item["sp"]
                    raw_txt = item["text"]
                    raw_font = str(sp.get("font") or FONT_NAME)
                    clean_sp_font = raw_font.split("+", 1)[1] if "+" in raw_font else raw_font
                    fam, nb, ni = _clean_font_family_safe(clean_sp_font)
                    flags = int(sp.get("flags", 0))
                    bold = bool(flags & 16) or nb
                    italic = bool(flags & 2) or ni
                    sz = float(sp.get("size", 11.0))
                    c_int = int(sp.get("color", 0))
                    rgb = (((c_int >> 16) & 255) / 255.0, ((c_int >> 8) & 255) / 255.0, (c_int & 255) / 255.0)

                    matched_pf = font_lookup.get(clean_sp_font.lower()) or font_lookup.get(fam.lower())
                    has_tu = matched_pf["has_tounicode"] if matched_pf else False
                    legacy_enc = matched_pf["legacy_enc"] if matched_pf else None
                    if legacy_enc is None and decode_legacy_fonts and not has_tu and detect_legacy_encoding is not None:
                        legacy_enc = detect_legacy_encoding(clean_sp_font, raw_txt)

                    is_legacy = bool(legacy_enc and decode_legacy_fonts)
                    v_anom = count_visual_order_anomalies(raw_txt) if count_visual_order_anomalies else len(_VISUAL_ORDER_ANOMALY_RE.findall(raw_txt))
                    needs_repair = is_legacy or (v_anom > 0)

                    if not needs_repair:
                        flush_group()
                        continue

                    eff_fam = FONT_NAME if is_legacy else fam
                    eff_xref = None if is_legacy else (matched_pf["xref"] if matched_pf else None)
                    style_key = (eff_fam, round(sz, 1), c_int, bold, italic, legacy_enc or "")
                    rect = pymupdf.Rect(item["x0"], item["y0"], item["x1"], item["y1"])

                    if cur_group is not None and cur_group["style_key"] == style_key and (item["x0"] - cur_group["rect"].x1) <= max(6.0, sz * 0.8):
                        gap = item["x0"] - cur_group["rect"].x1
                        if gap > max(2.2, sz * 0.25) and not cur_group["raw_text"].endswith((" ", "\t")) and not raw_txt.startswith((" ", "\t")):
                            cur_group["raw_text"] += " "
                        cur_group["raw_text"] += raw_txt
                        cur_group["rect"] |= rect
                    else:
                        flush_group()
                        cur_group = {
                            "style_key": style_key,
                            "raw_text": raw_txt,
                            "rect": rect,
                            "y_base": item["y_base"],
                            "font_family": eff_fam,
                            "font_xref": eff_xref,
                            "orig_font": clean_sp_font,
                            "font_size": sz,
                            "color_rgb": rgb,
                            "bold": bold,
                            "italic": italic,
                            "legacy_enc": legacy_enc,
                            "is_legacy": is_legacy,
                        }
                flush_group()

            if pending_replacements and overlay_shaped_tamil_text is not None:
                for rep in pending_replacements:
                    page.add_redact_annot(rep["rect"], fill=False)
                page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE)

                for rep in pending_replacements:
                    norm_txt, _, _, did_leg = _decode_and_normalize_span_text(
                        rep["raw_text"],
                        legacy_enc=rep["legacy_enc"],
                        decode_legacy=decode_legacy_fonts,
                        clean_ocr_artifacts=clean_ocr_artifacts,
                    )
                    if not norm_txt.strip():
                        continue
                    if did_leg:
                        legacy_fonts_upgraded.add(rep["orig_font"] or rep["legacy_enc"] or "legacy")
                    box = pymupdf.Rect(
                        rep["rect"].x0,
                        rep["rect"].y0,
                        min(page.rect.width - 12.0, max(rep["rect"].x1 + 12.0, rep["rect"].x0 + len(norm_txt) * rep["font_size"] * 0.9)),
                        rep["rect"].y1,
                    )
                    overlay_shaped_tamil_text(
                        page,
                        box,
                        norm_txt,
                        font_xref=rep["font_xref"],
                        font_family=rep["font_family"],
                        font_size=rep["font_size"],
                        color_rgb=rep["color_rgb"],
                        bold=rep["bold"],
                        italic=rep["italic"],
                        target_baseline_y=rep["y_base"],
                        single_line=True,
                    )
                    spans_upgraded += 1

        out_pdf_bytes = doc.tobytes(garbage=3, deflate=True)
        return out_pdf_bytes, {
            "spans_upgraded": spans_upgraded,
            "ocr_words_embedded": ocr_words_embedded,
            "legacy_fonts_upgraded": sorted(legacy_fonts_upgraded),
        }
    finally:
        doc.close()


def convert_tamil_pdf_dual(
    pdf_bytes: bytes,
    *,
    password: Optional[str] = None,
    page_range: Optional[str] = None,
    style_preset: str = "preserve_template",
    include_page_borders: bool = False,
    clean_ocr_artifacts: bool = True,
    decode_legacy_fonts: bool = True,
    word_boxes_json: Any = None,
    filename: str = "document.pdf",
) -> tuple[bytes, bytes, dict[str, Any]]:
    """
    Produce BOTH:
      1. An editable, HarfBuzz-shaped, /ToUnicode-valid PDF (`editable_pdf_bytes`)
      2. A template-preserving multi-font `.docx` Word document (`docx_bytes`)
    Returns `(editable_pdf_bytes, docx_bytes, combined_stats)`.
    """
    docx_bytes, docx_stats = convert_tamil_pdf_to_docx(
        pdf_bytes,
        password=password,
        page_range=page_range,
        style_preset=style_preset,
        include_page_borders=include_page_borders,
        clean_ocr_artifacts=clean_ocr_artifacts,
        ocr_fallback=False,
        strict_unicode=False,
        decode_legacy_fonts=decode_legacy_fonts,
        word_boxes_json=word_boxes_json,
        filename=filename,
    )
    editable_pdf_bytes, pdf_stats = upgrade_pdf_to_editable_tamil(
        pdf_bytes,
        password=password,
        page_range=page_range,
        decode_legacy_fonts=decode_legacy_fonts,
        clean_ocr_artifacts=clean_ocr_artifacts,
        word_boxes_json=word_boxes_json,
        filename=filename,
    )
    combined_stats = {
        **docx_stats,
        "editable_pdf": pdf_stats,
        "pdf_output_bytes": len(editable_pdf_bytes),
    }
    return editable_pdf_bytes, docx_bytes, combined_stats
