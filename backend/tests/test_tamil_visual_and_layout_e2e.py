from __future__ import annotations

import io
import json
import unicodedata
from pathlib import Path

import docx
import pymupdf
import pytest

from tests.conftest import make_image_pdf

NIRMALA_FONT = Path(r"C:\Windows\Fonts\Nirmala.ttc")
BUNDLED_NOTO_SANS_TAMIL = (
    Path(__file__).resolve().parents[2]
    / "packages"
    / "pdf-engine-adapters"
    / "assets"
    / "fonts"
    / "NotoSansTamil-Regular.ttf"
)


def _get_tamil_font(prefer_nirmala: bool = True) -> pymupdf.Font:
    if prefer_nirmala and NIRMALA_FONT.exists():
        from fontTools.ttLib import TTCollection

        ttc = TTCollection(str(NIRMALA_FONT))
        buf = io.BytesIO()
        ttc.fonts[0].save(buf)
        return pymupdf.Font(fontbuffer=buf.getvalue())
    if BUNDLED_NOTO_SANS_TAMIL.exists():
        return pymupdf.Font(fontfile=str(BUNDLED_NOTO_SANS_TAMIL))
    return pymupdf.Font("Noto Serif Tamil")


def _make_unicode_template_pdf() -> bytes:
    """
    Create an embedded-Unicode Tamil PDF with a multi-region template:
    - Centered title
    - Indented paragraph
    - Two-column bordered table block
    """
    font = _get_tamil_font(prefer_nirmala=True)
    doc = pymupdf.open()
    try:
        page = doc.new_page(width=595, height=842)

        # Centered title (around x=190..405 on 595pt width)
        tw_title = pymupdf.TextWriter(page.rect)
        tw_title.append((215, 72), "ஈ தமிழ் ஆவணம்", font=font, fontsize=18)
        tw_title.write_text(page, color=(0.05, 0.1, 0.25))

        # Indented body paragraph (x0 = 108 vs left margin ~48)
        tw_body = pymupdf.TextWriter(page.rect)
        tw_body.append((108, 138), "வந்து தமிழ் க ங ச ஞ", font=font, fontsize=13)
        tw_body.write_text(page, color=(0.1, 0.1, 0.1))

        # Vertical gap, then 2-column bordered table
        table_top = 210
        row_h = 34
        col_x = [60, 295, 530]
        rows = [
            ("சொல்", "வடிவம்"),
            ("ஸ்ரீ க்ஷ", "ஃ ௧௨௩"),
            ("வந்து", "தமிழ்"),
        ]
        for r_idx in range(len(rows)):
            y0 = table_top + r_idx * row_h
            y1 = y0 + row_h
            for c_idx in range(len(col_x) - 1):
                page.draw_rect(
                    pymupdf.Rect(col_x[c_idx], y0, col_x[c_idx + 1], y1),
                    color=(0.2, 0.2, 0.2),
                    width=1.0,
                )

        from app.services.tamil_pdf_fonts import overlay_shaped_tamil_text

        for r_idx, (c1, c2) in enumerate(rows):
            y0 = table_top + r_idx * row_h + 6
            overlay_shaped_tamil_text(
                page,
                pymupdf.Rect(col_x[0] + 10, y0, col_x[1] - 10, y0 + 24),
                c1,
                font_family="Nirmala UI",
                font_size=11.0,
            )
            overlay_shaped_tamil_text(
                page,
                pymupdf.Rect(col_x[1] + 10, y0, col_x[2] - 10, y0 + 24),
                c2,
                font_family="Nirmala UI",
                font_size=11.0,
            )

        doc.subset_fonts()
        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()


def _make_legacy_type1_pdf(base_font: str, raw_bytes: bytes, *, winansi: bool = False) -> bytes:
    """Create a raw Type1 PDF without /ToUnicode CMap for legacy 8-bit Tamil fonts."""
    stream = b"BT /F1 13 Tf 54 720 Td (" + raw_bytes + b") Tj ET"
    enc_clause = " /Encoding /WinAnsiEncoding" if winansi else ""
    objs = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
        f"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /{base_font}{enc_clause} >>\nendobj\n".encode("ascii"),
        f"5 0 obj\n<< /Length {len(stream)} >>\nstream\n".encode("ascii") + stream + b"\nendstream\nendobj\n",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objs:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii"))
    return bytes(out)


