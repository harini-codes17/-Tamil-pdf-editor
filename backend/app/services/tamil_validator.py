import re
from typing import Any, Optional

from ..security import validate_pdf_bytes
from .pdf_core import open_pdf_checked
from .tamil_legacy_encoding import detect_legacy_encoding

TAMIL_UNICODE_RE = re.compile(r"[\u0B80-\u0BFF]")
LEGACY_TAMIL_FONT_PATTERNS = (
    re.compile(r"bamini", re.IGNORECASE),
    re.compile(r"tscii", re.IGNORECASE),
    re.compile(r"\btab\b", re.IGNORECASE),
    re.compile(r"\btam\b", re.IGNORECASE),
    re.compile(r"ltm", re.IGNORECASE),
    re.compile(r"vanavil", re.IGNORECASE),
    re.compile(r"mylai", re.IGNORECASE),
)


def validate_tamil_pdf(
    pdf_bytes: bytes,
    filename: str = "input.pdf",
    password: Optional[str] = None,
) -> dict[str, Any]:
    """
    Validate a PDF for Tamil Unicode readiness vs. legacy glyph-encoded fonts or scanned pages.
    """
    validate_pdf_bytes(pdf_bytes, filename)
    doc = open_pdf_checked(pdf_bytes, password)
    try:
        latin1 = pdf_bytes.decode("latin-1", errors="ignore")
        has_tounicode_cmap = bool(re.search(r"/ToUnicode\b", latin1))

        font_names: list[str] = []
        seen_fonts: set[str] = set()
        tamil_char_count = 0
        total_non_ws_chars = 0
        preview_chunks: list[str] = []

        for idx in range(doc.page_count):
            page = doc[idx]
            for f in page.get_fonts(full=True):
                bf = str(f[3] or f[4] or "").strip()
                if "+" in bf:
                    bf = bf.split("+", 1)[1]
                if bf and bf not in seen_fonts:
                    seen_fonts.add(bf)
                    font_names.append(bf)
            txt = page.get_text("text") or ""
            tamil_char_count += len(TAMIL_UNICODE_RE.findall(txt))
            stripped = txt.strip()
            total_non_ws_chars += len(stripped)
            if stripped and len(" ".join(preview_chunks)) < 240:
                preview_chunks.append(stripped)

        for m in re.finditer(r"/BaseFont\s*/([A-Za-z0-9_+\-]+)", latin1):
            bf = m.group(1)
            if "+" in bf:
                bf = bf.split("+", 1)[1]
            if bf and bf not in seen_fonts:
                seen_fonts.add(bf)
                font_names.append(bf)

        legacy_hint: Optional[str] = None
        detected_legacy_encoding: Optional[str] = None
        for name in font_names:
            enc = detect_legacy_encoding(name)
            if enc is not None:
                legacy_hint = name
                detected_legacy_encoding = enc
                break
            if any(p.search(name) for p in LEGACY_TAMIL_FONT_PATTERNS):
                legacy_hint = name
                break

        has_tamil_unicode = tamil_char_count > 0 or bool(re.search(r"0B[89A-F][0-9A-F]", latin1, re.IGNORECASE))
        sample_preview = re.sub(r"\s+", " ", " ".join(preview_chunks)).strip()[:240]
        legacy_decoding_supported = detected_legacy_encoding is not None

        if legacy_hint and not has_tounicode_cmap and tamil_char_count == 0:
            assessment = "glyph_warning"
            recommendation = (
                f'Legacy Tamil font "{legacy_hint}" detected without a /ToUnicode CMap. '
                "Direct text extraction will produce garbled glyphs; automatic legacy decoding (convert-dual / decode_legacy_fonts) or client-side Tamil OCR word_boxes_json is supported."
            )
        elif tamil_char_count > 0 and (has_tounicode_cmap or total_non_ws_chars > 0):
            assessment = "unicode_ready"
            recommendation = (
                "PDF contains extractable Tamil Unicode codepoints and /ToUnicode mapping. "
                "Ready for native Tamil PDF-to-Word conversion."
            )
        elif (font_names and not has_tounicode_cmap) or (total_non_ws_chars > 0 and tamil_char_count == 0 and not has_tounicode_cmap):
            assessment = "ocr_recommended"
            recommendation = (
                "Fonts found without /ToUnicode CMap or Tamil Unicode codepoints. "
                "Text may be non-extractable or glyph-encoded; client-side OCR fallback is recommended."
            )
        elif total_non_ws_chars > 0:
            assessment = "unicode_ready"
            recommendation = (
                "PDF contains extractable Unicode text (no Tamil Unicode block characters detected). "
                "Safe for direct document conversion."
            )
        else:
            assessment = "no_text_detected"
            recommendation = (
                "No embedded text layer detected (likely scanned image PDF). "
                "Provide client-side OCR word_boxes_json or convert with rendered-image fallback."
            )

        return {
            "assessment": assessment,
            "hasToUnicodeCMap": has_tounicode_cmap,
            "hasTamilUnicodeCodepoints": tamil_char_count > 0,
            "tamilCharCount": tamil_char_count,
            "pageCount": doc.page_count,
            "legacyTamilFontHint": legacy_hint,
            "legacyDecodingSupported": legacy_decoding_supported,
            "detectedLegacyEncoding": detected_legacy_encoding,
            "fontNamesDetected": font_names[:20],
            "sampleTextPreview": sample_preview,
            "recommendation": recommendation,
        }
    finally:
        doc.close()
