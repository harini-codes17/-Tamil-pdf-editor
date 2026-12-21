import base64
import hashlib
import io
import json
import zipfile
from typing import Optional

import anyio
from fastapi import APIRouter, File, Form, Query, UploadFile
from fastapi.responses import Response
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel

from tamil_pdf_to_word.converter import convert_tamil_pdf_to_docx
from ..security import AppError, content_disposition_header, read_upload_image, read_upload_pdf, sanitize_filename
from ..services.pdf_core import inspect_document, render_page_png, search_document
from ..services.pdf_editor import commit_editor_operations
from ..services.pdf_organize import apply_image_filter
from ..services.tamil_converter_service import DOCX_MEDIA_TYPE
from ..storage import store

router = APIRouter(prefix="/api/v1", tags=["documents"])


def _file_response(
    data: bytes,
    media_type: str,
    filename: str,
    extra_headers: Optional[dict] = None,
    disposition: str = "attachment",
) -> Response:
    headers = {
        "Content-Disposition": content_disposition_header(filename, disposition=disposition),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
    }
    if extra_headers:
        for k, v in extra_headers.items():
            headers[k] = str(v)
    return Response(content=data, media_type=media_type, headers=headers)


@router.post("/documents/upload")
async def upload_document(
    file: UploadFile = File(...),
    password: Optional[str] = Form(None),
    include_text_blocks: bool = Form(True),
):
    data, filename = await read_upload_pdf(file)
    info = await anyio.to_thread.run_sync(
        lambda: inspect_document(data, filename, password=password, include_text_blocks=include_text_blocks)
    )
    meta = store.create(data, filename, password=password)
    info["doc_id"] = meta["doc_id"]
    return info


@router.get("/documents/{doc_id}/info")
async def get_document_info(doc_id: str, include_text_blocks: bool = Query(True)):
    meta = store.get_meta(doc_id)
    data = store.get_pdf_bytes(doc_id)
    if not meta or data is None:
        raise AppError(404, "DOCUMENT_NOT_FOUND", "Document session not found or expired.")
    info = await anyio.to_thread.run_sync(
        lambda: inspect_document(
            data, meta["filename"], password=meta.get("password") or None, include_text_blocks=include_text_blocks
        )
    )
    info["doc_id"] = doc_id
    return info


@router.get("/documents/{doc_id}/file")
def get_document_file(doc_id: str):
    meta = store.get_meta(doc_id)
    data = store.get_pdf_bytes(doc_id)
    if not meta or data is None:
        raise AppError(404, "DOCUMENT_NOT_FOUND", "Document session not found or expired.")
    return _file_response(data, "application/pdf", meta["filename"], disposition="inline")


@router.get("/documents/{doc_id}/page/{page_num}/render")
async def render_page(doc_id: str, page_num: int, dpi: int = Query(144, ge=36, le=300)):
    meta = store.get_meta(doc_id)
    data = store.get_pdf_bytes(doc_id)
    if not meta or data is None:
        raise AppError(404, "DOCUMENT_NOT_FOUND", "Document session not found or expired.")
    png = await anyio.to_thread.run_sync(
        lambda: render_page_png(data, page_num, dpi=dpi, password=meta.get("password") or None)
    )
    return Response(content=png, media_type="image/png", headers={"X-Content-Type-Options": "nosniff"})


@router.get("/documents/{doc_id}/search")
async def search_doc(doc_id: str, q: str = Query(...), match_case: bool = Query(False)):
    meta = store.get_meta(doc_id)
    data = store.get_pdf_bytes(doc_id)
    if not meta or data is None:
        raise AppError(404, "DOCUMENT_NOT_FOUND", "Document session not found or expired.")
    matches = await anyio.to_thread.run_sync(
        lambda: search_document(data, q, match_case=match_case, password=meta.get("password") or None)
    )
    return {"query": q, "count": len(matches), "matches": matches}


@router.delete("/documents/{doc_id}")
def delete_document(doc_id: str):
    removed = store.delete(doc_id)
    return {"deleted": removed, "doc_id": doc_id}


class CommitRequest(BaseModel):
    operations: list[dict] = []
    bookmarks: Optional[list[dict]] = None
    metadata: Optional[dict] = None
    download: bool = False
    save_in_place: bool = True
    output_filename: Optional[str] = None
    auto_convert_word: bool = True
    format: str = "zip"
    style_preset: str = "preserve_template"