def _render_tamil_lines_to_scanned_pdf(
    lines: list[tuple[float, float, str, float]],
    *,
    font: pymupdf.Font,
    hybrid_header: str | None = None,
    width: float = 595.0,
    height: float = 842.0,
    dpi: int = 200,
) -> bytes:
    """
    Render HarfBuzz-shaped Tamil text onto an intermediate page, rasterize to PNG,
    and embed into a brand-new image-only (or hybrid header + image) PDF.
    """
    src_doc = pymupdf.open()
    try:
        src_page = src_doc.new_page(width=width, height=height)
        tw = pymupdf.TextWriter(src_page.rect)
        for x, y, txt, fsize in lines:
            tw.append((x, y), txt, font=font, fontsize=fsize)
        tw.write_text(src_page, color=(0.0, 0.0, 0.0))
        pix = src_page.get_pixmap(dpi=dpi, alpha=False)
        png_bytes = pix.tobytes("png")
    finally:
        src_doc.close()

    scan_doc = pymupdf.open()
    try:
        scan_page = scan_doc.new_page(width=width, height=height)
        scan_page.insert_image(pymupdf.Rect(0, 0, width, height), stream=png_bytes)
        if hybrid_header:
            scan_page.insert_text(
                pymupdf.Point(48, 30),
                hybrid_header,
                fontsize=10,
                fontname="helv",
                color=(0.2, 0.2, 0.2),
            )
        return scan_doc.tobytes(garbage=3, deflate=True)
    finally:
        scan_doc.close()


def _extract_docx_all_text(docx_bytes: bytes) -> str:
    wdoc = docx.Document(io.BytesIO(docx_bytes))
    parts: list[str] = [p.text for p in wdoc.paragraphs if p.text]
    for tbl in wdoc.tables:
        for row in tbl.rows:
            for cell in row.cells:
                if cell.text.strip():
                    parts.append(cell.text)
    return unicodedata.normalize("NFC", "\n".join(parts))


def _assert_valid_marking_bboxes(page_payload: dict) -> None:
    w = float(page_payload["widthPt"])
    h = float(page_payload["heightPt"])
    for layer in ("regions", "lines", "words", "characters"):
        for box in page_payload.get(layer, []):
            x0, y0, x1, y1 = box["bbox"]
            assert 0 <= x0 < x1 <= w, f"Invalid x bbox {box['bbox']} on {layer} (width={w})"
            assert 0 <= y0 < y1 <= h, f"Invalid y bbox {box['bbox']} on {layer} (height={h})"


