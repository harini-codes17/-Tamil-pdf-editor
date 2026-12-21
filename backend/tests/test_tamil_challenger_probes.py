# -*- coding: utf-8 -*-
"""
Gate 2 Challenger empirical probe & regression tests.

Covers boundary inputs for `resolve_tamil_sequence`, legacy 8-bit encoding
false-merge guards, visual OCR edge cases across fonts/sizes/sparse pages,
borderless multi-column layout preservation, encrypted/corrupt/multi-page PDFs,
and API validation contracts.
"""
from __future__ import annotations

import io
import unicodedata
from pathlib import Path

import docx
import pymupdf
import pytest

from app.services.tamil_legacy_encoding import decode_legacy_tamil
from tamil_pdf_to_word.layout_analyzer import (
    analyze_tamil_pdf,
    export_analysis_to_docx,
    export_analysis_to_txt,
)
from tamil_pdf_to_word.tamil_dataset import resolve_tamil_sequence, segment_tamil_graphemes
from tamil_pdf_to_word.visual_ocr import analyze_page_visual

NIRMALA_FONT = Path(r"C:\Windows\Fonts\Nirmala.ttc")
BUNDLED_NOTO_SANS_TAMIL = (
    Path(__file__).resolve().parents[2]
    / "packages"
    / "pdf-engine-adapters"
    / "assets"
    / "fonts"
    / "NotoSansTamil-Regular.ttf"
)


def _load_font(label: str) -> pymupdf.Font:
    if label == "nirmala" and NIRMALA_FONT.exists():
        from fontTools.ttLib import TTCollection

        ttc = TTCollection(str(NIRMALA_FONT))
        buf = io.BytesIO()
        ttc.fonts[0].save(buf)
        return pymupdf.Font(fontbuffer=buf.getvalue())
    if label == "noto_sans_tamil" and BUNDLED_NOTO_SANS_TAMIL.exists():
        return pymupdf.Font(fontfile=str(BUNDLED_NOTO_SANS_TAMIL))
    return pymupdf.Font("Noto Serif Tamil")


def _render_html_to_image_pdf(
    html_body: str,
    *,
    font_label: str = "noto_sans_tamil",
    font_size_pt: float = 14.0,
    dpi: int = 200,
) -> bytes:
    archive = None
    font_css = ""
    if font_label == "noto_sans_tamil" and BUNDLED_NOTO_SANS_TAMIL.exists():
        archive = pymupdf.Archive()
        archive.add(BUNDLED_NOTO_SANS_TAMIL.read_bytes(), "f.ttf")
        font_css = "@font-face { font-family: 'ProbeFont'; src: url('f.ttf'); }"
        fam = "'ProbeFont', sans-serif"
    elif font_label == "nirmala" and NIRMALA_FONT.exists():
        from fontTools.ttLib import TTCollection

        ttc = TTCollection(str(NIRMALA_FONT))
        buf = io.BytesIO()
        ttc.fonts[0].save(buf)
        archive = pymupdf.Archive()
        archive.add(buf.getvalue(), "f.ttf")
        font_css = "@font-face { font-family: 'ProbeFont'; src: url('f.ttf'); }"
        fam = "'ProbeFont', sans-serif"
    else:
        fam = "'Noto Serif Tamil', serif"

    html = (
        f"<html><head><style>{font_css}"
        f"body{{font-family:{fam};font-size:{font_size_pt}pt;margin:48pt;color:#000;line-height:1.6;}}"
        f"</style></head><body>{html_body}</body></html>"
    )
    story = pymupdf.Story(html=html, archive=archive) if archive else pymupdf.Story(html=html)
    buf = io.BytesIO()
    writer = pymupdf.DocumentWriter(buf)
    rect = pymupdf.Rect(0, 0, 595, 842)
    dev = writer.begin_page(rect)
    story.place(rect)
    story.draw(dev, pymupdf.Identity)
    writer.end_page()
    writer.close()

    with pymupdf.open(stream=buf.getvalue(), filetype="pdf") as vec_doc:
        pix = vec_doc[0].get_pixmap(dpi=dpi, alpha=False)
        png_bytes = pix.tobytes("png")

    out_doc = pymupdf.open()
    try:
        pg = out_doc.new_page(width=595, height=842)
        pg.insert_image(pg.rect, stream=png_bytes)
        return out_doc.tobytes()
    finally:
        out_doc.close()


