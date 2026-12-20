from __future__ import annotations

import io
import json
import time
from urllib.parse import quote

import docx
import pymupdf
import pytest

from tests.conftest import make_image_pdf


@pytest.mark.parametrize("endpoint", ["/api/v1/tamil/validate", "/api/v1/pdf/validate-tamil"])
def test_tamil_validator_endpoints(
    client,
    sample_tamil_bytes: bytes,
    sample_english_bytes: bytes,
    endpoint: str,
):
    # Tamil Unicode sample
    r_tam = client.post(
        endpoint,
        files={"file": ("sample_tamil.pdf", sample_tamil_bytes, "application/pdf")},
    )
    assert r_tam.status_code == 200, r_tam.text
    tam_body = r_tam.json()
    assert tam_body["filename"] == "sample_tamil.pdf"
    rep = tam_body["report"]
    assert rep["assessment"] == "unicode_ready"
    assert rep["hasToUnicodeCMap"] is True
    assert rep["hasTamilUnicodeCodepoints"] is True
    assert rep["tamilCharCount"] > 50
    assert rep["pageCount"] == 2

    # English sample
    r_eng = client.post(
        endpoint,
        files={"file": ("sample_english.pdf", sample_english_bytes, "application/pdf")},
    )
    assert r_eng.status_code == 200
    eng_rep = r_eng.json()["report"]
    assert eng_rep["hasTamilUnicodeCodepoints"] is False
    assert eng_rep["tamilCharCount"] == 0

    # Non-PDF -> 415
    r_non = client.post(
        endpoint,
        files={"file": ("bad.pdf", b"not-a-pdf-header", "application/pdf")},
    )
    assert r_non.status_code == 415
    assert r_non.json()["error"]["code"] == "INVALID_PDF_SIGNATURE"

    # Corrupt PDF -> 422
    r_corrupt = client.post(
        endpoint,
        files={"file": ("corrupt.pdf", b"%PDF-1.7\n%%corrupted-body-only", "application/pdf")},
    )
    assert r_corrupt.status_code == 422


@pytest.mark.parametrize("style_preset", ["book_qa", "clean_document"])
def test_tamil_pdf_to_word_convert_presets_and_utf8_filename(
    client,
    sample_tamil_bytes: bytes,
    style_preset: str,
):
    res = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("தமிழ்.pdf", sample_tamil_bytes, "application/pdf")},
        data={
            "style_preset": style_preset,
            "include_page_borders": "true",
            "clean_ocr_artifacts": "true",
        },
    )
    assert res.status_code == 200, res.text
    assert res.headers.get("content-type", "").startswith(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )

    cd = res.headers.get("content-disposition", "")
    assert "attachment;" in cd
    assert f"filename*=UTF-8''{quote('தமிழ்_tamil.docx', safe='')}" in cd

    stats = json.loads(res.headers["X-Tamil-Conversion-Stats"])
    assert stats["pages_converted"] == 2
    assert stats["paragraphs_written"] > 0
    assert stats["tamil_char_count"] > 50

    word_doc = docx.Document(io.BytesIO(res.content))
    full_text = "\n".join(p.text for p in word_doc.paragraphs)
    assert "சுவடி" in full_text
    assert "தமிழ்" in full_text
    assert "திருக்குறளின்" in full_text


def test_tamil_pdf_to_word_no_text_deterministic_fallbacks_and_word_boxes(client):
    scanned = make_image_pdf()

    # 1. ocr_fallback=true -> 503 OCR_CLIENT_BOXES_REQUIRED
    r_503 = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("scan.pdf", scanned, "application/pdf")},
        data={"ocr_fallback": "true"},
    )
    assert r_503.status_code == 503
    assert r_503.json()["error"]["code"] == "OCR_CLIENT_BOXES_REQUIRED"

    # 2. strict_unicode=true -> 422 TAMIL_UNICODE_REQUIRED
    r_422 = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("scan.pdf", scanned, "application/pdf")},
        data={"strict_unicode": "true"},
    )
    assert r_422.status_code == 422
    assert r_422.json()["error"]["code"] == "TAMIL_UNICODE_REQUIRED"

    # 3. default -> valid diagnostic .docx with embedded page image
    r_diag = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("scan.pdf", scanned, "application/pdf")},
    )
    assert r_diag.status_code == 200, r_diag.text
    diag_doc = docx.Document(io.BytesIO(r_diag.content))
    assert len(diag_doc.inline_shapes) >= 1
    diag_text = "\n".join(p.text for p in diag_doc.paragraphs)
    assert len(diag_text.strip()) > 0

    # 4. client-supplied word_boxes_json -> valid .docx with supplied Tamil text
    boxes = {
        "1": {
            "width": 400,
            "height": 300,
            "words": [
                {"text": "சுவடி", "left": 20, "top": 20, "height": 18},
                {"text": "தமிழ்", "left": 90, "top": 20, "height": 18},
            ],
        }
    }
    r_boxes = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("scan.pdf", scanned, "application/pdf")},
        data={"word_boxes_json": json.dumps(boxes)},
    )
    assert r_boxes.status_code == 200, r_boxes.text
    boxes_doc = docx.Document(io.BytesIO(r_boxes.content))
    boxes_text = "\n".join(p.text for p in boxes_doc.paragraphs)
    assert "சுவடி" in boxes_text
    assert "தமிழ்" in boxes_text


def test_tamil_pdf_to_word_password_protection_and_async_jobs(client, sample_tamil_bytes: bytes):
    # Create encrypted copy of sample_tamil.pdf
    with pymupdf.open(stream=sample_tamil_bytes, filetype="pdf") as d:
        enc_bytes = d.tobytes(
            encryption=pymupdf.PDF_ENCRYPT_AES_256,
            user_pw="tamil123",
            owner_pw="owner123",
        )

    # Missing password -> 401
    r_no_pw = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("locked_tamil.pdf", enc_bytes, "application/pdf")},
    )
    assert r_no_pw.status_code == 401

    # Correct password -> 200
    r_ok_pw = client.post(
        "/api/v1/tamil-pdf-to-word/convert",
        files={"file": ("locked_tamil.pdf", enc_bytes, "application/pdf")},
        data={"password": "tamil123"},
    )
    assert r_ok_pw.status_code == 200

    # Async Tamil job lifecycle
    job_res = client.post(
        "/api/v1/tamil-pdf-to-word/jobs",
        files={"file": ("sample_tamil.pdf", sample_tamil_bytes, "application/pdf")},
        data={"style_preset": "book_qa", "page_range": "1"},
    )
    assert job_res.status_code == 202
    job_id = job_res.json()["job"]["id"]

    deadline = time.time() + 10.0
    job = None
    while time.time() < deadline:
        poll = client.get(f"/api/v1/tamil-pdf-to-word/jobs/{job_id}")
        assert poll.status_code == 200
        job = poll.json()["job"]
        if job["status"] == "completed":
            break
        if job["status"] == "failed":
            pytest.fail(f"Tamil job failed: {job.get('errorMessage')}")
        time.sleep(0.05)
    assert job and job["status"] == "completed"
    assert job["stats"]["pages_converted"] == 1

    dl = client.get(f"/api/v1/tamil-pdf-to-word/jobs/{job_id}/download")
    assert dl.status_code == 200
    assert dl.headers.get("content-type", "").startswith(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    assert "X-Tamil-Conversion-Stats" in dl.headers
    wdoc = docx.Document(io.BytesIO(dl.content))
    assert "சுவடி" in "\n".join(p.text for p in wdoc.paragraphs)