def test_embedded_unicode_tamil_analyze_markings_and_layout_exports(client):
    pdf_bytes = _make_unicode_template_pdf()

    # 1. Analyze with full markings + page images
    r_analyze = client.post(
        "/api/v1/tamil/analyze",
        files={"file": ("unicode_template.pdf", pdf_bytes, "application/pdf")},
        data={"analysis_mode": "auto", "include_characters": "true", "include_page_images": "true", "dpi": "150"},
    )
    assert r_analyze.status_code == 200, r_analyze.text
    body = r_analyze.json()
    assert body["pageCount"] == 1
    assert len(body["pages"]) == 1
    page = body["pages"][0]
    assert page["regions"]
    assert page["lines"]
    assert page["words"]
    assert page["characters"]
    assert page["pageImageBase64"]
    _assert_valid_marking_bboxes(page)

    norm_text = unicodedata.normalize("NFC", body["convertedText"])
    for expected in ("ஈ", "க", "ங", "ச", "ஞ", "வந்து", "தமிழ்", "ஸ்ரீ", "க்ஷ", "ஃ", "௧௨௩"):
        assert expected in norm_text

    # 2. Lean payload mode (include_characters=false, include_page_images=false)
    r_lean = client.post(
        "/api/v1/tamil/analyze",
        files={"file": ("unicode_template.pdf", pdf_bytes, "application/pdf")},
        data={"include_characters": "false", "include_page_images": "false"},
    )
    assert r_lean.status_code == 200, r_lean.text
    lean_page = r_lean.json()["pages"][0]
    assert lean_page["characters"] == []
    assert lean_page.get("pageImageBase64") is None

    # 3. Export .txt -> UTF-8 without BOM + preserved spatial layout
    r_txt = client.post(
        "/api/v1/tamil/export/txt",
        files={"file": ("unicode_template.pdf", pdf_bytes, "application/pdf")},
    )
    assert r_txt.status_code == 200, r_txt.text
    assert not r_txt.content.startswith(b"\xef\xbb\xbf")
    txt = unicodedata.normalize("NFC", r_txt.content.decode("utf-8"))
    for expected in ("ஈ", "வந்து", "தமிழ்", "ஸ்ரீ", "க்ஷ", "ஃ", "௧௨௩"):
        assert expected in txt

    lines = txt.splitlines()
    title_line = next((ln for ln in lines if "ஈ தமிழ் ஆவணம்" in ln), None)
    indented_line = next((ln for ln in lines if "வந்து தமிழ்" in ln), None)
    col_line = next((ln for ln in lines if "ஸ்ரீ" in ln and "௧௨௩" in ln), None)
    assert title_line is not None and title_line.startswith(" ")
    assert indented_line is not None and indented_line.startswith("  ")
    assert col_line is not None and "  " in col_line.strip()

    # 4. Export .docx -> preserves page size, alignments/indents, and table structure
    r_docx = client.post(
        "/api/v1/tamil/export/docx",
        files={"file": ("unicode_template.pdf", pdf_bytes, "application/pdf")},
        data={"style_preset": "preserve_template"},
    )
    assert r_docx.status_code == 200, r_docx.text
    wdoc = docx.Document(io.BytesIO(r_docx.content))
    section = wdoc.sections[0]
    assert abs(section.page_width.pt - 595.0) < 5.0
    assert abs(section.page_height.pt - 842.0) < 5.0
    assert len(wdoc.tables) >= 1, "Expected 2-column bordered table to be preserved as a Word table"
    docx_text = _extract_docx_all_text(r_docx.content)
    for expected in ("ஈ", "க", "ங", "ச", "ஞ", "வந்து", "தமிழ்", "ஸ்ரீ", "க்ஷ", "ஃ", "௧௨௩"):
        assert expected in docx_text


@pytest.mark.parametrize(
    ("font_name", "raw_bytes", "expected_tokens"),
    [
        # Bamini: "tzf;fk; te;J jkpo; <" -> "வணக்கம் வந்து தமிழ் ஈ"
        ("Bamini", b"tzf;fk; te;J jkpo; <", ("வணக்கம்", "வந்து", "தமிழ்", "ஈ")),
        # TSCII: "\xc5\xf3\xd0 \xbe\xc1\xa2\xfa \xae" -> "வந்து தமிழ் ஈ"
        ("TSCII", b"\xc5\xf3\xd0 \xbe\xc1\xa2\xfa \xae", ("வந்து", "தமிழ்", "ஈ")),
    ],
)
def test_legacy_bamini_and_tscii_analyze_txt_and_docx(
    client,
    font_name: str,
    raw_bytes: bytes,
    expected_tokens: tuple[str, ...],
):
    pdf_bytes = _make_legacy_type1_pdf(font_name, raw_bytes, winansi=(font_name == "TSCII"))

    r_an = client.post(
        "/api/v1/tamil/analyze",
        files={"file": (f"{font_name.lower()}.pdf", pdf_bytes, "application/pdf")},
        data={"analysis_mode": "auto", "decode_legacy_fonts": "true"},
    )
    assert r_an.status_code == 200, r_an.text
    an = r_an.json()
    norm_an = unicodedata.normalize("NFC", an["convertedText"])
    for tok in expected_tokens:
        assert tok in norm_an
    _assert_valid_marking_bboxes(an["pages"][0])

    r_txt = client.post(
        "/api/v1/tamil/export/txt",
        files={"file": (f"{font_name.lower()}.pdf", pdf_bytes, "application/pdf")},
        data={"decode_legacy_fonts": "true"},
    )
    assert r_txt.status_code == 200, r_txt.text
    assert not r_txt.content.startswith(b"\xef\xbb\xbf")
    txt = unicodedata.normalize("NFC", r_txt.content.decode("utf-8"))
    for tok in expected_tokens:
        assert tok in txt

    r_docx = client.post(
        "/api/v1/tamil/export/docx",
        files={"file": (f"{font_name.lower()}.pdf", pdf_bytes, "application/pdf")},
        data={"decode_legacy_fonts": "true", "style_preset": "preserve_template"},
    )
    assert r_docx.status_code == 200, r_docx.text
    docx_txt = _extract_docx_all_text(r_docx.content)
    for tok in expected_tokens:
        assert tok in docx_txt


