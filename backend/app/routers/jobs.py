from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, Response, UploadFile

from ..security import (
    AppError,
    content_disposition_header,
    get_optional_user,
    read_upload_pdf,
)
from ..services.jobs_service import (
    ALLOWED_JOB_OPERATIONS,
    create_job,
    delete_job,
    download_job,
    execute_job_sync,
    get_job,
    list_jobs,
)

router = APIRouter(prefix="/api/v1/jobs", tags=["jobs"])


@router.post("", status_code=202)
async def submit_job(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    operation: str = Form(...),
    pages: Optional[str] = Form(None),
    angle: Optional[int] = Form(None),
    pageOrder: Optional[str] = Form(None),
    plan_json: Optional[str] = Form(None),
    text: Optional[str] = Form(None),
    style_preset: Optional[str] = Form(None),
    ttlSeconds: Optional[int] = Form(None),
    password: Optional[str] = Form(None),
    user: Optional[dict] = Depends(get_optional_user),
):
    if operation not in ALLOWED_JOB_OPERATIONS:
        raise AppError(
            400,
            "INVALID_REQUEST_PARAMS",
            f"Unsupported operation '{operation}'. Allowed: {', '.join(ALLOWED_JOB_OPERATIONS)}.",
        )
    if ttlSeconds is not None and (ttlSeconds < 1 or ttlSeconds > 86400):
        raise AppError(400, "INVALID_REQUEST_PARAMS", "ttlSeconds must be between 1 and 86400.")

    data, safe_name = await read_upload_pdf(file)
    owner_id = user["id"] if user else None
    job = create_job(
        operation=operation,
        original_filename=safe_name,
        ttl_seconds=ttlSeconds,
        owner_user_id=owner_id,
    )
    background_tasks.add_task(
        execute_job_sync,
        job["id"],
        operation,
        data,
        safe_name,
        pages=pages,
        angle=angle,
        page_order=pageOrder,
        plan_json=plan_json,
        text=text,
        style_preset=style_preset,
        password=password,
    )
    return {"job": job}


@router.get("")
def get_all_jobs(_user: Optional[dict] = Depends(get_optional_user)):
    items = list_jobs()
    return {"count": len(items), "jobs": items}


@router.get("/{job_id}")
def get_single_job(job_id: str, _user: Optional[dict] = Depends(get_optional_user)):
    return {"job": get_job(job_id)}


@router.get("/{job_id}/download")
def download_job_output(job_id: str, _user: Optional[dict] = Depends(get_optional_user)):
    data, job = download_job(job_id)
    return Response(
        content=data,
        media_type=job["contentType"],
        headers={
            "Content-Disposition": content_disposition_header(job["outputFilename"], disposition="attachment"),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@router.delete("/{job_id}", status_code=204)
def remove_job(job_id: str, user: Optional[dict] = Depends(get_optional_user)):
    delete_job(job_id, actor_user=user)
    return Response(status_code=204)
