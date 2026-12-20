from __future__ import annotations

import io
import json
import zipfile

import docx
import openpyxl
import pymupdf
from PIL import Image

from tests.conftest import (
    make_image_pdf,
    make_pdf_with_annotation,
    make_png_bytes,
    make_text_pdf,
)


def test_tool_catalog_lists_23_tools(client):
    res = client.get("/api/v1/tools")
    assert res.status_code == 200
    body = res.json()
    assert body["count"] == 23
    ids = {t["id"] for t in body["tools"]}
    assert len(ids) == 23
    assert {"tamil_validate", "tamil_pdf_to_word", "merge", "split", "ocr", "compare"}.issubset(ids)

    # Category filter & search query
    tamil_only = client.get("/api/v1/tools?category=tamil").json()
    assert tamil_only["count"] == 2
    assert client.get("/api/v1/tools/merge").json()["tool"]["slug"] == "merge"


def test_organize_tools_merge_split_split_middle_organize_create_images(client):
    p1 = make_text_pdf(["Alpha Page 1", "Alpha Page 2"])
    p2 = make_text_pdf(["Beta Page 1"])

    # 1. merge
    r_merge = client.post(
        "/api/v1/tools/merge",
        files=[
            ("files", ("a.pdf", p1, "application/pdf")),
            ("files", ("b.pdf", p2, "application/pdf")),
        ],
    )
    assert r_merge.status_code == 200
    with pymupdf.open(stream=r_merge.content, filetype="pdf") as d:
        assert d.page_count == 3

    # 2. split (single range -> PDF, every_page -> ZIP)
    r_split_one = client.post(
        "/api/v1/tools/split",
        files={"file": ("doc.pdf", p1, "application/pdf")},
        data={"mode": "ranges", "ranges": "2"},
    )
    assert r_split_one.status_code == 200
    with pymupdf.open(stream=r_split_one.content, filetype="pdf") as d:
        assert d.page_count == 1
        assert "Alpha Page 2" in d[0].get_text("text")

    r_split_all = client.post(
        "/api/v1/tools/split",
        files={"file": ("doc.pdf", p1, "application/pdf")},
        data={"mode": "every_page"},
    )
    assert r_split_all.status_code == 200
    with zipfile.ZipFile(io.BytesIO(r_split_all.content)) as zf:
        assert len(zf.namelist()) == 2

    # 3. split-middle
    wide = make_text_pdf(["Left Half  |  Right Half"], width=1000.0, height=600.0)
    r_mid = client.post(
        "/api/v1/tools/split-middle",
        files={"file": ("spread.pdf", wide, "application/pdf")},
        data={"split_ratio": "0.5", "rtl": "false"},
    )
    assert r_mid.status_code == 200
    with pymupdf.open(stream=r_mid.content, filetype="pdf") as d:
        assert d.page_count == 2

    # 4. organize
    plan = [{"kind": "source", "page": 2, "rotation": 90}, {"kind": "blank"}, {"kind": "source", "page": 1, "rotation": 0}]
    r_org = client.post(
        "/api/v1/tools/organize",
        files={"file": ("doc.pdf", p1, "application/pdf")},
        data={"plan_json": json.dumps(plan)},
    )
    assert r_org.status_code == 200
    with pymupdf.open(stream=r_org.content, filetype="pdf") as d:
        assert d.page_count == 3
        assert "Alpha Page 2" in d[0].get_text("text")

    # 5. create-from-images
    img1 = make_png_bytes(160, 120, (10, 90, 160))
    img2 = make_png_bytes(160, 120, (40, 140, 60))
    r_imgs = client.post(
        "/api/v1/tools/create-from-images",
        files=[
            ("files", ("one.png", img1, "image/png")),
            ("files", ("two.png", img2, "image/png")),
        ],
        data={"page_size": "a4", "margin": "18"},
    )
    assert r_imgs.status_code == 200
    with pymupdf.open(stream=r_imgs.content, filetype="pdf") as d:
        assert d.page_count == 2


