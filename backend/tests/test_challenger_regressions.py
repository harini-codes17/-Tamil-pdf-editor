from __future__ import annotations

import asyncio
import io
import json
from pathlib import Path
from urllib.parse import quote

import docx
import httpx
import pymupdf
import pytest

import app.security as sec
from app.main import app
from app.storage import db
from tests.conftest import make_image_pdf, make_text_pdf, register_user, unique_email

NIRMALA_FONT = Path(r"C:\Windows\Fonts\Nirmala.ttc")


def _make_tamil_unicode_pdf(text: str) -> bytes:
    doc = pymupdf.open()
    try:
        page = doc.new_page()
        font = pymupdf.Font(fontfile=str(NIRMALA_FONT)) if NIRMALA_FONT.exists() else pymupdf.Font("helv")
        tw = pymupdf.TextWriter(page.rect)
        tw.fill_textbox(pymupdf.Rect(50, 50, 540, 780), text, font=font, fontsize=12)
        tw.write_text(page, color=(0.1, 0.1, 0.1))
        doc.subset_fonts()
        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()


def _make_bamini_glyph_pdf() -> bytes:
    stream = b"BT /F1 12 Tf 50 700 Td (tzf;fk;) Tj ET"
    objs = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Bamini >>\nendobj\n",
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


# ─── Gate 2 Boundary, Security, Concurrency & Crash Recovery Probes ──────────


def test_tamil_xml_control_chars_doubled_vowels_and_visual_order_warnings(client):
    scanned = make_image_pdf()
    wb = {
        "1": {
            "words": [
                {"text": "வணக்கம்\x00\x01\x07\x0b\x0c\x1fஉலகம்", "left": 10, "top": 10, "height": 14},
                {"text": "காா கெெ சேே கோோ கைை", "left": 10, "top": 40, "height": 14},
                {"text": "ெக ேம ைப", "left": 10, "top": 70, "height": 14},
            ]
        }
    }
    res = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("scan.pdf", scanned, "application/pdf")},
        data={"word_boxes_json": json.dumps(wb), "clean_ocr_artifacts": "true"},
    )
    assert res.status_code == 200, res.text
    stats = json.loads(res.headers["X-Tamil-Conversion-Stats"])
    assert stats["doubled_vowels_cleaned"] == 5
    assert stats["visual_order_warnings"] == 3

    wdoc = docx.Document(io.BytesIO(res.content))
    txt = "\n".join(p.text for p in wdoc.paragraphs)
    assert "வணக்கம்உலகம்" in txt
    assert "\x00" not in txt and "\x07" not in txt

    # Also test Unicode PDF text layer directly
    dirty_pdf = _make_tamil_unicode_pdf("காா கெெ ேம ைப")
    res_pdf = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("dirty.pdf", dirty_pdf, "application/pdf")},
    )
    assert res_pdf.status_code == 200, res_pdf.text
    pdf_stats = json.loads(res_pdf.headers["X-Tamil-Conversion-Stats"])
    assert pdf_stats["doubled_vowels_cleaned"] >= 2
    assert pdf_stats["visual_order_warnings"] >= 2


@pytest.mark.parametrize("bad_range", ["0", "99", "2-1", "abc", "1-5"])
def test_tamil_out_of_bounds_page_range_returns_400(client, sample_tamil_bytes: bytes, bad_range: str):
    res = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("sample_tamil.pdf", sample_tamil_bytes, "application/pdf")},
        data={"page_range": bad_range},
    )
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "INVALID_PAGE_RANGE"


def test_tamil_legacy_glyph_and_utf8_rfc5987_and_error_codes(client, sample_tamil_bytes: bytes):
    # Legacy Bamini glyph PDF without /ToUnicode
    bamini_pdf = _make_bamini_glyph_pdf()
    val = client.post("/api/v1/tamil/validate", files={"file": ("bamini.pdf", bamini_pdf, "application/pdf")})
    assert val.status_code == 200
    assert val.json()["report"]["assessment"] == "glyph_warning"
    assert val.json()["report"]["legacyTamilFontHint"] == "Bamini"

    assert client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("bamini.pdf", bamini_pdf, "application/pdf")},
        data={"ocr_fallback": "true"},
    ).status_code == 503

    assert client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("bamini.pdf", bamini_pdf, "application/pdf")},
        data={"strict_unicode": "true"},
    ).status_code == 422

    diag = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("bamini.pdf", bamini_pdf, "application/pdf")},
    )
    assert diag.status_code == 200
    assert json.loads(diag.headers["X-Tamil-Conversion-Stats"])["mode_used"] == "rendered_image_fallback"

    # Non-PDF -> 415, Corrupt -> 422
    assert client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("plain.txt", b"hello", "text/plain")},
    ).status_code == 415
    assert client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("bad.pdf", b"%PDF-1.7\ncorrupt", "application/pdf")},
    ).status_code == 422

    # Tamil UTF-8 RFC 5987 Content-Disposition
    utf8_res = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("தமிழ்_ஆவணம்.pdf", sample_tamil_bytes, "application/pdf")},
    )
    assert utf8_res.status_code == 200
    cd = utf8_res.headers["Content-Disposition"]
    assert f"filename*=UTF-8''{quote('தமிழ்_ஆவணம்_tamil.docx', safe='')}" in cd


