import json
import uuid
from typing import Any, Optional

from ..security import AppError
from ..storage import db, utc_now_iso


def _record_audit(
    conn,
    *,
    project_id: Optional[str],
    actor: str,
    action: str,
    target_type: str,
    target_id: str,
    outcome: str,
) -> None:
    conn.execute(
        """
        INSERT INTO audit_events (id, project_id, actor, action, target_type, target_id, outcome, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (str(uuid.uuid4()), project_id, actor, action, target_type, target_id, outcome, utc_now_iso()),
    )


def _row_to_project(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "targetUrl": row["target_url"],
        "scopeSummary": row["scope_summary"],
        "objectives": row["objectives"],
        "status": row["status"],
        "createdBy": row["created_by"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def _row_to_permission(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "ownershipType": row["ownership_type"],
        "declarationText": row["declaration_text"],
        "evidenceReference": row["evidence_reference"],
        "allowedMethods": json.loads(row["allowed_methods_json"]),
        "status": row["status"],
        "reviewedBy": row["reviewed_by"],
        "reviewedAt": row["reviewed_at"],
        "createdAt": row["created_at"],
    }


def _row_to_evidence(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "title": row["title"],
        "category": row["category"],
        "sourceRef": row["source_ref"],
        "contentSummary": row["content_summary"],
        "submittedBy": row["submitted_by"],
        "observedAt": row["observed_at"],
        "version": row["version"],
    }


def _row_to_finding(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "evidenceId": row["evidence_id"],
        "category": row["category"],
        "title": row["title"],
        "description": row["description"],
        "sourceRef": row["source_ref"],
        "classification": row["classification"],
        "confidence": row["confidence"],
        "agentId": row["agent_id"],
        "verifiedBy": row["verified_by"],
        "verifiedAt": row["verified_at"],
        "createdAt": row["created_at"],
    }


def _row_to_report(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "title": row["title"],
        "reportType": row["report_type"],
        "format": row["format"],
        "content": row["content"],
        "evidenceIds": json.loads(row["evidence_ids_json"]),
        "generatedBy": row["generated_by"],
        "createdAt": row["created_at"],
    }


def _row_to_audit(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "actor": row["actor"],
        "action": row["action"],
        "targetType": row["target_type"],
        "targetId": row["target_id"],
        "outcome": row["outcome"],
        "createdAt": row["created_at"],
    }


def _has_approved_permission(conn, project_id: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM project_permissions WHERE project_id = ? AND status = 'approved' LIMIT 1",
        (project_id,),
    ).fetchone()
    return row is not None


def list_projects() -> list[dict[str, Any]]:
    with db.connection() as conn:
        rows = conn.execute("SELECT * FROM projects ORDER BY created_at DESC").fetchall()
        out = []
        for r in rows:
            pid = r["id"]
            ev_count = conn.execute(
                "SELECT COUNT(*) AS c FROM evidence WHERE project_id = ?", (pid,)
            ).fetchone()["c"]
            fn_count = conn.execute(
                "SELECT COUNT(*) AS c FROM findings WHERE project_id = ?", (pid,)
            ).fetchone()["c"]
            item = _row_to_project(r)
            item["permissionApproved"] = _has_approved_permission(conn, pid)
            item["evidenceCount"] = ev_count
            item["findingCount"] = fn_count
            out.append(item)
        return out


def create_project(
    *,
    name: str,
    target_url: str,
    scope_summary: str,
    objectives: str = "",
    created_by: str = "project-owner",
) -> dict[str, Any]:
    pid = str(uuid.uuid4())
    now = utc_now_iso()
    with db.connection() as conn:
        conn.execute(
            """
            INSERT INTO projects (id, name, target_url, scope_summary, objectives, status, created_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?)
            """,
            (pid, name, target_url, scope_summary, objectives, created_by, now, now),
        )
        _record_audit(
            conn,
            project_id=pid,
            actor=created_by,
            action="project.created",
            target_type="project",
            target_id=pid,
            outcome="succeeded",
        )
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (pid,)).fetchone()
    return _row_to_project(row)


def get_project_detail(project_id: str) -> dict[str, Any]:
    with db.connection() as conn:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise AppError(404, "NOT_FOUND", "Project not found.")
        perms = conn.execute(
            "SELECT * FROM project_permissions WHERE project_id = ? ORDER BY created_at DESC",
            (project_id,),
        ).fetchall()
        return {
            "project": _row_to_project(row),
            "permissions": [_row_to_permission(p) for p in perms],
            "permissionApproved": _has_approved_permission(conn, project_id),
        }


def update_project(
    project_id: str,
    *,
    name: Optional[str] = None,
    scope_summary: Optional[str] = None,
    objectives: Optional[str] = None,
    status: Optional[str] = None,
    actor: str = "api-caller",
) -> dict[str, Any]:
    with db.connection() as conn:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise AppError(404, "NOT_FOUND", "Project not found.")
        if status == "active" and not _has_approved_permission(conn, project_id):
            _record_audit(
                conn,
                project_id=project_id,
                actor=actor,
                action="project.activate_blocked",
                target_type="project",
                target_id=project_id,
                outcome="denied",
            )
            raise AppError(
                403,
                "AUTHORIZATION_REQUIRED",
                "Project cannot become active without an approved authorization declaration.",
            )
        now = utc_now_iso()
        conn.execute(
            """
            UPDATE projects
            SET name = ?, scope_summary = ?, objectives = ?, status = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                name if name is not None else row["name"],
                scope_summary if scope_summary is not None else row["scope_summary"],
                objectives if objectives is not None else row["objectives"],
                status if status is not None else row["status"],
                now,
                project_id,
            ),
        )
        _record_audit(
            conn,
            project_id=project_id,
            actor=actor,
            action="project.updated",
            target_type="project",
            target_id=project_id,
            outcome="succeeded",
        )
        updated = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    return _row_to_project(updated)


