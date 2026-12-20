from __future__ import annotations

import pytest

from app.config import SUPPORTED_LANGUAGES
from tests.conftest import make_text_pdf, register_user, unique_email


@pytest.mark.parametrize("lang", SUPPORTED_LANGUAGES)
def test_register_supports_all_17_languages(client, lang: str):
    email = unique_email(f"lang_{lang}")
    res = client.post(
        "/api/v1/auth/register",
        json={
            "email": email,
            "name": f"User {lang}",
            "password": "Password123!",
            "preferredLanguage": lang,
        },
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["user"]["preferredLanguage"] == lang
    assert body["user"]["role"] == "user"
    assert isinstance(body["token"], str) and len(body["token"]) >= 32
    assert "expiresAt" in body


def test_register_rejects_invalid_language_and_duplicate_email(client):
    bad_lang = client.post(
        "/api/v1/auth/register",
        json={
            "email": unique_email("badlang"),
            "name": "Bad Lang",
            "password": "Password123!",
            "preferredLanguage": "xx-invalid",
        },
    )
    assert bad_lang.status_code == 400
    assert bad_lang.json()["error"]["code"] == "INVALID_REQUEST_PARAMS"

    email = unique_email("dup")
    first = client.post(
        "/api/v1/auth/register",
        json={"email": email, "name": "First User", "password": "Password123!", "preferredLanguage": "ta"},
    )
    assert first.status_code == 201

    dup = client.post(
        "/api/v1/auth/register",
        json={"email": email, "name": "Second User", "password": "Password123!", "preferredLanguage": "en"},
    )
    assert dup.status_code == 409
    dup_json = dup.json()
    assert dup_json["error"]["code"] == "EMAIL_EXISTS"
    assert dup_json["detail"] == dup_json["error"]["message"]


def test_login_me_refresh_and_logout_lifecycle(client):
    reg = register_user(client, preferred_language="ta")
    email = reg["user"]["email"]
    pwd = reg["password"]

    # Wrong password -> 401 INVALID_CREDENTIALS
    bad_login = client.post("/api/v1/auth/login", json={"email": email, "password": "WrongPassword!"})
    assert bad_login.status_code == 401
    assert bad_login.json()["error"]["code"] == "INVALID_CREDENTIALS"

    # Good login
    login_res = client.post("/api/v1/auth/login", json={"email": email, "password": pwd})
    assert login_res.status_code == 200
    login_token = login_res.json()["token"]
    headers = {"Authorization": f"Bearer {login_token}"}

    # /me without token -> 401
    assert client.get("/api/v1/auth/me").status_code == 401

    # /me with token -> 200
    me_res = client.get("/api/v1/auth/me", headers=headers)
    assert me_res.status_code == 200
    assert me_res.json()["user"]["email"] == email

    # /refresh rotates token & invalidates old token
    ref_res = client.post("/api/v1/auth/refresh", headers=headers)
    assert ref_res.status_code == 200
    new_token = ref_res.json()["token"]
    assert new_token != login_token
    assert client.get("/api/v1/auth/me", headers=headers).status_code == 401

    new_headers = {"Authorization": f"Bearer {new_token}"}
    assert client.get("/api/v1/auth/me", headers=new_headers).status_code == 200

    # /logout revokes session
    out_res = client.post("/api/v1/auth/logout", headers=new_headers)
    assert out_res.status_code == 204
    assert client.get("/api/v1/auth/me", headers=new_headers).status_code == 401


def test_rbac_enforcement_across_protected_endpoints(client):
    regular = register_user(client, role="user")
    analyst = register_user(client, role="analyst")
    reviewer = register_user(client, role="reviewer")
    admin = register_user(client, role="admin")

    # 1. PATCH /agents/{slug} -> requires admin
    r_agent_user = client.patch("/api/v1/agents/qa", json={"maxConcurrency": 2}, headers=regular["headers"])
    assert r_agent_user.status_code == 403
    assert r_agent_user.json()["error"]["code"] == "FORBIDDEN"

    r_agent_admin = client.patch("/api/v1/agents/qa", json={"maxConcurrency": 2}, headers=admin["headers"])
    assert r_agent_admin.status_code == 200

    # 2. POST /approvals/{id}/decision -> requires reviewer|admin
    proj = client.post(
        "/api/v1/projects",
        json={
            "name": "RBAC Project",
            "targetUrl": "https://example.org",
            "scopeSummary": "Authorized RBAC test scope",
        },
        headers=regular["headers"],
    ).json()["project"]

    appr = client.post(
        "/api/v1/approvals",
        json={
            "projectId": proj["id"],
            "gateCode": "G1",
            "actionDescription": "Run authorized audit check",
            "reason": "Need approval for test",
            "riskLevel": "low",
            "requestedBy": "requester-user",
        },
        headers=regular["headers"],
    ).json()["approval"]

    r_appr_user = client.post(
        f"/api/v1/approvals/{appr['id']}/decision",
        json={"decision": "approved", "decidedBy": "reviewer-1"},
        headers=regular["headers"],
    )
    assert r_appr_user.status_code == 403
    assert r_appr_user.json()["error"]["code"] == "FORBIDDEN"

    r_appr_rev = client.post(
        f"/api/v1/approvals/{appr['id']}/decision",
        json={"decision": "approved", "decidedBy": "reviewer-1"},
        headers=reviewer["headers"],
    )
    assert r_appr_rev.status_code == 200

    # 3. PATCH /findings/{id} to Verified -> requires reviewer|analyst|admin
    finding = client.post(
        "/api/v1/findings",
        json={
            "projectId": proj["id"],
            "category": "security",
            "title": "Sample Observation",
            "description": "Observed header behavior during testing.",
            "sourceRef": "GET /api/v1/health",
            "classification": "Observed",
            "confidence": "high",
        },
        headers=regular["headers"],
    ).json()["finding"]

    r_find_user = client.patch(
        f"/api/v1/findings/{finding['id']}",
        json={"classification": "Verified", "verifiedBy": "qa-lead"},
        headers=regular["headers"],
    )
    assert r_find_user.status_code == 403
    assert r_find_user.json()["error"]["code"] == "FORBIDDEN"

    r_find_analyst = client.patch(
        f"/api/v1/findings/{finding['id']}",
        json={"classification": "Verified", "verifiedBy": "analyst-lead"},
        headers=analyst["headers"],
    )
    assert r_find_analyst.status_code == 200
    assert r_find_analyst.json()["finding"]["classification"] == "Verified"

    # 4. GET /audit-events -> requires analyst|reviewer|admin
    r_audit_user = client.get("/api/v1/audit-events", headers=regular["headers"])
    assert r_audit_user.status_code == 403
    assert r_audit_user.json()["error"]["code"] == "FORBIDDEN"

    r_audit_analyst = client.get("/api/v1/audit-events", headers=analyst["headers"])
    assert r_audit_analyst.status_code == 200
    assert r_audit_analyst.json()["count"] >= 1

    # 5. DELETE /jobs/{id} -> requires job owner or admin
    pdf_bytes = make_text_pdf(["RBAC job ownership test"])
    job_res = client.post(
        "/api/v1/jobs",
        files={"file": ("owned.pdf", pdf_bytes, "application/pdf")},
        data={"operation": "compress"},
        headers=regular["headers"],
    )
    assert job_res.status_code == 202
    job_id = job_res.json()["job"]["id"]

    # Another regular user cannot delete it
    other_user = register_user(client, role="user")
    r_del_other = client.delete(f"/api/v1/jobs/{job_id}", headers=other_user["headers"])
    assert r_del_other.status_code == 403
    assert r_del_other.json()["error"]["code"] == "FORBIDDEN"

    # Owner can delete it
    r_del_owner = client.delete(f"/api/v1/jobs/{job_id}", headers=regular["headers"])
    assert r_del_owner.status_code == 204