def test_convert_tools_docx_xlsx_images_extract_pdfa(client, sample_english_bytes: bytes):
    # 6. to-docx
    r_docx = client.post(
        "/api/v1/tools/to-docx",
        files={"file": ("sample_english.pdf", sample_english_bytes, "application/pdf")},
    )
    assert r_docx.status_code == 200
    wdoc = docx.Document(io.BytesIO(r_docx.content))
    assert "Chuvadi Studio" in "\n".join(p.text for p in wdoc.paragraphs)

    # 7. to-xlsx
    r_xlsx = client.post(
        "/api/v1/tools/to-xlsx",
        files={"file": ("sample_english.pdf", sample_english_bytes, "application/pdf")},
        data={"mode": "tables_only"},
    )
    assert r_xlsx.status_code == 200
    wb = openpyxl.load_workbook(io.BytesIO(r_xlsx.content))
    assert len(wb.sheetnames) >= 1

    # 8. to-images
    r_to_img = client.post(
        "/api/v1/tools/to-images",
        files={"file": ("sample_english.pdf", sample_english_bytes, "application/pdf")},
        data={"format": "png", "dpi": "96"},
    )
    assert r_to_img.status_code == 200
    with zipfile.ZipFile(io.BytesIO(r_to_img.content)) as zf:
        assert len(zf.namelist()) == 2
        with Image.open(io.BytesIO(zf.read(zf.namelist()[0]))) as im:
            assert im.format == "PNG"

    # 9. extract-images
    img_pdf = make_image_pdf()
    r_ext = client.post(
        "/api/v1/tools/extract-images",
        files={"file": ("with_img.pdf", img_pdf, "application/pdf")},
    )
    assert r_ext.status_code == 200
    assert int(r_ext.headers.get("X-Image-Count", "0")) >= 1
    with zipfile.ZipFile(io.BytesIO(r_ext.content)) as zf:
        assert len(zf.namelist()) >= 1

    # 10. to-pdfa
    r_pdfa = client.post(
        "/api/v1/tools/to-pdfa",
        files={"file": ("sample_english.pdf", sample_english_bytes, "application/pdf")},
    )
    assert r_pdfa.status_code == 200
    pdfa_report = json.loads(r_pdfa.headers["X-PDFA-Report"])
    assert pdfa_report.get("pdfa_conformance") or pdfa_report.get("icc_embedded") is not None
    with pymupdf.open(stream=r_pdfa.content, filetype="pdf") as d:
        assert d.page_count == 2


