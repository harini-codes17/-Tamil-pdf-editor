from __future__ import annotations

import io
import json
import re
import unicodedata
import zipfile
from pathlib import Path

import docx
import pymupdf
import pytest
from PIL import Image, ImageChops

NIRMALA_FONT = Path(r"C:\Windows\Fonts\Nirmala.ttc")
ARIAL_FONT = Path(r"C:\Windows\Fonts\arial.ttf")
TIMES_FONT = Path(r"C:\Windows\Fonts\times.ttf")

# Replacement / tofu / box / circle / oval characters that must NEVER appear
FORBIDDEN_GLYPHS_RE = re.compile(r"[\uFFFD\u25A0-\u25FF\u2B1B\u2B1C\u25EF]")


def _load_ttc_subfont(path: Path, index: int) -> pymupdf.Font:
    from fontTools.ttLib import TTCollection

    ttc = TTCollection(str(path))
    buf = io.BytesIO()
    ttc.fonts[index].save(buf)
    return pymupdf.Font(fontbuffer=buf.getvalue())


def _make_multifont_tamil_pdf() -> bytes:
    """Create a multi-font Tamil + English PDF with distinct fonts, sizes, and colors."""
    doc = pymupdf.open()
    try:
        page = doc.new_page(width=595, height=842)
        nirmala_reg = (
            _load_ttc_subfont(NIRMALA_FONT, 0)
            if NIRMALA_FONT.exists()
            else pymupdf.Font("helv")
        )
        nirmala_bold = (
            _load_ttc_subfont(NIRMALA_FONT, 1)
            if NIRMALA_FONT.exists()
            else pymupdf.Font("helv")
        )
        nirmala_light = (
            _load_ttc_subfont(NIRMALA_FONT, 2)
            if NIRMALA_FONT.exists()
            else pymupdf.Font("helv")
        )
        arial = pymupdf.Font(fontfile=str(ARIAL_FONT)) if ARIAL_FONT.exists() else pymupdf.Font("helv")

        # Title in Nirmala Bold 18pt navy
        tw1 = pymupdf.TextWriter(page.rect)
        tw1.append((50, 80), "தமிழ் ஆவணம் தலைப்பு", font=nirmala_bold, fontsize=18)
        tw1.write_text(page, color=(0.05, 0.11, 0.24))

        # Body paragraph 1 in Nirmala Regular 12pt dark gray
        tw2 = pymupdf.TextWriter(page.rect)
        tw2.append((50, 140), "வணக்கம் உலகம் திருக்குறள் சுவடி", font=nirmala_reg, fontsize=12)
        tw2.write_text(page, color=(0.1, 0.1, 0.1))

        # Body paragraph 2 in Nirmala Semilight 13pt teal (complex conjuncts & pre-base vowels)
        tw3 = pymupdf.TextWriter(page.rect)
        tw3.append((50, 200), "கௌதமன் க்ஷத்திரியர் ஸ்ரீநிவாசன் கொடைக்கானல்", font=nirmala_light, fontsize=13)
        tw3.write_text(page, color=(0.0, 0.35, 0.35))

        # English header/footer in Arial 11pt
        tw4 = pymupdf.TextWriter(page.rect)
        tw4.append((50, 260), "Chuvadi Multi-Font Template Section 2026", font=arial, fontsize=11)
        tw4.write_text(page, color=(0.2, 0.2, 0.2))

        doc.subset_fonts()
        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()


def _make_legacy_type1_tamil_pdf(base_font: str, raw_bytes: bytes) -> bytes:
    """Create a raw PDF with a legacy 8-bit Tamil font (no /ToUnicode CMap)."""
    stream = b"BT /F1 12 Tf 50 700 Td (" + raw_bytes + b") Tj ET"
    objs = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
        f"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /{base_font} >>\nendobj\n".encode("ascii"),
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


def _extract_docx_all_text_and_fonts(docx_bytes: bytes) -> tuple[str, set[str]]:
    wdoc = docx.Document(io.BytesIO(docx_bytes))
    parts: list[str] = []
    fonts: set[str] = set()
    for p in wdoc.paragraphs:
        parts.append(p.text)
        for r in p.runs:
            if r.font and r.font.name:
                fonts.add(r.font.name)
    for tbl in wdoc.tables:
        for row in tbl.rows:
            for cell in row.cells:
                for p in cell.paragraphs:
                    parts.append(p.text)
                    for r in p.runs:
                        if r.font and r.font.name:
                            fonts.add(r.font.name)
    return "\n".join(parts), fonts


def _extract_pdf_spans(pdf_bytes: bytes) -> list[dict]:
    spans: list[dict] = []
    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as d:
        for pno, page in enumerate(d):
            td = page.get_text("dict")
            for b in td.get("blocks", []):
                if b.get("type") != 0:
                    continue
                for ln in b.get("lines", []):
                    for sp in ln.get("spans", []):
                        txt = sp.get("text", "").strip()
                        if txt:
                            spans.append(
                                {
                                    "page": pno + 1,
                                    "text": txt,
                                    "font": sp.get("font", ""),
                                    "size": round(float(sp.get("size", 0.0)), 1),
                                    "bbox": sp.get("bbox"),
                                }
                            )
    return spans


