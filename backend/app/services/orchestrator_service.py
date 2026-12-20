import json
import uuid
from typing import Any, Optional

from ..security import AppError
from ..storage import db, utc_now_iso

DEFAULT_AGENTS: list[dict[str, Any]] = [
    {
        "slug": "manager",
        "displayName": "Manager Agent",
        "specialty": "Task coordination & milestone gates",
        "capabilities": ["planning", "coordination", "gates"],
        "allowedTools": ["task-read", "approval-request"],
        "ownedPaths": ["backend/app/"],
        "maxConcurrency": 1,
        "enabled": True,
    },
    {
        "slug": "planner",
        "displayName": "Planner Agent",
        "specialty": "Dependency DAG decomposition",
        "capabilities": ["dag", "scheduling", "estimation"],
        "allowedTools": ["read-docs", "task-plan"],
        "ownedPaths": ["backend/app/services/"],
        "maxConcurrency": 1,
        "enabled": True,
    },
    {
        "slug": "recon",
        "displayName": "Reconnaissance Agent",
        "specialty": "Scope-compliant authorized discovery",
        "capabilities": ["sitemap", "discovery"],
        "allowedTools": ["authorized-read"],
        "ownedPaths": ["backend/app/services/analysis_service.py"],
        "maxConcurrency": 1,
        "enabled": True,
    },
    {
        "slug": "browser",
        "displayName": "Browser Agent",
        "specialty": "Authorized viewport observation",
        "capabilities": ["playwright", "screenshots", "responsive"],
        "allowedTools": ["authorized-browser"],
        "ownedPaths": ["frontend/"],
        "maxConcurrency": 1,
        "enabled": False,
    },
    {
        "slug": "uiux",
        "displayName": "UI/UX Agent",
        "specialty": "Design system & accessibility tokens",
        "capabilities": ["design-system", "wcag", "i18n"],
        "allowedTools": ["read-docs", "write-owned"],
        "ownedPaths": ["frontend/src/index.css", "frontend/src/i18n/"],
        "maxConcurrency": 2,
        "enabled": True,
    },
    {
        "slug": "frontend",
        "displayName": "Frontend Agent",
        "specialty": "React + TypeScript + Tailwind UI",
        "capabilities": ["react", "typescript", "tailwind", "i18n"],
        "allowedTools": ["read-code", "write-owned", "vitest"],
        "ownedPaths": ["frontend/src/"],
        "maxConcurrency": 2,
        "enabled": True,
    },
    {
        "slug": "api",
        "displayName": "API Agent",
        "specialty": "OpenAPI 3.1 & Pydantic contracts",
        "capabilities": ["openapi", "rest", "pydantic"],
        "allowedTools": ["read-docs", "write-owned"],
        "ownedPaths": ["backend/app/routers/"],
        "maxConcurrency": 2,
        "enabled": True,
    },
    {
        "slug": "backend",
        "displayName": "Backend Agent",
        "specialty": "FastAPI + PyMuPDF + Tamil DOCX services",
        "capabilities": ["fastapi", "python", "pymupdf", "docx"],
        "allowedTools": ["read-code", "write-owned", "pytest"],
        "ownedPaths": ["backend/app/", "backend/tamil_pdf_to_word/"],
        "maxConcurrency": 2,
        "enabled": True,
    },
    {
        "slug": "database",
        "displayName": "Database Agent",
        "specialty": "SQLite WAL persistence & TTL lifecycle",
        "capabilities": ["sqlite", "migrations", "indexing"],
        "allowedTools": ["read-code", "write-owned"],
        "ownedPaths": ["backend/app/storage.py"],
        "maxConcurrency": 1,
        "enabled": True,
    },
    {
        "slug": "qa",
        "displayName": "QA Agent",
        "specialty": "Pytest, Vitest & Browser E2E QA",
        "capabilities": ["testing", "pytest", "vitest", "e2e"],
        "allowedTools": ["read-code", "run-tests", "write-owned"],
        "ownedPaths": ["backend/tests/", "frontend/tests/"],
        "maxConcurrency": 2,
        "enabled": True,
    },
    {
        "slug": "security",
        "displayName": "Security Agent",
        "specialty": "OWASP Web2 & RBAC boundary checks",
        "capabilities": ["security", "owasp", "compliance", "rbac"],
        "allowedTools": ["read-code", "audit-deps", "write-owned"],
        "ownedPaths": ["backend/app/security.py"],
        "maxConcurrency": 1,
        "enabled": True,
    },
    {
        "slug": "docs",
        "displayName": "Documentation Agent",
        "specialty": "Technical specifications & guides",
        "capabilities": ["markdown", "documentation", "architecture"],
        "allowedTools": ["read-docs", "write-owned"],
        "ownedPaths": ["README.md"],
        "maxConcurrency": 2,
        "enabled": True,
    },
]