def test_optimize_security_markup_and_advanced_tools(client, sample_english_bytes: bytes):
    # 11. compress
    r_comp = client.post(
        "/api/v1/tools/compress",
        files={"file": ("sample_english.pdf", sample_english_bytes, "application/pdf")},
        data={"preset": "balanced"},
    )
    assert r_comp.status_code == 200
    assert int(r_comp.headers["X-Original-Size"]) > 0
    assert int(r_comp.headers["X-Compressed-Size"]) > 0

    # 12. flatten
    annot_pdf = make_pdf_with_annotation("Flatten me")
    r_flat = client.post(
        "/api/v1/tools/flatten",
        files={"file": ("annot.pdf", annot_pdf, "application/pdf")},
        data={"mode": "annotations"},
    )
    assert r_flat.status_code == 200
    flat_stats = json.loads(r_flat.headers["X-Flatten-Stats"])
    assert flat_stats["mode"] == "annotations"

    # 13. redact/scan & redact/apply
    pii_pdf = make_text_pdf(["Email alice@example.com and SSN 123-45-6789 secret token"])
    r_scan = client.post(
        "/api/v1/tools/redact/scan",
        files={"file": ("pii.pdf", pii_pdf, "application/pdf")},
        data={"categories_json": json.dumps(["email", "ssn"]), "keywords_json": json.dumps(["secret"])},
    )
    assert r_scan.status_code == 200
    matches = r_scan.json()["matches"]
    assert len(matches) >= 2

    r_red = client.post(
        "/api/v1/tools/redact/apply",
        files={"file": ("pii.pdf", pii_pdf, "application/pdf")},
        data={"items_json": json.dumps(matches), "overlay_text": "REDACTED"},
    )
    assert r_red.status_code == 200
    assert json.loads(r_red.headers["X-Redact-Stats"])["redactions_applied"] >= 2
    with pymupdf.open(stream=r_red.content, filetype="pdf") as d:
        txt = d[0].get_text("text")
        assert "alice@example.com" not in txt
        assert "123-45-6789" not in txt

    # 14. protect & 15. unlock
    plain = make_text_pdf(["Protected document content"])
    r_prot = client.post(
        "/api/v1/tools/protect",
        files={"file": ("plain.pdf", plain, "application/pdf")},
        data={"user_password": "secret123", "owner_password": "owner123"},
    )
    assert r_prot.status_code == 200
    with pymupdf.open(stream=r_prot.content, filetype="pdf") as d:
        assert d.needs_pass
        assert d.authenticate("secret123") > 0

    r_unlock = client.post(
        "/api/v1/tools/unlock",
        files={"file": ("locked.pdf", r_prot.content, "application/pdf")},
        data={"password": "secret123"},
    )
    assert r_unlock.status_code == 200
    with pymupdf.open(stream=r_unlock.content, filetype="pdf") as d:
        assert not d.needs_pass
        assert "Protected document content" in d[0].get_text("text")

    # 16. watermark
    r_wm = client.post(
        "/api/v1/tools/watermark",
        files={"file": ("plain.pdf", plain, "application/pdf")},
        data={"text": "CHUVADI DRAFT", "tile": "false"},
    )
    assert r_wm.status_code == 200
    with pymupdf.open(stream=r_wm.content, filetype="pdf") as d:
        assert "CHUVADI DRAFT" in d[0].get_text("text")

    # 17. header-footer
    r_hf = client.post(
        "/api/v1/tools/header-footer",
        files={"file": ("plain.pdf", plain, "application/pdf")},
        data={"header_center": "Chuvadi Header", "footer_center": "Page {page} of {total}", "bates_enabled": "true"},
    )
    assert r_hf.status_code == 200
    with pymupdf.open(stream=r_hf.content, filetype="pdf") as d:
        txt = d[0].get_text("text")
        assert "Chuvadi Header" in txt
        assert "DOC-000001" in txt

    # 18. metadata
    r_meta = client.post(
        "/api/v1/tools/metadata",
        files={"file": ("plain.pdf", plain, "application/pdf")},
        data={"title": "Updated Chuvadi Title", "author": "QA Team"},
    )
    assert r_meta.status_code == 200
    with pymupdf.open(stream=r_meta.content, filetype="pdf") as d:
        assert d.metadata["title"] == "Updated Chuvadi Title"
        assert d.metadata["author"] == "QA Team"

    # 19. find-replace/scan & find-replace/apply
    fr_pdf = make_text_pdf(["LegacyBrand is being upgraded to Chuvadi Studio."])
    r_fr_scan = client.post(
        "/api/v1/tools/find-replace/scan",
        files={"file": ("fr.pdf", fr_pdf, "application/pdf")},
        data={"query": "LegacyBrand"},
    )
    assert r_fr_scan.status_code == 200
    fr_matches = r_fr_scan.json()["matches"]
    assert len(fr_matches) >= 1

    replacements = [
        {"page": m["page"], "rect": m["rect"], "replace_with": "ChuvadiApp"}
        for m in fr_matches
    ]
    r_fr_apply = client.post(
        "/api/v1/tools/find-replace/apply",
        files={"file": ("fr.pdf", fr_pdf, "application/pdf")},
        data={"replacements_json": json.dumps(replacements)},
    )
    assert r_fr_apply.status_code == 200
    assert int(r_fr_apply.headers["X-Replaced-Count"]) >= 1
    with pymupdf.open(stream=r_fr_apply.content, filetype="pdf") as d:
        txt = d[0].get_text("text")
        assert "ChuvadiApp" in txt
        assert "LegacyBrand" not in txt

    # 20. compare
    doc_a = make_text_pdf(["Common line", "Old line version"])
    doc_b = make_text_pdf(["Common line", "New line version"])
    r_cmp = client.post(
        "/api/v1/tools/compare",
        files=[
            ("old_file", ("old.pdf", doc_a, "application/pdf")),
            ("new_file", ("new.pdf", doc_b, "application/pdf")),
        ],
    )
    assert r_cmp.status_code == 200
    cmp_body = r_cmp.json()
    assert cmp_body["old_filename"] == "old.pdf"
    assert cmp_body["new_filename"] == "new.pdf"
    assert "pages" in cmp_body

    # 21. ocr/embed: auto_tesseract -> 503 OCR_CLIENT_BOXES_REQUIRED; word_boxes -> 200 searchable
    scanned = make_image_pdf()
    r_ocr_503 = client.post(
        "/api/v1/tools/ocr/embed",
        files={"file": ("scan.pdf", scanned, "application/pdf")},
        data={"mode": "auto_tesseract"},
    )
    assert r_ocr_503.status_code == 503
    assert r_ocr_503.json()["error"]["code"] == "OCR_CLIENT_BOXES_REQUIRED"

    boxes = {
        "1": {
            "width": 400,
            "height": 300,
            "words": [{"text": "EmbeddedToken", "left": 40, "top": 50, "height": 18}],
        }
    }
    r_ocr_ok = client.post(
        "/api/v1/tools/ocr/embed",
        files={"file": ("scan.pdf", scanned, "application/pdf")},
        data={"mode": "word_boxes", "word_boxes_json": json.dumps(boxes)},
    )
    assert r_ocr_ok.status_code == 200
    ocr_stats = json.loads(r_ocr_ok.headers["X-OCR-Stats"])
    assert ocr_stats["embedded_pages"] == 1
    assert ocr_stats["total_words"] == 1
    with pymupdf.open(stream=r_ocr_ok.content, filetype="pdf") as d:
        assert "EmbeddedToken" in d[0].get_text("text")


