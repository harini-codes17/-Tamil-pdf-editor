from __future__ import annotations

from tests.conftest import register_user


def test_agents_registry_and_patch(client):
    res = client.get("/api/v1/agents")
    assert res.status_code == 200
    body = res.json()
    assert body["count"] == 12
    by_slug = {a["slug"]: a for a in body["agents"]}
    expected_slugs = {
        "manager",
        "planner",
        "recon",
        "browser",
        "uiux",
        "frontend",
        "api",
        "backend",
        "database",
        "qa",
        "security",
        "docs",
    }
    assert set(by_slug.keys()) == expected_slugs
    assert by_slug["browser"]["enabled"] is False

    admin = register_user(client, role="admin")
    patch_res = client.patch(
        "/api/v1/agents/backend",
        json={"enabled": True, "maxConcurrency": 4},
        headers=admin["headers"],
    )
    assert patch_res.status_code == 200
    assert patch_res.json()["agent"]["maxConcurrency"] == 4


def test_dag_task_planner_waves_and_cycle_detection(client):
    plan_res = client.post(
        "/api/v1/tasks/plan",
        json={
            "tasks": [
                {"id": "t1", "title": "Inspect schema", "requiredCapabilities": ["sqlite"], "dependsOn": []},
                {"id": "t2", "title": "Build API", "requiredCapabilities": ["fastapi"], "dependsOn": ["t1"]},
                {"id": "t3", "title": "Build UI", "requiredCapabilities": ["react"], "dependsOn": ["t1"]},
                {"id": "t4", "title": "Run QA", "requiredCapabilities": ["pytest"], "dependsOn": ["t2", "t3"]},
            ]
        },
    )
    assert plan_res.status_code == 200
    plan = plan_res.json()
    assert plan["waveCount"] == 3
    assert plan["waves"][0]["taskIds"] == ["t1"]
    assert set(plan["waves"][1]["taskIds"]) == {"t2", "t3"}
    assert plan["waves"][2]["taskIds"] == ["t4"]

    cycle_res = client.post(
        "/api/v1/tasks/plan",
        json={
            "tasks": [
                {"id": "a", "title": "Task A", "requiredCapabilities": [], "dependsOn": ["b"]},
                {"id": "b", "title": "Task B", "requiredCapabilities": [], "dependsOn": ["a"]},
            ]
        },
    )
    assert cycle_res.status_code == 422
    assert cycle_res.json()["error"]["code"] == "DAG_CYCLE_DETECTED"