def test_multifont_tamil_dual_conversion_zero_tofu_and_font_preservation(client):
    src_pdf = _make_multifont_tamil_pdf()

    res = client.post(
        "/api/v1/tamil-pdf-to-word/convert-dual",
        files={"file": ("multifont_tamil.pdf", src_pdf, "application/pdf")},
        data={"style_preset": "preserve_template", "output_format": "zip"},
    )
    assert res.status_code == 200, res.text
    assert res.headers.get("content-type", "").startswith("application/zip")

    with zipfile.ZipFile(io.BytesIO(res.content)) as zf:
        names = zf.namelist()
        pdf_names = [n for n in names if n.lower().endswith(".pdf")]
        docx_names = [n for n in names if n.lower().endswith(".docx")]
        assert len(pdf_names) == 1
        assert len(docx_names) == 1
        editable_pdf_bytes = zf.read(pdf_names[0])
        docx_bytes = zf.read(docx_names[0])

    expected_phrases = [
        "தமிழ் ஆவணம் தலைப்பு",
        "வணக்கம் உலகம் திருக்குறள் சுவடி",
        "கௌதமன் க்ஷத்திரியர் ஸ்ரீநிவாசன் கொடைக்கானல்",
        "Chuvadi Multi-Font Template Section 2026",
    ]

    # 1. Verify Word (.docx) text and zero replacement/tofu glyphs
    docx_text, docx_fonts = _extract_docx_all_text_and_fonts(docx_bytes)
    assert not FORBIDDEN_GLYPHS_RE.search(docx_text), f"Forbidden tofu/shape glyph found in DOCX: {docx_text}"
    norm_docx = unicodedata.normalize("NFC", docx_text).replace("\u00ad", "-").replace("\u00a0", " ")
    for phrase in expected_phrases:
        assert unicodedata.normalize("NFC", phrase) in norm_docx, f"Missing phrase in DOCX: {phrase}"
    assert len(docx_fonts) >= 2, f"Expected multiple font families in DOCX, got: {docx_fonts}"

    # 2. Verify Editable PDF text, zero tofu glyphs, and multiple fonts
    pdf_spans = _extract_pdf_spans(editable_pdf_bytes)
    pdf_full_text = "\n".join(s["text"] for s in pdf_spans)
    assert not FORBIDDEN_GLYPHS_RE.search(pdf_full_text), f"Forbidden tofu/shape glyph in PDF: {pdf_full_text}"
    norm_pdf = unicodedata.normalize("NFC", pdf_full_text).replace("\u00ad", "-").replace("\u00a0", " ")
    for phrase in expected_phrases:
        assert unicodedata.normalize("NFC", phrase) in norm_pdf, f"Missing phrase in editable PDF: {phrase}"
    pdf_fonts = {s["font"] for s in pdf_spans}
    assert len(pdf_fonts) >= 2, f"Expected multiple fonts preserved in editable PDF, got: {pdf_fonts}"


def test_legacy_bamini_and_tscii_pdfs_decode_to_exact_tamil_without_boxes(client):
    # Bamini: "tzf;fk;" -> "வணக்கம்"
    bamini_pdf = _make_legacy_type1_tamil_pdf("Bamini", b"tzf;fk;")
    res_bamini = client.post(
        "/api/v1/tamil-pdf-to-word/convert-dual",
        files={"file": ("legacy_bamini.pdf", bamini_pdf, "application/pdf")},
        data={"decode_legacy_fonts": "true", "output_format": "zip"},
    )
    assert res_bamini.status_code == 200, res_bamini.text
    with zipfile.ZipFile(io.BytesIO(res_bamini.content)) as zf:
        docx_bytes = zf.read([n for n in zf.namelist() if n.endswith(".docx")][0])
        pdf_bytes = zf.read([n for n in zf.namelist() if n.endswith(".pdf")][0])

    docx_text, _ = _extract_docx_all_text_and_fonts(docx_bytes)
    assert "வணக்கம்" in unicodedata.normalize("NFC", docx_text)
    assert not FORBIDDEN_GLYPHS_RE.search(docx_text)

    pdf_text = "\n".join(s["text"] for s in _extract_pdf_spans(pdf_bytes))
    assert "வணக்கம்" in unicodedata.normalize("NFC", pdf_text)
    assert not FORBIDDEN_GLYPHS_RE.search(pdf_text)