def _build_visual_test_fonts() -> list[tuple[str, pymupdf.Font]]:
    fonts: list[tuple[str, pymupdf.Font]] = []
    if NIRMALA_FONT.exists():
        fonts.append(("nirmala", _get_tamil_font(prefer_nirmala=True)))
    if BUNDLED_NOTO_SANS_TAMIL.exists():
        fonts.append(("noto_sans_tamil", pymupdf.Font(fontfile=str(BUNDLED_NOTO_SANS_TAMIL))))
    if not fonts:
        fonts.append(("noto_serif_tamil", pymupdf.Font("Noto Serif Tamil")))
    return fonts


@pytest.mark.parametrize(("font_label", "font_obj"), _build_visual_test_fonts())
def test_visual_scanned_tamil_pdf_ocr_markings_and_exports(client, font_label: str, font_obj: pymupdf.Font):
    # Image-only PDF (zero embedded text layer) containing standard letters, Uyir, Aytham, words, Grantha & numerals
    lines = [
        (72.0, 96.0, "ஈ க ங ச ஞ ஃ", 24.0),
        (110.0, 168.0, "வந்து தமிழ்", 24.0),
        (72.0, 240.0, "ஜ ஷ ௧ ௨", 24.0),
    ]
    scanned_pdf = _render_tamil_lines_to_scanned_pdf(lines, font=font_obj, dpi=200)

    # Confirm zero embedded text in input fixture
    with pymupdf.open(stream=scanned_pdf, filetype="pdf") as d:
        assert d[0].get_text().strip() == ""

    r_an = client.post(
        "/api/v1/tamil/analyze",
        files={"file": (f"scanned_{font_label}.pdf", scanned_pdf, "application/pdf")},
        data={"analysis_mode": "auto", "dpi": "200"},
    )
    assert r_an.status_code == 200, r_an.text
    an = r_an.json()
    assert an["pages"][0]["modeUsed"] == "visual_ocr"
    assert an["pages"][0]["regions"]
    assert an["pages"][0]["words"]
    assert an["pages"][0]["characters"]
    _assert_valid_marking_bboxes(an["pages"][0])

    norm_an = unicodedata.normalize("NFC", an["convertedText"])
    tamil_chars = [ch for ch in norm_an if "\u0B80" <= ch <= "\u0BFF"]
    assert len(tamil_chars) >= 8, f"Expected Tamil OCR characters for {font_label}, got: {norm_an!r}"
    for key_char in ("ஈ", "க", "வ", "த"):
        assert key_char in norm_an, f"Expected {key_char!r} in visual OCR output for {font_label}: {norm_an!r}"

    # Verify .txt export preserves indentation & lines
    r_txt = client.post(
        "/api/v1/tamil/export/txt",
        files={"file": (f"scanned_{font_label}.pdf", scanned_pdf, "application/pdf")},
        data={"analysis_mode": "visual"},
    )
    assert r_txt.status_code == 200, r_txt.text
    assert not r_txt.content.startswith(b"\xef\xbb\xbf")
    txt = unicodedata.normalize("NFC", r_txt.content.decode("utf-8"))
    assert len([ch for ch in txt if "\u0B80" <= ch <= "\u0BFF"]) >= 8

    # Verify .docx export opens cleanly with template page size and extracted Tamil text
    r_docx = client.post(
        "/api/v1/tamil/export/docx",
        files={"file": (f"scanned_{font_label}.pdf", scanned_pdf, "application/pdf")},
        data={"analysis_mode": "auto", "style_preset": "preserve_template"},
    )
    assert r_docx.status_code == 200, r_docx.text
    wdoc = docx.Document(io.BytesIO(r_docx.content))
    assert abs(wdoc.sections[0].page_width.pt - 595.0) < 5.0
    docx_txt = _extract_docx_all_text(r_docx.content)
    assert len([ch for ch in docx_txt if "\u0B80" <= ch <= "\u0BFF"]) >= 8


