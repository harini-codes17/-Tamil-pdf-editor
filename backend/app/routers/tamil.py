import json
from typing import Optional

import anyio
from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, Response, UploadFile

from ..security import (
    AppError,
    content_disposition_header,
    get_optional_user,
    read_upload_pdf,
    sanitize_filename,
)
from ..services.tamil_converter_service import (
    DOCX_MEDIA_TYPE,
    convert_tamil_sync,
    create_tamil_job,
    download_tamil_job,
    get_tamil_job,
    run_tamil_job_sync,
)
from ..services.tamil_validator import validate_tamil_pdf

router = APIRouter(tags=["tamil"])


def _docx_filename(original_name: str) -> str:
    safe = sanitize_filename(original_name, default="document.pdf")
    base = safe.rsplit(".", 1)[0] if "." in safe else safe
    return f"{base}_tamil.docx"


@router.post("/api/v1/tamil/validate")
@router.post("/api/v1/pdf/validate-tamil")
async def validate_tamil(
    file: UploadFile = File(...),
    password: Optional[str] = Form(None),
):
    data, safe_name = await read_upload_pdf(file)
    report = await anyio.to_thread.run_sync(
        lambda: validate_tamil_pdf(data, safe_name, password=password)
    )
    return {
        "filename": safe_name,
        "sizeBytes": len(data),
        "report": report,
    }


@router.post("/api/v1/tamil-pdf-to-word/convert")
@router.post("/api/tamil-pdf-to-word/convert")
async def convert_tamil_pdf(
    file: UploadFile = File(...),
    password: Optional[str] = Form(None),
    page_range: Optional[str] = Form(None),
    style_preset: str = Form("book_qa"),
    include_page_borders: bool = Form(True),
    clean_ocr_artifacts: bool = Form(True),
    ocr_fallback: bool = Form(False),
    strict_unicode: bool = Form(False),
    word_boxes_json: Optional[str] = Form(None),
):
    data, safe_name = await read_upload_pdf(file)
    docx_bytes, stats = await anyio.to_thread.run_sync(
        lambda: convert_tamil_sync(
            data,
            filename=safe_name,
            password=password,
            page_range=page_range,
            style_preset=style_preset,
            include_page_borders=include_page_borders,
            clean_ocr_artifacts=clean_ocr_artifacts,
            ocr_fallback=ocr_fallback,
            strict_unicode=strict_unicode,
            word_boxes_json=word_boxes_json,
        )
    )
    out_name = _docx_filename(safe_name)
    return Response(
        content=docx_bytes,
        media_type=DOCX_MEDIA_TYPE,
        headers={
            "Content-Disposition": content_disposition_header(out_name, disposition="attachment"),
            "X-Tamil-Conversion-Stats": json.dumps(stats, ensure_ascii=True),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@router.post("/api/v1/tamil-pdf-to-word/jobs", status_code=202)
@router.post("/api/tamil-pdf-to-word/jobs", status_code=202)
async def create_tamil_conversion_job(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    password: Optional[str] = Form(None),
    page_range: Optional[str] = Form(None),
    style_preset: str = Form("book_qa"),
    include_page_borders: bool = Form(True),
    clean_ocr_artifacts: bool = Form(True),
    ocr_fallback: bool = Form(False),
    strict_unicode: bool = Form(False),
    word_boxes_json: Optional[str] = Form(None),
    ttlSeconds: Optional[int] = Form(None),
    user: Optional[dict] = Depends(get_optional_user),
):
    if ttlSeconds is not None and (ttlSeconds < 1 or ttlSeconds > 86400):
        raise AppError(400, "INVALID_REQUEST_PARAMS", "ttlSeconds must be between 1 and 86400.")
    data, safe_name = await read_upload_pdf(file)
    owner_id = user["id"] if user else None
    job = create_tamil_job(safe_name, ttl_seconds=ttlSeconds, owner_user_id=owner_id)
    background_tasks.add_task(
        run_tamil_job_sync,
        job["id"],
        data,
        filename=safe_name,
        password=password,
        page_range=page_range,
        style_preset=style_preset,
        include_page_borders=include_page_borders,
        clean_ocr_artifacts=clean_ocr_artifacts,
        ocr_fallback=ocr_fallback,
        strict_unicode=strict_unicode,
        word_boxes_json=word_boxes_json,
    )
    return {"job": job}


@router.get("/api/v1/tamil-pdf-to-word/jobs/{job_id}")
@router.get("/api/tamil-pdf-to-word/jobs/{job_id}")
def get_tamil_conversion_job(job_id: str, _user: Optional[dict] = Depends(get_optional_user)):
    return {"job": get_tamil_job(job_id)}


@router.get("/api/v1/tamil-pdf-to-word/jobs/{job_id}/download")
@router.get("/api/tamil-pdf-to-word/jobs/{job_id}/download")
def download_tamil_conversion_job(job_id: str, _user: Optional[dict] = Depends(get_optional_user)):
    data, job = download_tamil_job(job_id)
    return Response(
        content=data,
        media_type=job["contentType"],
        headers={
            "Content-Disposition": content_disposition_header(job["outputFilename"], disposition="attachment"),
            "X-Tamil-Conversion-Stats": json.dumps(job["stats"] or {}, ensure_ascii=True),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )
