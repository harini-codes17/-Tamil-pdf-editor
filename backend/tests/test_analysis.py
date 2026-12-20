from __future__ import annotations

import json

import pytest

from tests.conftest import register_user


def test_analysis_project_permission_evidence_findings_reports_and_audit(client):
    reviewer = register_user(client, role="reviewer")
    analyst = register_user(client, role="analyst")

    # 1. Create project (starts in draft)
    created = client.post(
        "/api/v1/projects",
        json={
            "name": "Chuvadi Audit Project",
            "targetUrl": "https://app.chuvadi.test",
            "scopeSummary": "Full-stack document platform verification",
            "objectives": "Verify evidence, findings, and reporting lifecycle",
            "createdBy": "qa-lead",
        },
    )
    assert created.status_code == 201
    proj = created.json()["project"]
    proj_id = proj["id"]
    assert proj["status"] == "draft"

    # List & Detail
    assert any(p["id"] == proj_id for p in client.get("/api/v1/projects").json()["projects"])
    detail = client.get(f"/api/v1/projects/{proj_id}")
    assert detail.status_code == 200
    assert detail.json()["permissionApproved"] is False

    # 2. Activating without approved permission -> 403 AUTHORIZATION_REQUIRED
    no_auth = client.patch(f"/api/v1/projects/{proj_id}", json={"status": "active"})
    assert no_auth.status_code == 403
    assert no_auth.json()["error"]["code"] == "AUTHORIZATION_REQUIRED"

    # 3. Submit & approve permission declaration -> activation succeeds
    perm_res = client.post(
        f"/api/v1/projects/{proj_id}/permissions",
        json={
            "ownershipType": "self_owned",
            "declarationText": "Workspace owner explicitly authorizes local testing.",
            "evidenceReference": "owner-approval-doc",
            "allowedMethods": ["passive_docs", "manual_upload"],
        },
    )
    assert perm_res.status_code == 201
    perm_id = perm_res.json()["permission"]["id"]

    dec_res = client.post(
        f"/api/v1/projects/{proj_id}/permissions/{perm_id}/decision",
        json={"decision": "approved", "reviewedBy": "security-reviewer"},
        headers=reviewer["headers"],
    )
    assert dec_res.status_code == 200
    assert dec_res.json()["permission"]["status"] == "approved"

    act_res = client.patch(f"/api/v1/projects/{proj_id}", json={"status": "active", "name": "Chuvadi Audit Active"})
    assert act_res.status_code == 200
    assert act_res.json()["project"]["status"] == "active"

    # 4. Evidence CRUD
    ev_res = client.post(
        "/api/v1/evidence",
        json={
            "projectId": proj_id,
            "title": "Health Endpoint Response",
            "category": "json",
            "sourceRef": "GET /api/v1/health",
            "contentSummary": "Verified Chuvadi Studio app metadata and limits.",
            "submittedBy": "qa-agent",
        },
    )
    assert ev_res.status_code == 201
    ev_id = ev_res.json()["evidence"]["id"]
    ev_list = client.get(f"/api/v1/evidence?projectId={proj_id}")
    assert ev_list.status_code == 200
    assert any(e["id"] == ev_id for e in ev_list.json()["evidence"])

    # 5. Findings classification rules
    bad_verified = client.post(
        "/api/v1/findings",
        json={
            "projectId": proj_id,
            "evidenceId": ev_id,
            "category": "api",
            "title": "Direct Verified Forbidden",
            "description": "Should not allow direct Verified creation.",
            "sourceRef": "GET /api/v1/health",
            "classification": "Verified",
        },
    )
    assert bad_verified.status_code == 400

    created_finding_ids = []
    for cls in ("Observed", "Inferred", "Unknown"):
        f_res = client.post(
            "/api/v1/findings",
            json={
                "projectId": proj_id,
                "evidenceId": ev_id,
                "category": "api",
                "title": f"{cls} Finding",
                "description": f"Finding created with classification {cls}.",
                "sourceRef": "GET /api/v1/health",
                "classification": cls,
                "confidence": "medium",
            },
        )
        assert f_res.status_code == 201
        created_finding_ids.append(f_res.json()["finding"]["id"])

    target_finding_id = created_finding_ids[0]
    # Promote without verifiedBy -> 400 VERIFIER_REQUIRED
    no_verifier = client.patch(
        f"/api/v1/findings/{target_finding_id}",
        json={"classification": "Verified"},
        headers=analyst["headers"],
    )
    assert no_verifier.status_code == 400
    assert no_verifier.json()["error"]["code"] == "VERIFIER_REQUIRED"

    # Promote with verifiedBy -> 200
    verified = client.patch(
        f"/api/v1/findings/{target_finding_id}",
        json={"classification": "Verified", "verifiedBy": "qa-reviewer", "confidence": "high"},
        headers=analyst["headers"],
    )
    assert verified.status_code == 200
    assert verified.json()["finding"]["classification"] == "Verified"
    assert verified.json()["finding"]["verifiedBy"] == "qa-reviewer"

    # 6. Reports (markdown + json)
    rep_md = client.post(
        "/api/v1/reports/generate",
        json={"projectId": proj_id, "title": "QA Markdown Report", "format": "markdown"},
    )
    assert rep_md.status_code == 201
    md_content = rep_md.json()["report"]["content"]
    assert "# QA Markdown Report" in md_content
    assert "https://app.chuvadi.test" in md_content
    assert "Observed Finding" in md_content

    rep_json = client.post(
        "/api/v1/reports/generate",
        json={"projectId": proj_id, "title": "QA JSON Report", "format": "json"},
    )
    assert rep_json.status_code == 201
    parsed_rep = json.loads(rep_json.json()["report"]["content"])
    assert parsed_rep["project"]["id"] == proj_id
    assert len(parsed_rep["findings"]) == 3

    reports_list = client.get(f"/api/v1/reports?projectId={proj_id}")
    assert reports_list.status_code == 200
    assert reports_list.json()["count"] == 2

    # 7. Archive project
    arch_res = client.delete(f"/api/v1/projects/{proj_id}")
    assert arch_res.status_code == 200
    assert arch_res.json()["project"]["status"] == "archived"

    # 8. Audit events
    audit_res = client.get("/api/v1/audit-events", headers=analyst["headers"])
    assert audit_res.status_code == 200
    events = audit_res.json()["events"]
    assert any(ev["targetId"] == proj_id for ev in events)
