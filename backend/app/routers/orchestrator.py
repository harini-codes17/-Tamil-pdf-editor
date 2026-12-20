from typing import Literal, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field

from ..security import get_optional_user, require_roles
from ..services.orchestrator_service import (
    build_execution_waves,
    create_approval,
    create_task,
    decide_approval,
    list_agents,
    list_approvals,
    list_tasks,
    select_agent_for_capabilities,
    transition_task,
    update_agent,
)

router = APIRouter(prefix="/api/v1", tags=["orchestrator"])


class PatchAgentRequest(BaseModel):
    enabled: Optional[bool] = None
    maxConcurrency: Optional[int] = Field(default=None, ge=1, le=8)


class PlanTaskInput(BaseModel):
    id: str = Field(..., min_length=1, max_length=100)
    title: str = Field(..., min_length=2, max_length=200)
    requiredCapabilities: list[str] = Field(default_factory=list)
    dependsOn: list[str] = Field(default_factory=list)


class PlanRequest(BaseModel):
    tasks: list[PlanTaskInput] = Field(..., min_length=1, max_length=100)


class CreateTaskRequest(BaseModel):
    projectId: str = Field(..., min_length=1, max_length=100)
    title: str = Field(..., min_length=2, max_length=200)
    agentSlug: Optional[str] = Field(default=None, min_length=1, max_length=100)
    requiredCapabilities: Optional[list[str]] = None
    dependsOn: Optional[list[str]] = None
    maxAttempts: int = Field(default=3, ge=1, le=5)


class FindingCheckItem(BaseModel):
    classification: Optional[str] = None
    sourceRef: Optional[str] = None


class TransitionTaskRequest(BaseModel):
    status: Literal[
        "Pending",
        "Assigned",
        "Running",
        "Waiting for approval",
        "Completed",
        "Failed",
        "Cancelled",
    ]
    outputSummary: Optional[str] = Field(default=None, max_length=4000)
    error: Optional[str] = Field(default=None, max_length=2000)
    findings: Optional[list[FindingCheckItem]] = None


class CreateApprovalRequest(BaseModel):
    projectId: str = Field(..., min_length=1, max_length=100)
    gateCode: str = Field(..., min_length=2, max_length=20)
    actionDescription: str = Field(..., min_length=5, max_length=1000)
    reason: str = Field(..., min_length=5, max_length=1000)
    riskLevel: Literal["low", "medium", "high", "critical"]
    affectedResources: Optional[list[str]] = None
    requestedBy: str = Field(..., min_length=1, max_length=100)


class DecideApprovalRequest(BaseModel):
    decision: Literal["approved", "rejected"]
    decidedBy: str = Field(..., min_length=2, max_length=100)
    note: Optional[str] = Field(default=None, max_length=1000)


@router.get("/agents")
def get_agents(_user: Optional[dict] = Depends(get_optional_user)):
    agents = list_agents()
    return {"count": len(agents), "agents": agents}


@router.patch("/agents/{slug}")
def patch_agent(
    slug: str,
    payload: PatchAgentRequest,
    _user: Optional[dict] = Depends(require_roles("admin")),
):
    updated = update_agent(slug, enabled=payload.enabled, max_concurrency=payload.maxConcurrency)
    return {"agent": updated}


@router.post("/tasks/plan")
def plan_tasks(
    payload: PlanRequest,
    _user: Optional[dict] = Depends(get_optional_user),
):
    raw_tasks = [t.model_dump() for t in payload.tasks]
    waves = build_execution_waves(raw_tasks)
    assignments = []
    for t in raw_tasks:
        selected = select_agent_for_capabilities(t.get("requiredCapabilities") or [])
        assignments.append({
            "taskId": t["id"],
            "title": t["title"],
            "selectedAgent": selected["slug"] if selected else None,
        })
    return {"waveCount": len(waves), "waves": waves, "assignments": assignments}


@router.get("/tasks")
def get_tasks(
    projectId: Optional[str] = Query(None),
    _user: Optional[dict] = Depends(get_optional_user),
):
    items = list_tasks(projectId)
    return {"count": len(items), "tasks": items}


@router.post("/tasks", status_code=201)
def post_task(
    payload: CreateTaskRequest,
    _user: Optional[dict] = Depends(get_optional_user),
):
    task = create_task(
        project_id=payload.projectId.strip(),
        title=payload.title.strip(),
        agent_slug=payload.agentSlug.strip() if payload.agentSlug else None,
        required_capabilities=payload.requiredCapabilities,
        depends_on=payload.dependsOn,
        max_attempts=payload.maxAttempts,
    )
    return {"task": task}


@router.post("/tasks/{task_id}/transition")
def post_task_transition(
    task_id: str,
    payload: TransitionTaskRequest,
    _user: Optional[dict] = Depends(get_optional_user),
):
    findings_raw = [f.model_dump() for f in payload.findings] if payload.findings is not None else None
    task = transition_task(
        task_id,
        payload.status,
        output_summary=payload.outputSummary,
        error=payload.error,
        findings=findings_raw,
    )
    return {"task": task}


@router.post("/tasks/{task_id}/cancel")
def post_task_cancel(
    task_id: str,
    _user: Optional[dict] = Depends(get_optional_user),
):
    task = transition_task(task_id, "Cancelled")
    return {"task": task}


@router.get("/approvals")
def get_approvals(
    projectId: Optional[str] = Query(None),
    _user: Optional[dict] = Depends(get_optional_user),
):
    items = list_approvals(projectId)
    return {"count": len(items), "approvals": items}


@router.post("/approvals", status_code=201)
def post_approval(
    payload: CreateApprovalRequest,
    _user: Optional[dict] = Depends(get_optional_user),
):
    approval = create_approval(
        project_id=payload.projectId.strip(),
        gate_code=payload.gateCode.strip(),
        action_description=payload.actionDescription.strip(),
        reason=payload.reason.strip(),
        risk_level=payload.riskLevel,
        affected_resources=payload.affectedResources,
        requested_by=payload.requestedBy.strip(),
    )
    return {"approval": approval}


@router.post("/approvals/{approval_id}/decision")
def post_approval_decision(
    approval_id: str,
    payload: DecideApprovalRequest,
    _user: Optional[dict] = Depends(require_roles("reviewer", "admin")),
):
    approval = decide_approval(
        approval_id,
        decision=payload.decision,
        decided_by=payload.decidedBy.strip(),
        note=payload.note,
    )
    return {"approval": approval}