def test_task_manager_transitions_retries_validation_and_cancel(client):
    proj = client.post(
        "/api/v1/projects",
        json={
            "name": "Orchestrator Test Project",
            "targetUrl": "https://example.org",
            "scopeSummary": "Orchestrator state machine verification",
        },
    ).json()["project"]

    # Happy path through Pending -> Assigned -> Running -> Waiting for approval -> Completed
    t1 = client.post(
        "/api/v1/tasks",
        json={"projectId": proj["id"], "title": "Verify Tamil DOCX pipeline", "maxAttempts": 2},
    )
    assert t1.status_code == 201
    t1_id = t1.json()["task"]["id"]
    assert t1.json()["task"]["status"] == "Pending"

    # Explicit agentSlug starts in Assigned
    t_assigned = client.post(
        "/api/v1/tasks",
        json={"projectId": proj["id"], "title": "Pre-assigned check", "agentSlug": "qa"},
    )
    assert t_assigned.status_code == 201
    assert t_assigned.json()["task"]["status"] == "Assigned"

    # Invalid transition Pending -> Completed
    bad_tr = client.post(
        f"/api/v1/tasks/{t1_id}/transition",
        json={"status": "Completed", "outputSummary": "Skipped steps"},
    )
    assert bad_tr.status_code == 409
    assert bad_tr.json()["error"]["code"] == "INVALID_TRANSITION"

    assert client.post(f"/api/v1/tasks/{t1_id}/transition", json={"status": "Assigned"}).status_code == 200
    assert client.post(f"/api/v1/tasks/{t1_id}/transition", json={"status": "Running"}).status_code == 200
    assert (
        client.post(f"/api/v1/tasks/{t1_id}/transition", json={"status": "Waiting for approval"}).status_code == 200
    )
    assert client.post(f"/api/v1/tasks/{t1_id}/transition", json={"status": "Running"}).status_code == 200

    # Result validation failure: empty summary
    bad_summary = client.post(
        f"/api/v1/tasks/{t1_id}/transition",
        json={"status": "Completed", "outputSummary": "ok"},
    )
    assert bad_summary.status_code == 422
    assert bad_summary.json()["error"]["code"] == "RESULT_VALIDATION_FAILED"

    # Result validation failure: finding missing sourceRef
    bad_finding = client.post(
        f"/api/v1/tasks/{t1_id}/transition",
        json={
            "status": "Completed",
            "outputSummary": "Completed check with finding",
            "findings": [{"classification": "Observed", "sourceRef": ""}],
        },
    )
    assert bad_finding.status_code == 422
    assert bad_finding.json()["error"]["code"] == "RESULT_VALIDATION_FAILED"

    # Valid completion
    done = client.post(
        f"/api/v1/tasks/{t1_id}/transition",
        json={
            "status": "Completed",
            "outputSummary": "Verified Tamil DOCX output and stats.",
            "findings": [{"classification": "Observed", "sourceRef": "POST /api/v1/tamil-pdf-to-word/convert"}],
        },
    )
    assert done.status_code == 200
    assert done.json()["task"]["status"] == "Completed"

    # Max retries exceeded
    t2_id = client.post(
        "/api/v1/tasks",
        json={"projectId": proj["id"], "title": "Single attempt task", "maxAttempts": 1},
    ).json()["task"]["id"]
    assert client.post(f"/api/v1/tasks/{t2_id}/transition", json={"status": "Assigned"}).status_code == 200
    assert client.post(f"/api/v1/tasks/{t2_id}/transition", json={"status": "Running"}).status_code == 200
    assert client.post(f"/api/v1/tasks/{t2_id}/transition", json={"status": "Failed", "error": "Boom"}).status_code == 200
    assert client.post(f"/api/v1/tasks/{t2_id}/transition", json={"status": "Assigned"}).status_code == 200
    max_retry = client.post(f"/api/v1/tasks/{t2_id}/transition", json={"status": "Running"})
    assert max_retry.status_code == 409
    assert max_retry.json()["error"]["code"] == "MAX_RETRIES_EXCEEDED"

    # Cancel endpoint
    cancel_res = client.post(f"/api/v1/tasks/{t2_id}/cancel")
    assert cancel_res.status_code == 200
    assert cancel_res.json()["task"]["status"] == "Cancelled"

    # List filtered by project
    list_res = client.get(f"/api/v1/tasks?projectId={proj['id']}")
    assert list_res.status_code == 200
    assert list_res.json()["count"] >= 2


def test_approvals_and_self_approval_forbidden(client):
    reviewer = register_user(client, role="reviewer")
    proj = client.post(
        "/api/v1/projects",
        json={
            "name": "Approval Gate Project",
            "targetUrl": "https://example.org",
            "scopeSummary": "Testing approval gates",
        },
    ).json()["project"]

    appr = client.post(
        "/api/v1/approvals",
        json={
            "projectId": proj["id"],
            "gateCode": "G2",
            "actionDescription": "Enable browser observation",
            "reason": "Requires explicit human sign-off",
            "riskLevel": "medium",
            "requestedBy": "Alice.Operator",
        },
    )
    assert appr.status_code == 201
    appr_id = appr.json()["approval"]["id"]

    # Self-approval (case-insensitive) -> 403 SELF_APPROVAL_FORBIDDEN
    self_res = client.post(
        f"/api/v1/approvals/{appr_id}/decision",
        json={"decision": "approved", "decidedBy": "alice.operator"},
        headers=reviewer["headers"],
    )
    assert self_res.status_code == 403
    assert self_res.json()["error"]["code"] == "SELF_APPROVAL_FORBIDDEN"

    # Different reviewer succeeds
    ok_res = client.post(
        f"/api/v1/approvals/{appr_id}/decision",
        json={"decision": "approved", "decidedBy": "bob.reviewer", "note": "Verified scope"},
        headers=reviewer["headers"],
    )
    assert ok_res.status_code == 200
    assert ok_res.json()["approval"]["status"] == "approved"

    listed = client.get(f"/api/v1/approvals?projectId={proj['id']}")
    assert listed.status_code == 200
    assert any(a["id"] == appr_id for a in listed.json()["approvals"])