@pytest.mark.parametrize(
    ("tokens", "expected"),
    [
        (["வ", "ந", "்", "த", "ு"], "வந்து"),
        (["ெ", "க", "ா", "ட", "ை"], "கொடை"),
        (["ெ", "க", "ௗ", "த", "ம", "ன", "்"], "கௌதமன்"),
        (["ெ", "க", "ள", "த", "ம", "ன", "்"], "கௌதமன்"),
        (["ெ", "த", "ள", "ி"], "தெளி"),
        (["ெ", "வ", "ள", "்", "ள", "ி"], "வெள்ளி"),
        (["ஸ", "்", "ர", "ீ", "ம", "ா", "ன", "்"], "ஸ்ரீமான்"),
        (["ே", "க", "்", "ஷ", "ம", "ம", "்"], "க்ஷேமம்"),
        (["ே", "க்ஷ", "ம", "ம்"], "க்ஷேமம்"),
        (["ஃ", "ப", "ி", "ர", "ி", "ட", "்", "ஜ", "்"], "ஃபிரிட்ஜ்"),
        (["Hello ", "வ", "ந", "்", "த", "ு", " 123"], "Hello வந்து 123"),
        (["\u0bc6"], "\u0bc6"),
        (["\u0bcd"], "\u0bcd"),
        ([None, "அ", None], "அ"),
        (unicodedata.normalize("NFD", "கொடை கௌதமன் வந்து"), "கொடை கௌதமன் வந்து"),
    ],
)
def test_resolve_tamil_sequence_boundary_cases(tokens, expected: str):
    assert resolve_tamil_sequence(tokens) == expected


def test_segment_tamil_graphemes_complex_words():
    assert segment_tamil_graphemes("ஸ்ரீமான்") == ["ஸ்ரீ", "மா", "ன்"]
    assert segment_tamil_graphemes("க்ஷேமம்") == ["க்ஷே", "ம", "ம்"]
    assert segment_tamil_graphemes("ஃபிரிட்ஜ்") == ["ஃ", "பி", "ரி", "ட்", "ஜ்"]
    assert segment_tamil_graphemes("கௌதமன்") == ["கௌ", "த", "ம", "ன்"]


@pytest.mark.parametrize(
    ("encoding", "raw_text", "expected"),
    [
        # Bamini: ெ+த+ளி -> தெளி (must NOT merge ள into ௌ when ள is followed by ி)
        ("bamini", "njsp", "தெளி"),
        # Bamini: ெ+வ+ள்+ளி -> வெள்ளி
        ("bamini", "nts;sp", "வெள்ளி"),
        # Bamini: ஒ+ளி -> ஒளி
        ("bamini", "xsp", "ஒளி"),
        # TSCII: தெளி, வெள்ளி, ஒளி
        ("tscii", "\xa6\xbe\xc7\xa2", "தெளி"),
        ("tscii", "\xa6\xc5\xfb\xc7\xa2", "வெள்ளி"),
        ("tscii", "\xb4\xc7\xa2", "ஒளி"),
        # TAB: தெளி, வெள்ளி
        ("tab", "\xa8\xee\xf7\xa4", "தெளி"),
        ("tab", "\xa8\xf5\xf7\xa2\xf7\xa4", "வெள்ளி"),
    ],
)
def test_legacy_decoding_preserves_la_with_vowel_signs_and_pulli(
    encoding: str, raw_text: str, expected: str
):
    """Regression: legacy decoders must guard ள + vowel_sign/pulli against false ௌ/ஔ merges."""
    decoded = decode_legacy_tamil(raw_text, encoding)
    assert decoded == expected


def test_visual_ocr_single_line_and_aytham_notosanstamil_14pt():
    """
    Regression:
    1) A genuine 1-line 14pt A4 scanned page ('ஞ ஃ ௧௨௩') has ink_ratio ~0.00046
       and must NOT be discarded as blank.
    2) At 14pt in NotoSansTamil, the top dot of 'ஃ' (14px tall) must stay grouped
       with the bottom two dots on the same line rather than splitting into '௦' + '௦௦'.
    """
    single_line_pdf = _render_html_to_image_pdf(
        "<p>ஞ ஃ ௧௨௩</p>",
        font_label="noto_sans_tamil",
        font_size_pt=14.0,
    )
    with pymupdf.open(stream=single_line_pdf, filetype="pdf") as d:
        res_single = analyze_page_visual(d[0], page_num=1, dpi=200)
    assert res_single["is_blank"] is False
    assert "ஃ" in res_single["plain_text"]

    multi_line_pdf = _render_html_to_image_pdf(
        "<p>ஈ க ங ச ஞ வந்து தமிழ்</p><p>கொடை கௌதமன் தெளி வெள்ளி</p><p>ஞ ஃ ௧௨௩</p>",
        font_label="noto_sans_tamil",
        font_size_pt=14.0,
    )
    with pymupdf.open(stream=multi_line_pdf, filetype="pdf") as d:
        res_multi = analyze_page_visual(d[0], page_num=1, dpi=200)
    assert "ஃ" in res_multi["plain_text"]
    assert len(res_multi["lines"]) == 3


