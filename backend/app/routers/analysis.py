from typing import Literal, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field, field_validator

from ..security import AppError, get_optional_user, require_roles
from ..services.analysis_service import (
    archive_project,
    create_evidence,
    create_finding,
    create_permission,
    create_project,
    decide_permission,
    generate_report,
    get_project_detail,
    list_audit_events,
    list_evidence,
    list_findings,
    list_projects,
    list_reports,
    update_finding,
    update_project,
)

router = APIRouter(prefix="/api/v1", tags=["analysis"])


class CreateProjectRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    targetUrl: str = Field(..., min_length=4, max_length=500)
    scopeSummary: str = Field(..., min_length=5, max_length=1000)
    objectives: str = Field(default="", max_length=2000)
    createdBy: str = Field(default="project-owner", min_length=1, max_length=100)

    @field_validator("targetUrl")
    @classmethod
    def check_url(cls, v: str) -> str:
        s = v.strip()
        if not (s.startswith("http://") or s.startswith("https://")):
            raise ValueError("targetUrl must start with http:// or https://")
        return s


class UpdateProjectRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    scopeSummary: Optional[str] = Field(default=None, min_length=5, max_length=1000)
    objectives: Optional[str] = Field(default=None, max_length=2000)
    status: Optional[Literal["draft", "active", "paused", "completed", "archived"]] = None


class CreatePermissionRequest(BaseModel):
    ownershipType: Literal["self_owned", "written_authorization"]
    declarationText: str = Field(..., min_length=10, max_length=2000)
    evidenceReference: str = Field(default="", max_length=500)
    allowedMethods: list[Literal["passive_docs", "manual_upload", "authorized_browser"]] = Field(
        default_factory=lambda: ["passive_docs"],
        min_length=1,
    )


class DecidePermissionRequest(BaseModel):
    decision: Literal["approved", "rejected"]
    reviewedBy: str = Field(..., min_length=2, max_length=100)


class CreateEvidenceRequest(BaseModel):
    projectId: str = Field(..., min_length=1, max_length=100)
    title: str = Field(..., min_length=2, max_length=200)
    category: Literal["markdown", "pdf", "image", "screenshot", "json", "openapi", "note"]
    sourceRef: str = Field(..., min_length=2, max_length=500)
    contentSummary: str = Field(default="", max_length=4000)
    submittedBy: str = Field(default="analyst", min_length=1, max_length=100)


class CreateFindingRequest(BaseModel):
    projectId: str = Field(..., min_length=1, max_length=100)
    evidenceId: Optional[str] = Field(default=None, max_length=100)
    category: str = Field(..., min_length=2, max_length=100)
    title: str = Field(..., min_length=2, max_length=200)
    description: str = Field(..., min_length=5, max_length=4000)
    sourceRef: str = Field(..., min_length=2, max_length=500)
    classification: str
    confidence: Literal["low", "medium", "high"] = "medium"
    agentId: Optional[str] = Field(default=None, max_length=100)


class UpdateFindingRequest(BaseModel):
    classification: Optional[Literal["Observed", "Inferred", "Unknown", "Verified"]] = None
    confidence: Optional[Literal["low", "medium", "high"]] = None
    verifiedBy: Optional[str] = Field(default=None, min_length=2, max_length=100)


class GenerateReportRequest(BaseModel):
    projectId: str = Field(..., min_length=1, max_length=100)
    title: Optional[str] = Field(default=None, min_length=2, max_length=200)
    reportType: str = Field(default="project-overview", min_length=2, max_length=100)
    format: Literal["markdown", "json"] = "markdown"
    generatedBy: str = Field(default="docs-agent", min_length=1, max_length=100)


@router.get("/projects")
def get_projects(_user: Optional[dict] = Depends(get_optional_user)):
    items = list_projects()
    return {"count": len(items), "projects": items}


@router.post("/projects", status_code=201)
def post_project(
    payload: CreateProjectRequest,
    _user: Optional[dict] = Depends(get_optional_user),
):
    project = create_project(
        name=payload.name.strip(),
        target_url=payload.targetUrl.strip(),
        scope_summary=payload.scopeSummary.strip(),
        objectives=payload.objectives.strip(),
        created_by=payload.createdBy.strip(),
    )
    return {"project": project}


@router.get("/projects/{project_id}")
def get_project(
    project_id: str,
    _user: Optional[dict] = Depends(get_optional_user),
):
    return get_project_detail(project_id)