def test_upload_size_limit_413_and_path_traversal_guards(client, monkeypatch, sample_tamil_bytes: bytes):
    monkeypatch.setattr(sec, "MAX_FILE_SIZE_BYTES", 1024)
    res_413 = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("oversize.pdf", sample_tamil_bytes, "application/pdf")},
    )
    assert res_413.status_code == 413
    assert res_413.json()["error"]["code"] == "FILE_TOO_LARGE"
    monkeypatch.undo()

    # Path traversal filename sanitization + document route guards
    res_trav = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("../../etc/..\\..\\secret.pdf", sample_tamil_bytes, "application/pdf")},
    )
    assert res_trav.status_code == 200
    cd = res_trav.headers["Content-Disposition"]
    assert ".." not in cd and "/" not in cd and "\\" not in cd

    assert client.get("/api/v1/documents/..%2F..%2Fetc%2Fpasswd/info").status_code == 404


def test_enforce_auth_true_blocks_unauthenticated_and_enforces_rbac(client, monkeypatch):
    monkeypatch.setenv("CHUVADI_ENFORCE_AUTH", "true")
    for method, url in (
        ("GET", "/api/v1/jobs"),
        ("GET", "/api/v1/agents"),
        ("GET", "/api/v1/tasks"),
        ("GET", "/api/v1/approvals"),
        ("GET", "/api/v1/projects"),
        ("GET", "/api/v1/evidence"),
        ("GET", "/api/v1/findings"),
        ("GET", "/api/v1/reports"),
        ("GET", "/api/v1/audit-events"),
    ):
        assert client.request(method, url).status_code == 401

    assert client.patch("/api/v1/agents/browser", json={"enabled": True}).status_code == 401

    regular = register_user(client, email=unique_email("g2_reg"), role="user")
    analyst = register_user(client, email=unique_email("g2_ana"), role="analyst")
    reviewer = register_user(client, email=unique_email("g2_rev"), role="reviewer")

    # Active project without approved permission -> 403
    proj_id = client.post(
        "/api/v1/projects",
        json={"name": "G2 Authz", "targetUrl": "https://example.org", "scopeSummary": "Authorized scope"},
        headers=analyst["headers"],
    ).json()["project"]["id"]
    assert client.patch(
        f"/api/v1/projects/{proj_id}", json={"status": "active"}, headers=analyst["headers"]
    ).status_code == 403

    # Finding Verified creation -> 400
    assert client.post(
        "/api/v1/findings",
        json={
            "projectId": proj_id,
            "category": "auth",
            "title": "Direct Verified",
            "description": "Must fail on creation",
            "sourceRef": "https://example.org",
            "classification": "Verified",
        },
        headers=reviewer["headers"],
    ).status_code == 400

    # Self-approval -> 403
    appr_id = client.post(
        "/api/v1/approvals",
        json={
            "projectId": proj_id,
            "gateCode": "G2",
            "actionDescription": "Check gate",
            "reason": "Verification",
            "riskLevel": "medium",
            "requestedBy": "ReviewerSam",
        },
        headers=regular["headers"],
    ).json()["approval"]["id"]
    assert client.post(
        f"/api/v1/approvals/{appr_id}/decision",
        json={"decision": "approved", "decidedBy": "reviewersam"},
        headers=reviewer["headers"],
    ).status_code == 403


def test_concurrent_convert_jobs_and_health_under_sqlite_wal(sample_tamil_bytes: bytes):
    async def _run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as ac:
            coros = (
                [
                    ac.post(
                        "/api/v1/tamil-pdf-to-word/convert",
                        files={"file": (f"conc_{i}.pdf", sample_tamil_bytes, "application/pdf")},
                    )
                    for i in range(5)
                ]
                + [
                    ac.post(
                        "/api/v1/jobs",
                        files={"file": (f"job_{i}.pdf", sample_tamil_bytes, "application/pdf")},
                        data={"operation": "tamil_pdf_to_word"},
                    )
                    for i in range(5)
                ]
                + [ac.get("/api/v1/health") for _ in range(10)]
            )
            return await asyncio.gather(*coros)

    results = asyncio.run(_run())
    assert all(r.status_code == 200 and len(r.content) > 2000 for r in results[:5])
    assert all(r.status_code == 202 for r in results[5:10])
    assert all(r.status_code == 200 and r.json()["status"] == "ok" for r in results[10:])