def archive_project(project_id: str, actor: str = "api-caller") -> dict[str, Any]:
    with db.connection() as conn:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise AppError(404, "NOT_FOUND", "Project not found.")
        now = utc_now_iso()
        conn.execute(
            "UPDATE projects SET status = 'archived', updated_at = ? WHERE id = ?",
            (now, project_id),
        )
        _record_audit(
            conn,
            project_id=project_id,
            actor=actor,
            action="project.archived",
            target_type="project",
            target_id=project_id,
            outcome="succeeded",
        )
        updated = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    return _row_to_project(updated)


def create_permission(
    project_id: str,
    *,
    ownership_type: str,
    declaration_text: str,
    evidence_reference: str = "",
    allowed_methods: Optional[list[str]] = None,
) -> dict[str, Any]:
    with db.connection() as conn:
        proj = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not proj:
            raise AppError(404, "NOT_FOUND", "Project not found.")
        perm_id = str(uuid.uuid4())
        now = utc_now_iso()
        methods = allowed_methods or ["passive_docs"]
        conn.execute(
            """
            INSERT INTO project_permissions (
                id, project_id, ownership_type, declaration_text, evidence_reference,
                allowed_methods_json, status, reviewed_by, reviewed_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?)
            """,
            (perm_id, project_id, ownership_type, declaration_text, evidence_reference, json.dumps(methods), now),
        )
        _record_audit(
            conn,
            project_id=project_id,
            actor=proj["created_by"],
            action="permission.submitted",
            target_type="project_permission",
            target_id=perm_id,
            outcome="succeeded",
        )
        row = conn.execute("SELECT * FROM project_permissions WHERE id = ?", (perm_id,)).fetchone()
    return _row_to_permission(row)


def decide_permission(
    project_id: str,
    perm_id: str,
    *,
    decision: str,
    reviewed_by: str,
) -> dict[str, Any]:
    with db.connection() as conn:
        row = conn.execute(
            "SELECT * FROM project_permissions WHERE id = ? AND project_id = ?",
            (perm_id, project_id),
        ).fetchone()
        if not row:
            raise AppError(404, "NOT_FOUND", "Authorization declaration not found.")
        now = utc_now_iso()
        conn.execute(
            """
            UPDATE project_permissions
            SET status = ?, reviewed_by = ?, reviewed_at = ?
            WHERE id = ?
            """,
            (decision, reviewed_by, now, perm_id),
        )
        _record_audit(
            conn,
            project_id=project_id,
            actor=reviewed_by,
            action=f"permission.{decision}",
            target_type="project_permission",
            target_id=perm_id,
            outcome="allowed" if decision == "approved" else "denied",
        )
        updated = conn.execute("SELECT * FROM project_permissions WHERE id = ?", (perm_id,)).fetchone()
    return _row_to_permission(updated)


