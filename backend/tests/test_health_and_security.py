from __future__ import annotations

import uuid

import pytest

from app.security import AuthRateLimiter
from conftest import make_text_pdf


@pytest.mark.parametrize("endpoint", ["/api/v1/health", "/api/health"])
def test_health_and_security_headers(client, endpoint: str):
    res = client.get(endpoint)
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ok"
    assert data["app"] == "Chuvadi Studio"
    assert data["version"] == "1.0.0"
    assert data["ocr_mode"] == "in_process_word_boxes_only"
    assert isinstance(data["pymupdf_version"], str) and len(data["pymupdf_version"]) > 0
    limits = data["limits"]
    assert limits["max_file_size_mb"] >= 1
    assert limits["max_request_mb"] >= limits["max_file_size_mb"]
    assert limits["max_pages"] >= 1
    assert limits["job_ttl_seconds"] >= 1

    # Request ID + security headers
    req_id = res.headers.get("X-Request-Id")
    assert req_id is not None
    uuid.UUID(req_id)
    assert res.headers.get("X-Content-Type-Options") == "nosniff"
    assert res.headers.get("X-Frame-Options") == "DENY"
    assert res.headers.get("Referrer-Policy") == "no-referrer"
    assert res.headers.get("Permissions-Policy") == "camera=(), microphone=(), geolocation=()"
    csp = res.headers.get("Content-Security-Policy")
    assert csp is not None
    assert "default-src 'self'" in csp
    assert "frame-ancestors 'none'" in csp


@pytest.mark.parametrize(
    ("endpoint", "expect_csp"),
    [
        ("/api/v1/health", True),
        ("/", True),
        ("/docs", False),
    ],
)
def test_permissions_policy_and_csp_by_route(client, endpoint: str, expect_csp: bool):
    res = client.get(endpoint)
    assert res.status_code == 200
    assert res.headers.get("Permissions-Policy") == "camera=(), microphone=(), geolocation=()"
    csp = res.headers.get("Content-Security-Policy")
    if expect_csp:
        assert csp is not None
        assert "default-src 'self'" in csp
        assert "object-src 'none'" in csp
    else:
        assert csp is None


@pytest.mark.parametrize(
    "bad_uri",
    [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "file:///etc/passwd",
    ],
)
def test_editor_commit_rejects_dangerous_link_uri(client, bad_uri: str):
    pdf_bytes = make_text_pdf(["Link security test"])
    up = client.post(
        "/api/v1/documents/upload",
        files={"file": ("links.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    doc_id = up.json()["doc_id"]

    res = client.post(
        f"/api/v1/editor/{doc_id}/commit",
        json={
            "operations": [
                {
                    "type": "link",
                    "page": 1,
                    "rect": [50, 50, 220, 80],
                    "uri": bad_uri,
                }
            ]
        },
    )
    assert res.status_code == 400
    body = res.json()
    assert body["error"]["code"] == "INVALID_LINK_URI"
    assert body["detail"] == body["error"]["message"]


def test_editor_commit_accepts_https_link_uri(client):
    pdf_bytes = make_text_pdf(["Safe link test"])
    up = client.post(
        "/api/v1/documents/upload",
        files={"file": ("safe_links.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    doc_id = up.json()["doc_id"]

    res = client.post(
        f"/api/v1/editor/{doc_id}/commit",
        json={
            "operations": [
                {
                    "type": "link",
                    "page": 1,
                    "rect": [50, 50, 220, 80],
                    "uri": "https://example.com",
                }
            ]
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["commit_stats"]["operations_applied"] == 1
    assert body["commit_stats"]["errors"] == []


def test_auth_rate_limiter_caps_tracked_keys_and_evicts_expired(monkeypatch):
    monkeypatch.setenv("CHUVADI_DISABLE_RATE_LIMIT", "0")

    # 1) Flooding with > 10,000 unique IPs caps _hits at max_tracked_keys
    limiter = AuthRateLimiter(max_requests=30, window_seconds=900)
    assert limiter.max_tracked_keys == 10000
    for idx in range(10250):
        limiter.check(f"10.{(idx >> 16) & 255}.{(idx >> 8) & 255}.{idx & 255}")
    assert len(limiter._hits) <= limiter.max_tracked_keys
    assert len(limiter._hits) == limiter.max_tracked_keys

    # 2) Expired keys are evicted when capacity is exceeded
    now = 1_000_000.0
    monkeypatch.setattr("app.security.time.time", lambda: now)
    bounded = AuthRateLimiter(max_requests=5, window_seconds=60, max_tracked_keys=5)
    for idx in range(5):
        bounded.check(f"192.0.2.{idx}")
    assert len(bounded._hits) == 5

    now += 61.0  # All 5 earlier keys are now outside the 60s window
    bounded.check("198.51.100.1")
    assert len(bounded._hits) == 1
    assert "198.51.100.1" in bounded._hits


def test_unified_error_envelope_on_domain_and_validation_errors(client):
    # 404 domain error
    r404 = client.get("/api/v1/tools/nonexistent-tool-slug")
    assert r404.status_code == 404
    b404 = r404.json()
    assert b404["detail"] == b404["error"]["message"]
    assert b404["error"]["code"] == "TOOL_NOT_FOUND"

    # 400 request validation error
    r400 = client.post("/api/v1/auth/register", json={"email": "bad", "name": "x", "password": "123"})
    assert r400.status_code == 400
    b400 = r400.json()
    assert b400["detail"] == b400["error"]["message"]
    assert b400["error"]["code"] == "INVALID_REQUEST_PARAMS"

    # 415 non-PDF signature
    r415 = client.post(
        "/api/v1/tamil/validate",
        files={"file": ("not_a_pdf.pdf", b"plain text content", "application/pdf")},
    )
    assert r415.status_code == 415
    b415 = r415.json()
    assert b415["detail"] == b415["error"]["message"]
    assert b415["error"]["code"] == "INVALID_PDF_SIGNATURE"