@router.patch("/projects/{project_id}")
def patch_project(
    project_id: str,
    payload: UpdateProjectRequest,
    user: Optional[dict] = Depends(get_optional_user),
):
    actor = user["email"] if user else "api-caller"
    project = update_project(
        project_id,
        name=payload.name.strip() if payload.name else None,
        scope_summary=payload.scopeSummary.strip() if payload.scopeSummary else None,
        objectives=payload.objectives.strip() if payload.objectives is not None else None,
        status=payload.status,
        actor=actor,
    )
    return {"project": project}


@router.delete("/projects/{project_id}")
def delete_project(
    project_id: str,
    user: Optional[dict] = Depends(get_optional_user),
):
    actor = user["email"] if user else "api-caller"
    project = archive_project(project_id, actor=actor)
    return {"project": project}


@router.post("/projects/{project_id}/permissions", status_code=201)
def post_permission(
    project_id: str,
    payload: CreatePermissionRequest,
    _user: Optional[dict] = Depends(get_optional_user),
):
    perm = create_permission(
        project_id,
        ownership_type=payload.ownershipType,
        declaration_text=payload.declarationText.strip(),
        evidence_reference=payload.evidenceReference.strip(),
        allowed_methods=list(payload.allowedMethods),
    )
    return {"permission": perm}


@router.post("/projects/{project_id}/permissions/{perm_id}/decision")
def post_permission_decision(
    project_id: str,
    perm_id: str,
    payload: DecidePermissionRequest,
    _user: Optional[dict] = Depends(require_roles("reviewer", "admin")),
):
    perm = decide_permission(
        project_id,
        perm_id,
        decision=payload.decision,
        reviewed_by=payload.reviewedBy.strip(),
    )
    return {"permission": perm}


@router.get("/evidence")
def get_evidence(
    projectId: Optional[str] = Query(None),
    _user: Optional[dict] = Depends(get_optional_user),
):
    items = list_evidence(projectId)
    return {"count": len(items), "evidence": items}


@router.post("/evidence", status_code=201)
def post_evidence(
    payload: CreateEvidenceRequest,
    _user: Optional[dict] = Depends(get_optional_user),
):
    ev = create_evidence(
        project_id=payload.projectId,
        title=payload.title.strip(),
        category=payload.category,
        source_ref=payload.sourceRef.strip(),
        content_summary=payload.contentSummary.strip(),
        submitted_by=payload.submittedBy.strip(),
    )
    return {"evidence": ev}


@router.get("/findings")
def get_findings(
    projectId: Optional[str] = Query(None),
    _user: Optional[dict] = Depends(get_optional_user),
):
    items = list_findings(projectId)
    return {"count": len(items), "findings": items}


@router.post("/findings", status_code=201)
def post_finding(
    payload: CreateFindingRequest,
    _user: Optional[dict] = Depends(get_optional_user),
):
    finding = create_finding(
        project_id=payload.projectId,
        evidence_id=payload.evidenceId,
        category=payload.category.strip(),
        title=payload.title.strip(),
        description=payload.description.strip(),
        source_ref=payload.sourceRef.strip(),
        classification=payload.classification,
        confidence=payload.confidence,
        agent_id=payload.agentId,
    )
    return {"finding": finding}


@router.patch("/findings/{finding_id}")
def patch_finding(
    finding_id: str,
    payload: UpdateFindingRequest,
    user: Optional[dict] = Depends(get_optional_user),
):
    if payload.classification == "Verified" and user is not None:
        if user["role"] not in ("reviewer", "analyst", "admin"):
            raise AppError(403, "FORBIDDEN", "Insufficient permissions to verify findings.")
    finding = update_finding(
        finding_id,
        classification=payload.classification,
        confidence=payload.confidence,
        verified_by=payload.verifiedBy.strip() if payload.verifiedBy else None,
    )
    return {"finding": finding}


@router.get("/reports")
def get_reports(
    projectId: Optional[str] = Query(None),
    _user: Optional[dict] = Depends(get_optional_user),
):
    items = list_reports(projectId)
    return {"count": len(items), "reports": items}


@router.post("/reports/generate", status_code=201)
def post_report_generate(
    payload: GenerateReportRequest,
    _user: Optional[dict] = Depends(get_optional_user),
):
    rep = generate_report(
        project_id=payload.projectId,
        title=payload.title.strip() if payload.title else None,
        report_type=payload.reportType.strip(),
        fmt=payload.format,
        generated_by=payload.generatedBy.strip(),
    )
    return {"report": rep}


@router.get("/audit-events")
def get_audit_events(
    _user: Optional[dict] = Depends(require_roles("analyst", "reviewer", "admin")),
):
    total, events = list_audit_events(100)
    return {"count": total, "events": events}