def list_evidence(project_id: Optional[str] = None) -> list[dict[str, Any]]:
    with db.connection() as conn:
        if project_id:
            rows = conn.execute(
                "SELECT * FROM evidence WHERE project_id = ? ORDER BY observed_at DESC", (project_id,)
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM evidence ORDER BY observed_at DESC").fetchall()
    return [_row_to_evidence(r) for r in rows]


def create_evidence(
    *,
    project_id: str,
    title: str,
    category: str,
    source_ref: str,
    content_summary: str = "",
    submitted_by: str = "analyst",
) -> dict[str, Any]:
    with db.connection() as conn:
        if not conn.execute("SELECT 1 FROM projects WHERE id = ?", (project_id,)).fetchone():
            raise AppError(404, "NOT_FOUND", "Referenced project not found.")
        eid = str(uuid.uuid4())
        now = utc_now_iso()
        conn.execute(
            """
            INSERT INTO evidence (
                id, project_id, title, category, source_ref, content_summary, submitted_by, observed_at, version
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
            """,
            (eid, project_id, title, category, source_ref, content_summary, submitted_by, now),
        )
        _record_audit(
            conn,
            project_id=project_id,
            actor=submitted_by,
            action="evidence.created",
            target_type="evidence",
            target_id=eid,
            outcome="succeeded",
        )
        row = conn.execute("SELECT * FROM evidence WHERE id = ?", (eid,)).fetchone()
    return _row_to_evidence(row)


def list_findings(project_id: Optional[str] = None) -> list[dict[str, Any]]:
    with db.connection() as conn:
        if project_id:
            rows = conn.execute(
                "SELECT * FROM findings WHERE project_id = ? ORDER BY created_at DESC", (project_id,)
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM findings ORDER BY created_at DESC").fetchall()
    return [_row_to_finding(r) for r in rows]


def create_finding(
    *,
    project_id: str,
    evidence_id: Optional[str],
    category: str,
    title: str,
    description: str,
    source_ref: str,
    classification: str,
    confidence: str = "medium",
    agent_id: Optional[str] = None,
) -> dict[str, Any]:
    if classification not in ("Observed", "Inferred", "Unknown"):
        raise AppError(
            400,
            "INVALID_REQUEST_PARAMS",
            "Invalid finding classification. Use Observed, Inferred, or Unknown on creation.",
        )
    with db.connection() as conn:
        if not conn.execute("SELECT 1 FROM projects WHERE id = ?", (project_id,)).fetchone():
            raise AppError(404, "NOT_FOUND", "Referenced project not found.")
        if evidence_id and not conn.execute("SELECT 1 FROM evidence WHERE id = ?", (evidence_id,)).fetchone():
            raise AppError(404, "NOT_FOUND", "Referenced evidence not found.")
        fid = str(uuid.uuid4())
        now = utc_now_iso()
        conn.execute(
            """
            INSERT INTO findings (
                id, project_id, evidence_id, category, title, description, source_ref,
                classification, confidence, agent_id, verified_by, verified_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)
            """,
            (
                fid,
                project_id,
                evidence_id,
                category,
                title,
                description,
                source_ref,
                classification,
                confidence,
                agent_id,
                now,
            ),
        )
        _record_audit(
            conn,
            project_id=project_id,
            actor=agent_id or "analyst",
            action="finding.created",
            target_type="finding",
            target_id=fid,
            outcome="succeeded",
        )
        row = conn.execute("SELECT * FROM findings WHERE id = ?", (fid,)).fetchone()
    return _row_to_finding(row)


def update_finding(
    finding_id: str,
    *,
    classification: Optional[str] = None,
    confidence: Optional[str] = None,
    verified_by: Optional[str] = None,
) -> dict[str, Any]:
    if classification == "Verified" and (not verified_by or len(verified_by.strip()) < 2):
        raise AppError(
            400,
            "VERIFIER_REQUIRED",
            "Promoting a finding to Verified requires verifiedBy reviewer identity.",
        )
    with db.connection() as conn:
        row = conn.execute("SELECT * FROM findings WHERE id = ?", (finding_id,)).fetchone()
        if not row:
            raise AppError(404, "NOT_FOUND", "Finding not found.")
        new_cls = classification if classification is not None else row["classification"]
        new_conf = confidence if confidence is not None else row["confidence"]
        new_vby = verified_by if classification == "Verified" else row["verified_by"]
        new_vat = utc_now_iso() if classification == "Verified" else row["verified_at"]
        conn.execute(
            """
            UPDATE findings
            SET classification = ?, confidence = ?, verified_by = ?, verified_at = ?
            WHERE id = ?
            """,
            (new_cls, new_conf, new_vby, new_vat, finding_id),
        )
        _record_audit(
            conn,
            project_id=row["project_id"],
            actor=verified_by or "reviewer",
            action="finding.updated",
            target_type="finding",
            target_id=finding_id,
            outcome="succeeded",
        )
        updated = conn.execute("SELECT * FROM findings WHERE id = ?", (finding_id,)).fetchone()
    return _row_to_finding(updated)


def list_reports(project_id: Optional[str] = None) -> list[dict[str, Any]]:
    with db.connection() as conn:
        if project_id:
            rows = conn.execute(
                "SELECT * FROM reports WHERE project_id = ? ORDER BY created_at DESC", (project_id,)
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM reports ORDER BY created_at DESC").fetchall()
    return [_row_to_report(r) for r in rows]


def generate_report(
    *,
    project_id: str,
    title: Optional[str] = None,
    report_type: str = "project-overview",
    fmt: str = "markdown",
    generated_by: str = "docs-agent",
) -> dict[str, Any]:
    with db.connection() as conn:
        proj_row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not proj_row:
            raise AppError(404, "NOT_FOUND", "Project not found.")
        project = _row_to_project(proj_row)
        ev_rows = conn.execute("SELECT * FROM evidence WHERE project_id = ?", (project_id,)).fetchall()
        fn_rows = conn.execute("SELECT * FROM findings WHERE project_id = ?", (project_id,)).fetchall()
        proj_evidence = [_row_to_evidence(e) for e in ev_rows]
        proj_findings = [_row_to_finding(f) for f in fn_rows]
        evidence_ids = [e["id"] for e in proj_evidence]
        rep_title = title or f"{project['name']} — Technical Analysis Report"

        if fmt == "json":
            content = json.dumps(
                {
                    "project": project,
                    "evidenceCount": len(proj_evidence),
                    "findings": proj_findings,
                    "evidenceIds": evidence_ids,
                },
                indent=2,
            )
        else:
            lines = [
                f"# {rep_title}",
                "",
                f"- **Target URL:** {project['targetUrl']}",
                f"- **Status:** {project['status']}",
                f"- **Authorization Approved:** {'Yes' if _has_approved_permission(conn, project_id) else 'No'}",
                f"- **Evidence Items:** {len(proj_evidence)}",
                f"- **Findings:** {len(proj_findings)}",
                "",
                "## Findings",
            ]
            if not proj_findings:
                lines.append("_No findings recorded yet._")
            else:
                for f in proj_findings:
                    lines.append(
                        f"- **[{f['classification']}] {f['title']}** ({f['category']}, confidence: {f['confidence']}) — {f['description']} *(source: {f['sourceRef']})*"
                    )
            content = "\n".join(lines)

        rid = str(uuid.uuid4())
        now = utc_now_iso()
        conn.execute(
            """
            INSERT INTO reports (
                id, project_id, title, report_type, format, content, evidence_ids_json, generated_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (rid, project_id, rep_title, report_type, fmt, content, json.dumps(evidence_ids), generated_by, now),
        )
        _record_audit(
            conn,
            project_id=project_id,
            actor=generated_by,
            action="report.generated",
            target_type="report",
            target_id=rid,
            outcome="succeeded",
        )
        rep_row = conn.execute("SELECT * FROM reports WHERE id = ?", (rid,)).fetchone()
    return _row_to_report(rep_row)


def list_audit_events(limit: int = 100) -> tuple[int, list[dict[str, Any]]]:
    with db.connection() as conn:
        total = conn.execute("SELECT COUNT(*) AS c FROM audit_events").fetchone()["c"]
        rows = conn.execute(
            "SELECT * FROM audit_events ORDER BY seq DESC LIMIT ?",
            (max(1, min(500, limit)),),
        ).fetchall()
    return total, [_row_to_audit(r) for r in rows]