@router.post("/editor/{doc_id}/commit")
async def commit_edits(doc_id: str, req: CommitRequest):
    meta = store.get_meta(doc_id)
    data = store.get_pdf_bytes(doc_id)
    if not meta or data is None:
        raise AppError(404, "DOCUMENT_NOT_FOUND", "Document session not found or expired.")
    out_bytes, stats = await anyio.to_thread.run_sync(
        lambda: commit_editor_operations(
            data,
            req.operations,
            bookmarks=req.bookmarks,
            metadata=req.metadata,
            password=meta.get("password") or None,
        )
    )
    out_name = sanitize_filename(req.output_filename or meta["filename"], ext=".pdf")
    if req.save_in_place:
        store.update_pdf(doc_id, out_bytes, filename=out_name)
    if req.download:
        return _file_response(
            out_bytes,
            "application/pdf",
            out_name,
            {"X-Editor-Stats": json.dumps(stats)},
        )

    def _inspect_and_convert() -> tuple[dict, Optional[bytes], Optional[dict]]:
        doc_info = inspect_document(out_bytes, out_name, password=None)
        if not req.auto_convert_word:
            return doc_info, None, None
        docx_b, conv_stats = convert_tamil_pdf_to_docx(
            out_bytes,
            style_preset=req.style_preset or "preserve_template",
            include_page_borders=False,
            clean_ocr_artifacts=True,
            decode_legacy_fonts=True,
            filename=out_name,
        )
        return doc_info, docx_b, conv_stats

    info, docx_bytes, conv_stats = await anyio.to_thread.run_sync(_inspect_and_convert)
    docx_filename = sanitize_filename(out_name, ext=".docx")
    if docx_bytes is not None:
        if req.save_in_place:
            pdf_sha256 = hashlib.sha256(out_bytes).hexdigest()
            store.save_paired_docx(
                doc_id,
                docx_bytes,
                pdf_sha256=pdf_sha256,
                filename=docx_filename,
                stats=conv_stats,
            )
        info["paired_docx"] = {
            "available": True,
            "filename": docx_filename,
            "size_bytes": len(docx_bytes),
            "download_url": f"/api/v1/editor/{doc_id}/word",
            "stats": conv_stats,
        }
    else:
        info["paired_docx"] = {
            "available": False,
            "filename": docx_filename,
            "size_bytes": 0,
            "download_url": f"/api/v1/editor/{doc_id}/word",
            "stats": None,
        }

    info["doc_id"] = doc_id
    info["commit_stats"] = stats
    return info


@router.get("/editor/{doc_id}/word")
async def download_paired_word(
    doc_id: str,
    style_preset: str = Query("preserve_template"),
):
    meta = store.get_meta(doc_id)
    data = store.get_pdf_bytes(doc_id)
    if not meta or data is None:
        raise AppError(404, "DOCUMENT_NOT_FOUND", "Document session not found or expired.")

    preset = (style_preset or "preserve_template").strip().lower()
    cached = store.get_paired_docx(doc_id) if preset == "preserve_template" else None
    if cached is not None:
        docx_bytes, paired_meta = cached
        docx_filename = paired_meta.get("filename") or sanitize_filename(meta["filename"], ext=".docx")
        return _file_response(docx_bytes, DOCX_MEDIA_TYPE, docx_filename)

    docx_filename = sanitize_filename(meta["filename"], ext=".docx")

    def _generate() -> tuple[bytes, dict]:
        return convert_tamil_pdf_to_docx(
            data,
            password=meta.get("password") or None,
            style_preset=preset,
            include_page_borders=False,
            clean_ocr_artifacts=True,
            decode_legacy_fonts=True,
            filename=meta["filename"],
        )

    docx_bytes, conv_stats = await anyio.to_thread.run_sync(_generate)
    if preset == "preserve_template":
        pdf_sha256 = hashlib.sha256(data).hexdigest()
        store.save_paired_docx(
            doc_id,
            docx_bytes,
            pdf_sha256=pdf_sha256,
            filename=docx_filename,
            stats=conv_stats,
        )
    return _file_response(docx_bytes, DOCX_MEDIA_TYPE, docx_filename)