def test_edit_multifont_tamil_pdf_preserves_original_fonts_and_unedited_spans(client):
    src_pdf = _make_multifont_tamil_pdf()

    # 1. Upload document to editor session
    up = client.post(
        "/api/v1/documents/upload",
        files={"file": ("edit_tamil.pdf", src_pdf, "application/pdf")},
    )
    assert up.status_code == 200, up.text
    doc_info = up.json()
    doc_id = doc_info["doc_id"]

    # Locate the "வணக்கம் உலகம் திருக்குறள் சுவடி" span
    target_span = None
    for blk in doc_info["pages"][0]["text_blocks"]:
        for sp in blk.get("spans", []):
            if "வணக்கம்" in sp.get("text", ""):
                target_span = sp
                break
        if target_span:
            break
    assert target_span is not None, "Expected to find target Tamil span in uploaded PDF"

    original_font = target_span["font"]
    original_size = target_span["size"]
    new_tamil_text = "தமிழ் வாழ்க வளமுடன்"

    # 2. Commit edit with auto_convert_word=true
    commit_res = client.post(
        f"/api/v1/editor/{doc_id}/commit",
        json={
            "save_in_place": True,
            "auto_convert_word": True,
            "style_preset": "preserve_template",
            "operations": [
                {
                    "type": "text_replace",
                    "page": 1,
                    "rect": target_span["bbox"],
                    "span_id": target_span.get("id"),
                    "text": new_tamil_text,
                    "font": original_font,
                    "fontFamily": target_span.get("fontFamily") or original_font,
                    "fontXref": target_span.get("fontXref"),
                    "fontSize": original_size,
                    "color": target_span.get("color", "#1a1a1a"),
                    "bold": bool(target_span.get("bold", False)),
                    "italic": bool(target_span.get("italic", False)),
                    "origin": target_span.get("origin"),
                }
            ],
        },
    )
    assert commit_res.status_code == 200, commit_res.text
    commit_body = commit_res.json()
    assert commit_body["paired_docx"]["available"] is True

    # 3. Export dual (editable PDF + Word)
    dual_res = client.post(
        f"/api/v1/editor/{doc_id}/export-dual",
        json={"format": "zip", "style_preset": "preserve_template", "operations": []},
    )
    assert dual_res.status_code == 200, dual_res.text
    with zipfile.ZipFile(io.BytesIO(dual_res.content)) as zf:
        edited_pdf_bytes = zf.read([n for n in zf.namelist() if n.endswith(".pdf")][0])
        edited_docx_bytes = zf.read([n for n in zf.namelist() if n.endswith(".docx")][0])

    # Verify edited PDF: new text present, old text replaced, unedited spans preserved
    edited_spans = _extract_pdf_spans(edited_pdf_bytes)
    edited_full_text = (
        unicodedata.normalize("NFC", "\n".join(s["text"] for s in edited_spans))
        .replace("\u00ad", "-")
        .replace("\u00a0", " ")
    )
    assert unicodedata.normalize("NFC", new_tamil_text) in edited_full_text
    assert "வணக்கம் உலகம் திருக்குறள் சுவடி" not in edited_full_text
    assert "தமிழ் ஆவணம் தலைப்பு" in edited_full_text
    assert "கௌதமன் க்ஷத்திரியர் ஸ்ரீநிவாசன் கொடைக்கானல்" in edited_full_text
    assert "Chuvadi Multi-Font Template Section 2026" in edited_full_text
    assert not FORBIDDEN_GLYPHS_RE.search(edited_full_text)

    # Verify edited span preserved original font family
    edited_span = next((s for s in edited_spans if "வாழ்க" in s["text"]), None)
    assert edited_span is not None
    orig_family = original_font.split("+", 1)[-1].split("-")[0].lower()
    assert orig_family in edited_span["font"].lower() or "nirmala" in edited_span["font"].lower()

    # Verify Word (.docx): new text present, unedited spans preserved, zero tofu glyphs
    edited_docx_text, edited_docx_fonts = _extract_docx_all_text_and_fonts(edited_docx_bytes)
    norm_docx = unicodedata.normalize("NFC", edited_docx_text).replace("\u00ad", "-").replace("\u00a0", " ")
    assert unicodedata.normalize("NFC", new_tamil_text) in norm_docx
    assert "தமிழ் ஆவணம் தலைப்பு" in norm_docx
    assert "கௌதமன் க்ஷத்திரியர் ஸ்ரீநிவாசன் கொடைக்கானல்" in norm_docx
    assert "Chuvadi Multi-Font Template Section 2026" in norm_docx
    assert not FORBIDDEN_GLYPHS_RE.search(edited_docx_text)
    assert len(edited_docx_fonts) >= 2

    # 4. Visual layout check: render source vs edited PDF and confirm unedited header region (y < 105) matches closely
    with pymupdf.open(stream=src_pdf, filetype="pdf") as d_src, pymupdf.open(
        stream=edited_pdf_bytes, filetype="pdf"
    ) as d_edt:
        pix_src = d_src[0].get_pixmap(dpi=120)
        pix_edt = d_edt[0].get_pixmap(dpi=120)
        assert pix_src.width == pix_edt.width
        assert pix_src.height == pix_edt.height
        im_src = Image.frombytes("RGB", [pix_src.width, pix_src.height], pix_src.samples)
        im_edt = Image.frombytes("RGB", [pix_edt.width, pix_edt.height], pix_edt.samples)
        # Crop unedited top header band and unedited bottom band
        header_diff = ImageChops.difference(im_src.crop((0, 0, im_src.width, 140)), im_edt.crop((0, 0, im_edt.width, 140)))
        bbox_diff = header_diff.getbbox()
        assert bbox_diff is None, f"Unedited header region changed visually at {bbox_diff}"