VALID_TRANSITIONS: dict[str, list[str]] = {
    "Pending": ["Assigned", "Cancelled"],
    "Assigned": ["Running", "Waiting for approval", "Cancelled"],
    "Running": ["Waiting for approval", "Completed", "Failed", "Cancelled"],
    "Waiting for approval": ["Running", "Completed", "Failed", "Cancelled"],
    "Failed": ["Assigned", "Cancelled"],
    "Completed": [],
    "Cancelled": [],
}

ALLOWED_FINDING_CLASSIFICATIONS = {"Observed", "Inferred", "Unknown", "Verified"}


def ensure_default_agents() -> None:
    with db.connection() as conn:
        for a in DEFAULT_AGENTS:
            conn.execute(
                """
                INSERT OR IGNORE INTO agents (
                    slug, display_name, specialty, capabilities_json,
                    allowed_tools_json, owned_paths_json, max_concurrency, enabled
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    a["slug"],
                    a["displayName"],
                    a["specialty"],
                    json.dumps(a["capabilities"]),
                    json.dumps(a["allowedTools"]),
                    json.dumps(a["ownedPaths"]),
                    a["maxConcurrency"],
                    1 if a["enabled"] else 0,
                ),
            )


def _row_to_agent(row) -> dict[str, Any]:
    return {
        "slug": row["slug"],
        "displayName": row["display_name"],
        "specialty": row["specialty"],
        "capabilities": json.loads(row["capabilities_json"]),
        "allowedTools": json.loads(row["allowed_tools_json"]),
        "ownedPaths": json.loads(row["owned_paths_json"]),
        "maxConcurrency": row["max_concurrency"],
        "enabled": bool(row["enabled"]),
    }


def list_agents() -> list[dict[str, Any]]:
    ensure_default_agents()
    with db.connection() as conn:
        rows = conn.execute("SELECT * FROM agents ORDER BY rowid ASC").fetchall()
    return [_row_to_agent(r) for r in rows]


def update_agent(
    slug: str,
    *,
    enabled: Optional[bool] = None,
    max_concurrency: Optional[int] = None,
) -> dict[str, Any]:
    ensure_default_agents()
    with db.connection() as conn:
        row = conn.execute("SELECT * FROM agents WHERE slug = ?", (slug,)).fetchone()
        if not row:
            raise AppError(404, "NOT_FOUND", "Agent not found.")
        new_enabled = row["enabled"] if enabled is None else (1 if enabled else 0)
        new_conc = row["max_concurrency"] if max_concurrency is None else int(max_concurrency)
        conn.execute(
            "UPDATE agents SET enabled = ?, max_concurrency = ? WHERE slug = ?",
            (new_enabled, new_conc, slug),
        )
        updated = conn.execute("SELECT * FROM agents WHERE slug = ?", (slug,)).fetchone()
    return _row_to_agent(updated)


def select_agent_for_capabilities(required_capabilities: list[str]) -> Optional[dict[str, Any]]:
    req_set = {c.lower() for c in required_capabilities}
    best: Optional[tuple[dict[str, Any], int]] = None
    for agent in list_agents():
        if not agent["enabled"]:
            continue
        score = sum(1 for cap in agent["capabilities"] if cap.lower() in req_set)
        if score > 0 and (best is None or score > best[1]):
            best = (agent, score)
    return best[0] if best else None


def build_execution_waves(tasks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_id = {t["id"]: t for t in tasks}
    remaining = [t["id"] for t in tasks]
    completed: set[str] = set()
    waves: list[dict[str, Any]] = []
    wave_index = 0

    while remaining:
        ready = []
        for tid in remaining:
            task = by_id[tid]
            deps = task.get("dependsOn") or []
            if all((dep in completed) or (dep not in by_id) for dep in deps):
                ready.append(tid)
        if not ready:
            raise AppError(
                422,
                "DAG_CYCLE_DETECTED",
                f"Dependency cycle detected among tasks: {', '.join(remaining)}",
            )
        waves.append({"waveIndex": wave_index, "taskIds": ready})
        ready_set = set(ready)
        remaining = [tid for tid in remaining if tid not in ready_set]
        completed.update(ready_set)
        wave_index += 1
    return waves


def validate_agent_output(
    summary: Optional[str],
    findings: Optional[list[dict[str, Any]]] = None,
) -> None:
    if not summary or len(summary.strip()) < 3:
        raise AppError(
            422,
            "RESULT_VALIDATION_FAILED",
            "Output summary must be at least 3 characters.",
        )
    for f in findings or []:
        cls = f.get("classification")
        sref = f.get("sourceRef")
        if not cls or cls not in ALLOWED_FINDING_CLASSIFICATIONS:
            raise AppError(
                422,
                "RESULT_VALIDATION_FAILED",
                "Finding classification must be Observed, Inferred, Unknown, or Verified.",
            )
        if not sref or not str(sref).strip():
            raise AppError(
                422,
                "RESULT_VALIDATION_FAILED",
                "Every finding must cite a sourceRef.",
            )


def _row_to_task(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "title": row["title"],
        "agentSlug": row["agent_slug"],
        "status": row["status"],
        "dependsOn": json.loads(row["depends_on_json"]),
        "attemptCount": row["attempt_count"],
        "maxAttempts": row["max_attempts"],
        "correlationId": row["correlation_id"],
        "outputSummary": row["output_summary"],
        "lastError": row["last_error"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def list_tasks(project_id: Optional[str] = None) -> list[dict[str, Any]]:
    with db.connection() as conn:
        if project_id:
            rows = conn.execute(
                "SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at DESC",
                (project_id,),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM tasks ORDER BY created_at DESC").fetchall()
    return [_row_to_task(r) for r in rows]


def create_task(
    *,
    project_id: str,
    title: str,
    agent_slug: Optional[str] = None,
    required_capabilities: Optional[list[str]] = None,
    depends_on: Optional[list[str]] = None,
    max_attempts: int = 3,
) -> dict[str, Any]:
    selected = agent_slug
    if not selected and required_capabilities:
        chosen = select_agent_for_capabilities(required_capabilities)
        selected = chosen["slug"] if chosen else None

    task_id = str(uuid.uuid4())
    corr_id = str(uuid.uuid4())
    now = utc_now_iso()
    status = "Assigned" if selected else "Pending"

    with db.connection() as conn:
        conn.execute(
            """
            INSERT INTO tasks (
                id, project_id, title, agent_slug, status, depends_on_json,
                attempt_count, max_attempts, correlation_id, output_summary,
                last_error, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, NULL, ?, ?)
            """,
            (
                task_id,
                project_id,
                title,
                selected,
                status,
                json.dumps(depends_on or []),
                max_attempts,
                corr_id,
                now,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
    return _row_to_task(row)


def transition_task(
    task_id: str,
    next_status: str,
    *,
    output_summary: Optional[str] = None,
    error: Optional[str] = None,
    findings: Optional[list[dict[str, Any]]] = None,
) -> dict[str, Any]:
    if next_status == "Completed":
        validate_agent_output(output_summary, findings)

    with db.connection() as conn:
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if not row:
            raise AppError(404, "NOT_FOUND", "Task not found.")
        cur_status = row["status"]
        if next_status not in VALID_TRANSITIONS.get(cur_status, []):
            raise AppError(
                409,
                "INVALID_TRANSITION",
                f'Cannot transition task from "{cur_status}" to "{next_status}".',
            )
        attempt_count = int(row["attempt_count"])
        max_attempts = int(row["max_attempts"])
        if next_status == "Running":
            if attempt_count >= max_attempts:
                raise AppError(
                    409,
                    "MAX_RETRIES_EXCEEDED",
                    f"Task exceeded max attempts ({max_attempts}).",
                )
            attempt_count += 1

        new_summary = output_summary if output_summary is not None else row["output_summary"]
        new_error = error if error is not None else row["last_error"]
        now = utc_now_iso()
        conn.execute(
            """
            UPDATE tasks
            SET status = ?, attempt_count = ?, output_summary = ?, last_error = ?, updated_at = ?
            WHERE id = ?
            """,
            (next_status, attempt_count, new_summary, new_error, now, task_id),
        )
        updated = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
    return _row_to_task(updated)


def _row_to_approval(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "gateCode": row["gate_code"],
        "actionDescription": row["action_description"],
        "reason": row["reason"],
        "riskLevel": row["risk_level"],
        "affectedResources": json.loads(row["affected_resources_json"]),
        "requestedBy": row["requested_by"],
        "status": row["status"],
        "decidedBy": row["decided_by"],
        "decisionNote": row["decision_note"],
        "decidedAt": row["decided_at"],
        "createdAt": row["created_at"],
    }


def list_approvals(project_id: Optional[str] = None) -> list[dict[str, Any]]:
    with db.connection() as conn:
        if project_id:
            rows = conn.execute(
                "SELECT * FROM approvals WHERE project_id = ? ORDER BY created_at DESC",
                (project_id,),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM approvals ORDER BY created_at DESC").fetchall()
    return [_row_to_approval(r) for r in rows]


def create_approval(
    *,
    project_id: str,
    gate_code: str,
    action_description: str,
    reason: str,
    risk_level: str,
    requested_by: str,
    affected_resources: Optional[list[str]] = None,
) -> dict[str, Any]:
    approval_id = str(uuid.uuid4())
    now = utc_now_iso()
    with db.connection() as conn:
        conn.execute(
            """
            INSERT INTO approvals (
                id, project_id, gate_code, action_description, reason, risk_level,
                affected_resources_json, requested_by, status, decided_by,
                decision_note, decided_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?)
            """,
            (
                approval_id,
                project_id,
                gate_code,
                action_description,
                reason,
                risk_level,
                json.dumps(affected_resources or []),
                requested_by,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM approvals WHERE id = ?", (approval_id,)).fetchone()
    return _row_to_approval(row)


def decide_approval(
    approval_id: str,
    *,
    decision: str,
    decided_by: str,
    note: Optional[str] = None,
) -> dict[str, Any]:
    with db.connection() as conn:
        row = conn.execute("SELECT * FROM approvals WHERE id = ?", (approval_id,)).fetchone()
        if not row:
            raise AppError(404, "NOT_FOUND", "Approval request not found.")
        if decided_by.strip().lower() == str(row["requested_by"]).strip().lower():
            raise AppError(
                403,
                "SELF_APPROVAL_FORBIDDEN",
                "An agent or requester cannot approve its own approval gate.",
            )
        now = utc_now_iso()
        conn.execute(
            """
            UPDATE approvals
            SET status = ?, decided_by = ?, decision_note = ?, decided_at = ?
            WHERE id = ?
            """,
            (decision, decided_by, note, now, approval_id),
        )
        updated = conn.execute("SELECT * FROM approvals WHERE id = ?", (approval_id,)).fetchone()
    return _row_to_approval(updated)