def test_lifespan_startup_stale_job_recovery(client):
    with db.connection() as conn:
        conn.execute(
            """
            INSERT INTO jobs (
                id, operation, status, original_filename, output_filename, content_type,
                expires_at_ts, expires_at, created_at
            ) VALUES (
                'g2-stale-job', 'compress', 'processing', 'a.pdf', 'compress-a.pdf',
                'application/pdf', 9999999999, '2099-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
            )
            """
        )
        conn.execute(
            """
            INSERT INTO tamil_jobs (
                id, status, original_filename, output_filename, content_type,
                expires_at_ts, expires_at, created_at
            ) VALUES (
                'g2-stale-tamil', 'queued', 'b.pdf', 'b_tamil.docx',
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                9999999999, '2099-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
            )
            """
        )

    async def _reboot():
        async with app.router.lifespan_context(app):
            pass

    asyncio.run(_reboot())

    rj = client.get("/api/v1/jobs/g2-stale-job")
    rt = client.get("/api/v1/tamil-pdf-to-word/jobs/g2-stale-tamil")
    assert rj.status_code == 200
    assert rj.json()["job"]["status"] == "failed"
    assert rj.json()["job"]["errorMessage"] == "Interrupted by server restart"
    assert rt.status_code == 200
    assert rt.json()["job"]["status"] == "failed"
    assert rt.json()["job"]["errorMessage"] == "Interrupted by server restart"


# ─── Reproducible Bug Regressions Discovered in Gate 2 ───────────────────────


async def _post_no_raise(url: str, **kwargs) -> httpx.Response:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://testserver",
    ) as ac:
        return await ac.post(url, **kwargs)


def test_regression_organize_non_list_plan_json_returns_400():
    pdf = make_text_pdf(["Page 1"])
    res = asyncio.run(
        _post_no_raise(
            "/api/v1/tools/organize",
            files={"file": ("p.pdf", pdf, "application/pdf")},
            data={"plan_json": '{"kind":"source"}'},
        )
    )
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "INVALID_REQUEST_PARAMS"


def test_regression_flows_run_non_list_steps_json_returns_400():
    pdf = make_text_pdf(["Page 1"])
    res = asyncio.run(
        _post_no_raise(
            "/api/v1/tools/flows/run",
            files={"files": ("p.pdf", pdf, "application/pdf")},
            data={"steps_json": '{"type":"compress"}'},
        )
    )
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "INVALID_REQUEST_PARAMS"


def test_regression_redact_scan_non_list_categories_returns_400():
    pdf = make_text_pdf(["Page 1"])
    res = asyncio.run(
        _post_no_raise(
            "/api/v1/tools/redact/scan",
            files={"file": ("p.pdf", pdf, "application/pdf")},
            data={"categories_json": "123"},
        )
    )
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "INVALID_REQUEST_PARAMS"


def test_regression_redact_apply_non_list_items_returns_400():
    pdf = make_text_pdf(["Page 1"])
    res = asyncio.run(
        _post_no_raise(
            "/api/v1/tools/redact/apply",
            files={"file": ("p.pdf", pdf, "application/pdf")},
            data={"items_json": '{"page": 1}'},
        )
    )
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "INVALID_REQUEST_PARAMS"


def test_regression_find_replace_apply_non_list_replacements_returns_400():
    pdf = make_text_pdf(["Page 1"])
    res = asyncio.run(
        _post_no_raise(
            "/api/v1/tools/find-replace/apply",
            files={"file": ("p.pdf", pdf, "application/pdf")},
            data={"replacements_json": '{"page": 1}'},
        )
    )
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "INVALID_REQUEST_PARAMS"


def test_regression_tamil_word_boxes_non_numeric_coord_returns_400():
    scanned = make_image_pdf()
    res = asyncio.run(
        _post_no_raise(
            "/api/v1/tamil-pdf-to-word/convert",
            files={"file": ("scan.pdf", scanned, "application/pdf")},
            data={"word_boxes_json": json.dumps({"1": {"words": [{"text": "வணக்கம்", "top": "nan_str"}]}})},
        )
    )
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "INVALID_WORD_BOXES_JSON"


def test_regression_editor_commit_non_int_page_not_500(client):
    pdf = make_text_pdf(["Editor page"])
    up = client.post(
        "/api/v1/documents/upload",
        files={"file": ("ed.pdf", pdf, "application/pdf")},
    )
    assert up.status_code == 200
    doc_id = up.json()["doc_id"]

    res = asyncio.run(
        _post_no_raise(
            f"/api/v1/editor/{doc_id}/commit",
            json={"operations": [{"type": "text_add", "page": "not-an-int", "text": "hi"}]},
        )
    )
    assert res.status_code in (200, 400)