def test_flows_batch_pipeline_with_graceful_ocr_skip(client):
    pdf_a = make_text_pdf(["Flow document one"])
    pdf_b = make_text_pdf(["Flow document two"])
    steps = [
        {"type": "watermark", "enabled": True, "config": {"text": "FLOW-OK"}},
        {"type": "ocr", "enabled": True, "config": {}},
        {"type": "metadata", "enabled": True, "config": {"title": "Flow Processed"}},
        {"type": "compress", "enabled": True, "config": {"preset": "balanced"}},
    ]

    # Single file flow -> PDF + X-Flow-Report
    r_single = client.post(
        "/api/v1/tools/flows/run",
        files=[("files", ("one.pdf", pdf_a, "application/pdf"))],
        data={"steps_json": json.dumps(steps)},
    )
    assert r_single.status_code == 200
    assert r_single.headers["content-type"].startswith("application/pdf")
    report = json.loads(r_single.headers["X-Flow-Report"])
    step_map = {s["step"]: s for s in report[0]["steps"]}
    assert step_map["watermark"]["status"] == "ok"
    assert step_map["ocr"]["status"] == "skipped"
    assert step_map["ocr"]["reason"] == "OCR_CLIENT_BOXES_REQUIRED"
    assert step_map["metadata"]["status"] == "ok"
    assert step_map["compress"]["status"] == "ok"

    # Multi-file flow -> ZIP
    r_multi = client.post(
        "/api/v1/tools/flows/run",
        files=[
            ("files", ("one.pdf", pdf_a, "application/pdf")),
            ("files", ("two.pdf", pdf_b, "application/pdf")),
        ],
        data={"steps_json": json.dumps(steps)},
    )
    assert r_multi.status_code == 200
    assert r_multi.headers["content-type"].startswith("application/zip")
    with zipfile.ZipFile(io.BytesIO(r_multi.content)) as zf:
        assert len(zf.namelist()) == 2


def test_multi_tab_editor_session_and_commit(client):
    pdf_bytes = make_text_pdf(["Editor initial page one", "Editor initial page two"])

    up = client.post(
        "/api/v1/documents/upload",
        files={"file": ("editor_test.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    up_body = up.json()
    doc_id = up_body["doc_id"]
    assert up_body["page_count"] == 2

    info = client.get(f"/api/v1/documents/{doc_id}/info")
    assert info.status_code == 200
    assert info.json()["doc_id"] == doc_id

    raw_file = client.get(f"/api/v1/documents/{doc_id}/file")
    assert raw_file.status_code == 200
    assert raw_file.content.startswith(b"%PDF-")

    rendered = client.get(f"/api/v1/documents/{doc_id}/page/1/render?dpi=72")
    assert rendered.status_code == 200
    assert rendered.headers["content-type"] == "image/png"
    with Image.open(io.BytesIO(rendered.content)) as im:
        assert im.format == "PNG"

    search = client.get(f"/api/v1/documents/{doc_id}/search?q=initial")
    assert search.status_code == 200
    assert search.json()["count"] >= 2

    commit = client.post(
        f"/api/v1/editor/{doc_id}/commit",
        json={
            "operations": [
                {"type": "text_add", "page": 1, "x": 60, "y": 200, "width": 200, "height": 40, "text": "Added by Chuvadi QA"},
                {"type": "shape", "page": 1, "shape": "rect", "x": 50, "y": 250, "width": 100, "height": 30, "color": "#007ea8"},
                {"type": "sticky_note", "page": 1, "x": 120, "y": 120, "text": "QA Note"},
                {"type": "page_rotate", "page": 2, "angle": 90},
            ],
            "metadata": {"title": "Edited Chuvadi Doc"},
            "download": True,
            "save_in_place": True,
            "output_filename": "edited_chuvadi.pdf",
        },
    )
    assert commit.status_code == 200
    stats = json.loads(commit.headers["X-Editor-Stats"])
    assert stats["operations_applied"] == 4
    with pymupdf.open(stream=commit.content, filetype="pdf") as d:
        assert "Added by Chuvadi QA" in d[0].get_text("text")
        assert d.metadata["title"] == "Edited Chuvadi Doc"

    # image-filter preview
    png = make_png_bytes(100, 80, (120, 140, 160))
    r_filt = client.post(
        "/api/v1/editor/image-filter",
        files={"file": ("crop.png", png, "image/png")},
        data={"preset": "grayscale", "rotate": "90"},
    )
    assert r_filt.status_code == 200
    assert r_filt.headers["content-type"] == "image/png"

    # Delete session -> subsequent info 404
    r_del = client.delete(f"/api/v1/documents/{doc_id}")
    assert r_del.status_code == 200
    assert r_del.json()["deleted"] is True
    assert client.get(f"/api/v1/documents/{doc_id}/info").status_code == 404