@router.post("/editor/{doc_id}/export-dual")
async def export_editor_dual(doc_id: str, req: CommitRequest):
    meta = store.get_meta(doc_id)
    data = store.get_pdf_bytes(doc_id)
    if not meta or data is None:
        raise AppError(404, "DOCUMENT_NOT_FOUND", "Document session not found or expired.")

    fmt = (req.format or "zip").strip().lower()
    if fmt not in ("zip", "json"):
        raise AppError(400, "INVALID_REQUEST_PARAMS", "format must be 'zip' or 'json'.")

    out_name = sanitize_filename(req.output_filename or meta["filename"], ext=".pdf")
    base = out_name.rsplit(".", 1)[0] if "." in out_name else out_name
    pdf_filename = f"{base}_editable.pdf"
    docx_filename = f"{base}.docx"
    preset = (req.style_preset or "preserve_template").strip().lower()

    def _run_dual() -> tuple[bytes, dict, bytes, dict]:
        pdf_b, commit_stats = commit_editor_operations(
            data,
            req.operations,
            bookmarks=req.bookmarks,
            metadata=req.metadata,
            password=meta.get("password") or None,
        )
        docx_b, conv_stats = convert_tamil_pdf_to_docx(
            pdf_b,
            style_preset=preset,
            include_page_borders=False,
            clean_ocr_artifacts=True,
            decode_legacy_fonts=True,
            filename=out_name,
        )
        return pdf_b, commit_stats, docx_b, conv_stats

    out_bytes, stats, docx_bytes, conv_stats = await anyio.to_thread.run_sync(_run_dual)
    if req.save_in_place:
        store.update_pdf(doc_id, out_bytes, filename=out_name)
        store.save_paired_docx(
            doc_id,
            docx_bytes,
            pdf_sha256=hashlib.sha256(out_bytes).hexdigest(),
            filename=docx_filename,
            stats=conv_stats,
        )

    if fmt == "json":
        return {
            "doc_id": doc_id,
            "pdfFilename": pdf_filename,
            "docxFilename": docx_filename,
            "pdfSizeBytes": len(out_bytes),
            "docxSizeBytes": len(docx_bytes),
            "pdfBase64": base64.b64encode(out_bytes).decode("ascii"),
            "docxBase64": base64.b64encode(docx_bytes).decode("ascii"),
            "pdfDownloadUrl": f"/api/v1/documents/{doc_id}/file",
            "docxDownloadUrl": f"/api/v1/editor/{doc_id}/word",
            "commitStats": stats,
            "conversionStats": conv_stats,
        }

    zbuf = io.BytesIO()
    with zipfile.ZipFile(zbuf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(pdf_filename, out_bytes)
        zf.writestr(docx_filename, docx_bytes)
    zip_bytes = zbuf.getvalue()
    return _file_response(
        zip_bytes,
        "application/zip",
        f"{base}_dual.zip",
        {"X-Editor-Stats": json.dumps(stats)},
    )


@router.post("/editor/image-filter")
async def filter_image_preview(
    file: UploadFile = File(...),
    preset: str = Form("original"),
    rotate: int = Form(0),
    crop_json: Optional[str] = Form(None),
):
    data, name = await read_upload_image(file)
    try:
        crop = json.loads(crop_json) if crop_json else None
    except Exception:
        raise AppError(400, "INVALID_REQUEST_PARAMS", "Invalid crop_json format.")
    if crop is not None:
        if (
            not isinstance(crop, list)
            or len(crop) != 4
            or any(isinstance(v, bool) or not isinstance(v, (int, float)) for v in crop)
        ):
            raise AppError(400, "INVALID_REQUEST_PARAMS", "crop_json must be a 4-element numeric array.")

    def _process() -> bytes:
        try:
            im = Image.open(io.BytesIO(data))
            im.load()
            out = apply_image_filter(im, preset=preset, rotate=rotate, crop=crop)
            buf = io.BytesIO()
            out.save(buf, format="PNG")
            return buf.getvalue()
        except AppError:
            raise
        except (UnidentifiedImageError, OSError, ValueError, SyntaxError, TypeError) as exc:
            raise AppError(
                422,
                "CORRUPT_IMAGE",
                f"Image '{name}' is corrupted or cannot be decoded.",
            ) from exc

    png_bytes = await anyio.to_thread.run_sync(_process)
    return _file_response(png_bytes, "image/png", sanitize_filename(name, ext=".png"))
