import base64
import io
import json
import zipfile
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
    TXT_MEDIA_TYPE,
    analyze_tamil_document_sync,
    convert_tamil_dual_sync,
    convert_tamil_sync,
    create_tamil_job,
    download_tamil_job,
    export_tamil_docx_sync,
    export_tamil_txt_sync,
    get_tamil_dataset_summary,
    get_tamil_job,
    run_tamil_job_sync,
    validate_analysis_mode,
    validate_dpi,
    validate_style_preset,
)
from ..services.tamil_validator import validate_tamil_pdf

router = APIRouter(tags=["tamil"])


def _docx_filename(original_name: str) -> str:
    safe = sanitize_filename(original_name, default="document.pdf")
    base = safe.rsplit(".", 1)[0] if "." in safe else safe
    return f"{base}_tamil.docx"


def _txt_filename(original_name: str) -> str:
    safe = sanitize_filename(original_name, default="document.pdf")
    base = safe.rsplit(".", 1)[0] if "." in safe else safe
    return f"{base}_tamil.txt"


@router.get("/api/v1/tamil/dataset")
def get_tamil_dataset(include_entries: bool = False):
    return get_tamil_dataset_summary(include_entries=include_entries)


@router.post("/api/v1/tamil/analyze")
async def analyze_tamil_endpoint(
    file: UploadFile = File(...),
    password: Optional[str] = Form(None),
    page_range: Optional[str] = Form(None),
    analysis_mode: str = Form("auto"),
    decode_legacy_fonts: bool = Form(True),
    clean_ocr_artifacts: bool = Form(True),
    include_characters: bool = Form(True),
    include_page_images: bool = Form(True),
    dpi: int = Form(150),
):
    eff_mode = validate_analysis_mode(analysis_mode)
    eff_dpi = validate_dpi(dpi)
    data, safe_name = await read_upload_pdf(file)
    return await anyio.to_thread.run_sync(
        lambda: analyze_tamil_document_sync(
            data,
            filename=safe_name,
            password=password,
            page_range=page_range,
            analysis_mode=eff_mode,
            decode_legacy_fonts=decode_legacy_fonts,
            clean_ocr_artifacts=clean_ocr_artifacts,
            include_characters=include_characters,
            include_page_images=include_page_images,
            dpi=eff_dpi,
        )
    )


@router.post("/api/v1/tamil/export/txt")
async def export_tamil_txt_endpoint(
    file: UploadFile = File(...),
    password: Optional[str] = Form(None),
    page_range: Optional[str] = Form(None),
    analysis_mode: str = Form("auto"),
    decode_legacy_fonts: bool = Form(True),
    clean_ocr_artifacts: bool = Form(True),
):
    eff_mode = validate_analysis_mode(analysis_mode)
    data, safe_name = await read_upload_pdf(file)
    txt_bytes, stats = await anyio.to_thread.run_sync(
        lambda: export_tamil_txt_sync(
            data,
            filename=safe_name,
            password=password,
            page_range=page_range,
            analysis_mode=eff_mode,
            decode_legacy_fonts=decode_legacy_fonts,
            clean_ocr_artifacts=clean_ocr_artifacts,
        )
    )
    out_name = _txt_filename(safe_name)
    return Response(
        content=txt_bytes,
        media_type=TXT_MEDIA_TYPE,
        headers={
            "Content-Disposition": content_disposition_header(out_name, disposition="attachment"),
            "X-Tamil-Conversion-Stats": json.dumps(stats, ensure_ascii=True),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@router.post("/api/v1/tamil/export/docx")
async def export_tamil_docx_endpoint(
    file: UploadFile = File(...),
    password: Optional[str] = Form(None),
    page_range: Optional[str] = Form(None),
    analysis_mode: str = Form("auto"),
    style_preset: str = Form("preserve_template"),
    include_page_borders: bool = Form(False),
    decode_legacy_fonts: bool = Form(True),
    clean_ocr_artifacts: bool = Form(True),
):
    eff_mode = validate_analysis_mode(analysis_mode)
    eff_preset = validate_style_preset(style_preset)
    data, safe_name = await read_upload_pdf(file)
    docx_bytes, stats = await anyio.to_thread.run_sync(
        lambda: export_tamil_docx_sync(
            data,
            filename=safe_name,
            password=password,
            page_range=page_range,
            analysis_mode=eff_mode,
            style_preset=eff_preset,
            include_page_borders=include_page_borders,
            decode_legacy_fonts=decode_legacy_fonts,
            clean_ocr_artifacts=clean_ocr_artifacts,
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
    decode_legacy_fonts: Optional[bool] = Form(None),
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
            decode_legacy_fonts=decode_legacy_fonts,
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


@router.post("/api/v1/tamil-pdf-to-word/convert-dual")
@router.post("/api/tamil-pdf-to-word/convert-dual")
async def convert_tamil_pdf_dual_endpoint(
    file: UploadFile = File(...),
    password: Optional[str] = Form(None),
    page_range: Optional[str] = Form(None),
    style_preset: str = Form("preserve_template"),
    include_page_borders: bool = Form(False),
    clean_ocr_artifacts: bool = Form(True),
    decode_legacy_fonts: bool = Form(True),
    word_boxes_json: Optional[str] = Form(None),
    output_format: str = Form("json"),
):
    fmt = (output_format or "json").strip().lower()
    if fmt not in ("json", "zip"):
        raise AppError(400, "INVALID_REQUEST_PARAMS", "output_format must be 'json' or 'zip'.")

    data, safe_name = await read_upload_pdf(file)
    base = safe_name.rsplit(".", 1)[0] if "." in safe_name else safe_name
    pdf_filename = f"{base}_editable.pdf"
    docx_filename = f"{base}_tamil.docx"

    editable_pdf_bytes, docx_bytes, stats = await anyio.to_thread.run_sync(
        lambda: convert_tamil_dual_sync(
            data,
            filename=safe_name,
            password=password,
            page_range=page_range,
            style_preset=style_preset,
            include_page_borders=include_page_borders,
            clean_ocr_artifacts=clean_ocr_artifacts,
            decode_legacy_fonts=decode_legacy_fonts,
            word_boxes_json=word_boxes_json,
        )
    )

    if fmt == "zip":
        zbuf = io.BytesIO()
        with zipfile.ZipFile(zbuf, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr(pdf_filename, editable_pdf_bytes)
            zf.writestr(docx_filename, docx_bytes)
        zip_bytes = zbuf.getvalue()
        return Response(
            content=zip_bytes,
            media_type="application/zip",
            headers={
                "Content-Disposition": content_disposition_header(f"{base}_dual.zip", disposition="attachment"),
                "X-Tamil-Conversion-Stats": json.dumps(stats, ensure_ascii=True),
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "no-store",
            },
        )

    return {
        "pdfFilename": pdf_filename,
        "docxFilename": docx_filename,
        "pdfSizeBytes": len(editable_pdf_bytes),
        "docxSizeBytes": len(docx_bytes),
        "pdfBase64": base64.b64encode(editable_pdf_bytes).decode("ascii"),
        "docxBase64": base64.b64encode(docx_bytes).decode("ascii"),
        "stats": stats,
    }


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
    decode_legacy_fonts: Optional[bool] = Form(None),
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
        decode_legacy_fonts=decode_legacy_fonts,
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