def test_regression_corrupt_image_with_png_magic_returns_422():
    corrupt_png = b"\x89PNG\r\n\x1a\nCORRUPT_BODY_DATA"
    r1 = asyncio.run(
        _post_no_raise(
            "/api/v1/tools/create-from-images",
            files={"files": ("corrupt.png", corrupt_png, "image/png")},
        )
    )
    assert r1.status_code in (400, 422)

    r2 = asyncio.run(
        _post_no_raise(
            "/api/v1/editor/image-filter",
            files={"file": ("corrupt.png", corrupt_png, "image/png")},
        )
    )
    assert r2.status_code in (400, 422)


def test_ocr_embed_dual_word_boxes_formats_and_invalid_bbox_400(client):
    scanned = make_image_pdf()

    # Format 1: {"1": {"width": ..., "height": ..., "words": [{"text", "left", "top", "height"}]}}
    fmt1 = {
        "1": {
            "width": 400,
            "height": 300,
            "words": [
                {"text": "AlphaToken", "left": 24, "top": 40, "height": 16},
            ],
        }
    }
    r1 = client.post(
        "/api/v1/tools/ocr/embed",
        files={"file": ("scan.pdf", scanned, "application/pdf")},
        data={"mode": "word_boxes", "word_boxes_json": json.dumps(fmt1)},
    )
    assert r1.status_code == 200, r1.text
    stats1 = json.loads(r1.headers["X-OCR-Stats"])
    assert stats1["embedded_pages"] == 1
    assert stats1["total_words"] == 1
    with pymupdf.open(stream=r1.content, filetype="pdf") as d1:
        assert "AlphaToken" in d1[0].get_text("text")

    # Format 2: {"1": [{"text": ..., "bbox": [x0, y0, x1, y1]}]}
    fmt2 = {
        "1": [
            {"text": "BetaToken", "bbox": [30, 80, 140, 100]},
        ]
    }
    r2 = client.post(
        "/api/v1/tools/ocr/embed",
        files={"file": ("scan.pdf", scanned, "application/pdf")},
        data={"mode": "word_boxes", "word_boxes_json": json.dumps(fmt2)},
    )
    assert r2.status_code == 200, r2.text
    stats2 = json.loads(r2.headers["X-OCR-Stats"])
    assert stats2["embedded_pages"] == 1
    assert stats2["total_words"] == 1
    with pymupdf.open(stream=r2.content, filetype="pdf") as d2:
        assert "BetaToken" in d2[0].get_text("text")

    # Invalid bbox coordinates -> 400 INVALID_REQUEST_PARAMS
    for bad_payload in (
        {"1": [{"text": "BadLen", "bbox": [10, 20, 30]}]},
        {"1": [{"text": "BadType", "bbox": ["x", 20, 30, 40]}]},
        {"1": [{"text": "BadBool", "bbox": [True, 20, 30, 40]}]},
        {"1": [{"text": "BadStr", "bbox": "10,20,30,40"}]},
    ):
        r_bad = client.post(
            "/api/v1/tools/ocr/embed",
            files={"file": ("scan.pdf", scanned, "application/pdf")},
            data={"mode": "word_boxes", "word_boxes_json": json.dumps(bad_payload)},
        )
        assert r_bad.status_code == 400, f"Expected 400 for {bad_payload}, got {r_bad.status_code}: {r_bad.text}"
        assert r_bad.json()["error"]["code"] == "INVALID_REQUEST_PARAMS"


def test_pdfa_2b_escapes_xml_special_chars_in_title_and_author(client):
    import xml.etree.ElementTree as ET

    doc = pymupdf.open()
    try:
        p = doc.new_page()
        p.insert_text(pymupdf.Point(50, 80), "PDF/A XML Escaping Probe", fontsize=12)
        doc.set_metadata({
            "title": 'Report <Alpha> & "Beta"',
            "author": "Alice <alice@example.com> & Bob",
        })
        pdf_bytes = doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()

    res = client.post(
        "/api/v1/tools/to-pdfa",
        files={"file": ("xml_meta.pdf", pdf_bytes, "application/pdf")},
    )
    assert res.status_code == 200, res.text
    report = json.loads(res.headers["X-PDFA-Report"])
    assert report["standard"] == "PDF/A-2b"
    assert report["xmp_pdfaid"] is True

    with pymupdf.open(stream=res.content, filetype="pdf") as out_doc:
        xmp_xml = out_doc.get_xml_metadata()
        assert xmp_xml and "<pdfaid:part>2</pdfaid:part>" in xmp_xml
        # Must parse as valid XML without ExpatError
        root = ET.fromstring(xmp_xml)
        all_text = "".join(root.itertext())
        assert 'Report <Alpha> & "Beta"' in all_text
        assert "Alice <alice@example.com> & Bob" in all_text

