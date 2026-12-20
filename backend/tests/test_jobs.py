from __future__ import annotations

import io
import json
import time
from urllib.parse import quote

import docx
import pymupdf
import pytest

from tests.conftest import make_text_pdf


def _poll_job_completed(client, job_id: str, timeout: float = 10.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        res = client.get(f"/api/v1/jobs/{job_id}")
        assert res.status_code == 200, res.text
        job = res.json()["job"]
        if job["status"] == "completed":
            return job
        if job["status"] == "failed":
            pytest.fail(f"Job {job_id} failed: {job.get('errorMessage')}")
        time.sleep(0.05)
    pytest.fail(f"Job {job_id} did not complete within {timeout}s")


@pytest.mark.parametrize(
    "case_name,operation,form_data,expected_mime,expected_ext,use_tamil",
    [
        ("compress", "compress", {}, "application/pdf", ".pdf", False),
        ("rotate", "rotate", {"pages": "1", "angle": "90"}, "application/pdf", ".pdf", False),
        ("split", "split", {"pages": "1"}, "application/pdf", ".pdf", False),
        ("organize_pageOrder", "organize", {"pageOrder": "2,1"}, "application/pdf", ".pdf", False),
        (
            "organize_plan_json",
            "organize",
            {"plan_json": json.dumps([{"kind": "source", "page": 2, "rotation": 90}, {"kind": "blank"}])},
            "application/pdf",
            ".pdf",
            False,
        ),
        ("page_numbers", "page-numbers", {}, "application/pdf", ".pdf", False),
        ("watermark", "watermark", {"text": "CHUVADI"}, "application/pdf", ".pdf", False),
        (
            "to_docx",
            "to_docx",
            {},
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ".docx",
            False,
        ),
        (
            "tamil_pdf_to_word",
            "tamil_pdf_to_word",
            {"style_preset": "clean_document"},
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ".docx",
            True,
        ),
    ],
)
def test_async_job_operations_poll_and_download(
    client,
    sample_tamil_bytes: bytes,
    case_name: str,
    operation: str,
    form_data: dict,
    expected_mime: str,
    expected_ext: str,
    use_tamil: bool,
):
    pdf_bytes = (
        sample_tamil_bytes
        if use_tamil
        else make_text_pdf(["First job page alpha", "Second job page beta"])
    )
    upload_name = "தமிழ்.pdf" if use_tamil else f"{case_name}.pdf"

    create_res = client.post(
        "/api/v1/jobs",
        files={"file": (upload_name, pdf_bytes, "application/pdf")},
        data={"operation": operation, **form_data},
    )
    assert create_res.status_code == 202, create_res.text
    job_id = create_res.json()["job"]["id"]

    job = _poll_job_completed(client, job_id)
    assert job["operation"] == operation
    assert job["contentType"] == expected_mime
    assert job["outputFilename"].endswith(expected_ext)
    assert job["outputSizeBytes"] > 0

    dl = client.get(f"/api/v1/jobs/{job_id}/download")
    assert dl.status_code == 200
    assert dl.headers.get("content-type", "").startswith(expected_mime)
    cd = dl.headers.get("content-disposition", "")
    assert "attachment;" in cd
    assert "filename*=UTF-8''" in cd
    if use_tamil:
        assert quote("தமிழ்_tamil.docx", safe="") in cd

    if expected_ext == ".pdf":
        doc = pymupdf.open(stream=dl.content, filetype="pdf")
        try:
            assert doc.page_count >= 1
            if case_name == "organize_plan_json":
                assert doc.page_count == 2
                assert "Second job page beta" in doc[0].get_text("text")
            elif case_name == "organize_pageOrder":
                assert doc.page_count == 2
                assert "Second job page beta" in doc[0].get_text("text")
        finally:
            doc.close()
    else:
        word_doc = docx.Document(io.BytesIO(dl.content))
        all_text = "\n".join(p.text for p in word_doc.paragraphs)
        if use_tamil:
            assert "தமிழ்" in all_text or "சுவடி" in all_text
        else:
            assert "First job page alpha" in all_text

    # Listing includes job
    listing = client.get("/api/v1/jobs")
    assert listing.status_code == 200
    ids = {j["id"] for j in listing.json()["jobs"]}
    assert job_id in ids


def test_job_delete_ttl_expiration_and_validation(client):
    pdf_bytes = make_text_pdf(["Retention test page"])

    # Invalid operation
    bad = client.post(
        "/api/v1/jobs",
        files={"file": ("bad.pdf", pdf_bytes, "application/pdf")},
        data={"operation": "unsupported_op"},
    )
    assert bad.status_code == 400
    assert bad.json()["error"]["code"] == "INVALID_REQUEST_PARAMS"

    # Delete flow -> 410 JOB_EXPIRED
    del_job = client.post(
        "/api/v1/jobs",
        files={"file": ("delete_me.pdf", pdf_bytes, "application/pdf")},
        data={"operation": "compress"},
    ).json()["job"]
    _poll_job_completed(client, del_job["id"])

    del_res = client.delete(f"/api/v1/jobs/{del_job['id']}")
    assert del_res.status_code == 204
    after_del = client.get(f"/api/v1/jobs/{del_job['id']}")
    assert after_del.status_code == 410
    assert after_del.json()["error"]["code"] == "JOB_EXPIRED"

    # TTL expiration -> 410 JOB_EXPIRED
    ttl_job = client.post(
        "/api/v1/jobs",
        files={"file": ("short_ttl.pdf", pdf_bytes, "application/pdf")},
        data={"operation": "compress", "ttlSeconds": "1"},
    ).json()["job"]
    _poll_job_completed(client, ttl_job["id"])

    time.sleep(1.25)
    expired_get = client.get(f"/api/v1/jobs/{ttl_job['id']}")
    assert expired_get.status_code == 410
    assert expired_get.json()["error"]["code"] == "JOB_EXPIRED"

    expired_dl = client.get(f"/api/v1/jobs/{ttl_job['id']}/download")
    assert expired_dl.status_code == 410
    assert expired_dl.json()["error"]["code"] == "JOB_EXPIRED"