def test_hybrid_page_with_latin_header_and_scanned_tamil_image(client):
    font = _get_tamil_font(prefer_nirmala=True)
    hybrid_pdf = _render_tamil_lines_to_scanned_pdf(
        [(72.0, 120.0, "ஈ வந்து தமிழ்", 24.0)],
        font=font,
        hybrid_header="Page 1",
        dpi=200,
    )

    r_an = client.post(
        "/api/v1/tamil/analyze",
        files={"file": ("hybrid.pdf", hybrid_pdf, "application/pdf")},
        data={"analysis_mode": "auto", "dpi": "200"},
    )
    assert r_an.status_code == 200, r_an.text
    an = r_an.json()
    norm_an = unicodedata.normalize("NFC", an["convertedText"])
    tamil_chars = [ch for ch in norm_an if "\u0B80" <= ch <= "\u0BFF"]
    assert len(tamil_chars) >= 4, f"Expected hybrid page to trigger visual OCR for Tamil image, got: {norm_an!r}"
    assert "ஈ" in norm_an


def test_analyze_and_export_validation_errors_and_blank_image_compatibility(client):
    blank_pdf = make_image_pdf()

    # Out-of-range DPI -> 400 INVALID_REQUEST_PARAMS
    for bad_dpi in ("50", "600"):
        r_bad_dpi = client.post(
            "/api/v1/tamil/analyze",
            files={"file": ("blank.pdf", blank_pdf, "application/pdf")},
            data={"dpi": bad_dpi},
        )
        assert r_bad_dpi.status_code == 400
        assert r_bad_dpi.json()["error"]["code"] == "INVALID_REQUEST_PARAMS"

    # Invalid analysis_mode -> 400 INVALID_REQUEST_PARAMS
    r_bad_mode = client.post(
        "/api/v1/tamil/analyze",
        files={"file": ("blank.pdf", blank_pdf, "application/pdf")},
        data={"analysis_mode": "magic"},
    )
    assert r_bad_mode.status_code == 400
    assert r_bad_mode.json()["error"]["code"] == "INVALID_REQUEST_PARAMS"

    # Invalid style_preset -> 400 INVALID_STYLE_PRESET
    r_bad_preset = client.post(
        "/api/v1/tamil/export/docx",
        files={"file": ("blank.pdf", blank_pdf, "application/pdf")},
        data={"style_preset": "unknown_preset"},
    )
    assert r_bad_preset.status_code == 400
    assert r_bad_preset.json()["error"]["code"] == "INVALID_STYLE_PRESET"

    # Blank image PDF -> /analyze succeeds cleanly with 0 glyphs / empty text
    r_blank = client.post(
        "/api/v1/tamil/analyze",
        files={"file": ("blank.pdf", blank_pdf, "application/pdf")},
    )
    assert r_blank.status_code == 200, r_blank.text
    blank_body = r_blank.json()
    assert blank_body["convertedText"].strip() == ""
    assert blank_body["pages"][0]["characters"] == []

    # Backward compatibility: legacy /tamil-pdf-to-word/convert still produces diagnostic fallback on blank image PDF
    r_compat = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("blank.pdf", blank_pdf, "application/pdf")},
    )
    assert r_compat.status_code == 200, r_compat.text
    compat_doc = docx.Document(io.BytesIO(r_compat.content))
    assert len(compat_doc.inline_shapes) >= 1