@pytest.mark.parametrize("font_size_pt", [10.0, 14.0, 24.0])
def test_visual_ocr_notoseriftamil_no_intraword_splitting(font_size_pt: float):
    """
    Regression: mixed-height lines in Noto Serif Tamil must not split single Tamil words
    ('வந்து', 'தமிழ்') across inter-letter sidebearing gaps.
    """
    pdf_bytes = _render_html_to_image_pdf(
        "<p>ஈ க ங ச ஞ வந்து தமிழ் ஃ ஸ்ரீ க்ஷ ௧௨௩</p>",
        font_label="noto_serif_tamil",
        font_size_pt=font_size_pt,
    )
    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as d:
        res = analyze_page_visual(d[0], page_num=1, dpi=200)
    txt = unicodedata.normalize("NFC", res["plain_text"])
    assert "வந்து" in txt, f"Expected intact 'வந்து' at {font_size_pt}pt, got {txt!r}"
    assert "தமிழ்" in txt, f"Expected intact 'தமிழ்' at {font_size_pt}pt, got {txt!r}"


def test_borderless_multicolumn_text_preserves_column_gap_in_txt():
    """
    Regression: borderless 2-column embedded Unicode text on the same visual baseline
    (x=54 and x=320) must preserve column separation (>= 2 spaces) in .txt export
    rather than collapsing to a single space.
    """
    font = _load_font("nirmala")
    doc = pymupdf.open()
    try:
        pg = doc.new_page(width=595, height=842)
        tw = pymupdf.TextWriter(pg.rect)
        tw.append((54, 120), "இடது பத்தி 1: வந்து", font=font, fontsize=12)
        tw.append((320, 120), "வலது பத்தி 1: கொடை", font=font, fontsize=12)
        tw.append((54, 145), "இடது பத்தி 2: தமிழ்", font=font, fontsize=12)
        tw.append((320, 145), "வலது பத்தி 2: தெளி", font=font, fontsize=12)
        tw.write_text(pg, color=(0, 0, 0))
        doc.subset_fonts()
        pdf_bytes = doc.tobytes()
    finally:
        doc.close()

    analysis = analyze_tamil_pdf(pdf_bytes, analysis_mode="text")
    txt = export_analysis_to_txt(analysis)
    row1 = next((ln for ln in txt.splitlines() if "வந்து" in ln and "கொடை" in ln), None)
    assert row1 is not None, f"Expected shared-baseline columns on one line, got:\n{txt}"
    assert "   " in row1, f"Expected preserved column gap (>=3 spaces) between columns, got: {row1!r}"


def test_encrypted_multipage_corrupt_and_api_validation(client):
    font = _load_font("nirmala")
    enc_doc = pymupdf.open()
    try:
        for txt_line in ("பக்கம் ஒன்று: ஈ", "பக்கம் இரண்டு: வந்து"):
            pg = enc_doc.new_page(width=595, height=842)
            tw = pymupdf.TextWriter(pg.rect)
            tw.append((60, 100), txt_line, font=font, fontsize=14)
            tw.write_text(pg, color=(0, 0, 0))
        enc_doc.subset_fonts()
        enc_bytes = enc_doc.tobytes(
            encryption=pymupdf.PDF_ENCRYPT_AES_256,
            user_pw="secret123",
            owner_pw="owner123",
        )
    finally:
        enc_doc.close()

    assert client.post(
        "/api/v1/tamil/analyze",
        files={"file": ("enc.pdf", enc_bytes, "application/pdf")},
    ).status_code == 401

    assert client.post(
        "/api/v1/tamil/analyze",
        files={"file": ("enc.pdf", enc_bytes, "application/pdf")},
        data={"password": "wrong"},
    ).status_code == 401

    r_ok = client.post(
        "/api/v1/tamil/analyze",
        files={"file": ("enc.pdf", enc_bytes, "application/pdf")},
        data={"password": "secret123", "page_range": "2"},
    )
    assert r_ok.status_code == 200, r_ok.text
    body = r_ok.json()
    assert len(body["pages"]) == 1
    assert body["pages"][0]["pageNum"] == 2
    assert "வந்து" in body["convertedText"]

    r_docx = client.post(
        "/api/v1/tamil/export/docx",
        files={"file": ("enc.pdf", enc_bytes, "application/pdf")},
        data={"password": "secret123"},
    )
    assert r_docx.status_code == 200
    wdoc = docx.Document(io.BytesIO(r_docx.content))
    assert "w:type=\"page\"" in wdoc.element.body.xml

    # Corrupt, empty, bad signature, invalid page range
    assert client.post(
        "/api/v1/tamil/analyze",
        files={"file": ("corrupt.pdf", b"%PDF-1.4\ngarbage", "application/pdf")},
    ).status_code == 422
    assert client.post(
        "/api/v1/tamil/analyze",
        files={"file": ("empty.pdf", b"", "application/pdf")},
    ).status_code == 400
    assert client.post(
        "/api/v1/tamil/analyze",
        files={"file": ("fake.pdf", b"NOT_PDF", "application/pdf")},
    ).status_code == 415
    assert client.post(
        "/api/v1/tamil/analyze",
        files={"file": ("enc.pdf", enc_bytes, "application/pdf")},
        data={"password": "secret123", "page_range": "99"},
    ).status_code == 400
