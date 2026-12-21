import json
import time
import uuid
from typing import Any, Optional

from tamil_pdf_to_word.converter import (
    TamilConversionError,
    convert_tamil_pdf_dual,
    convert_tamil_pdf_to_docx,
)
from tamil_pdf_to_word.layout_analyzer import (
    analyze_tamil_pdf,
    export_analysis_to_docx,
    export_analysis_to_txt,
)
from tamil_pdf_to_word.tamil_dataset import get_dataset_summary

from ..config import JOB_TTL_SECONDS
from ..security import AppError, sanitize_filename
from ..storage import artifact_store, db, iso_from_ts, utc_now_iso

DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
TXT_MEDIA_TYPE = "text/plain; charset=utf-8"

VALID_ANALYSIS_MODES = ("auto", "text", "visual")
VALID_STYLE_PRESETS = ("preserve_template", "book_qa", "clean_document")


def validate_analysis_mode(analysis_mode: Optional[str]) -> str:
    mode = (analysis_mode or "auto").strip().lower()
    if mode not in VALID_ANALYSIS_MODES:
        raise AppError(
            400,
            "INVALID_REQUEST_PARAMS",
            f"Unsupported analysis_mode '{analysis_mode}'. Use 'auto', 'text', or 'visual'.",
        )
    return mode


def validate_dpi(dpi: int) -> int:
    try:
        dpi_val = int(dpi)
    except (TypeError, ValueError):
        raise AppError(400, "INVALID_REQUEST_PARAMS", f"Invalid dpi value: {dpi!r}.")
    if dpi_val < 72 or dpi_val > 300:
        raise AppError(
            400,
            "INVALID_REQUEST_PARAMS",
            f"dpi must be between 72 and 300 (got {dpi_val}).",
        )
    return dpi_val


def validate_style_preset(style_preset: Optional[str]) -> str:
    preset = (style_preset or "preserve_template").strip().lower()
    if preset not in VALID_STYLE_PRESETS:
        raise AppError(
            400,
            "INVALID_STYLE_PRESET",
            f"Unsupported style_preset '{style_preset}'. Use 'preserve_template', 'book_qa', or 'clean_document'.",
        )
    return preset


def get_tamil_dataset_summary(include_entries: bool = False) -> dict[str, Any]:
    summary = dict(get_dataset_summary(include_entries=include_entries))
    summary.setdefault("totalEntries", summary.get("totalIndexedCount", 0))
    return summary


def analyze_tamil_document_sync(
    pdf_bytes: bytes,
    *,
    filename: str = "document.pdf",
    password: Optional[str] = None,
    page_range: Optional[str] = None,
    analysis_mode: str = "auto",
    decode_legacy_fonts: bool = True,
    clean_ocr_artifacts: bool = True,
    include_characters: bool = True,
    include_page_images: bool = True,
    dpi: int = 150,
) -> dict[str, Any]:
    eff_mode = validate_analysis_mode(analysis_mode)
    eff_dpi = validate_dpi(dpi)
    preview_dpi = min(eff_dpi, 150)

    try:
        analysis = analyze_tamil_pdf(
            pdf_bytes,
            filename=filename,
            password=password,
            page_range=page_range,
            analysis_mode=eff_mode,
            decode_legacy_fonts=decode_legacy_fonts,
            clean_ocr_artifacts=clean_ocr_artifacts,
            include_page_images=include_page_images,
            preview_dpi=preview_dpi,
            ocr_dpi=eff_dpi,
        )
    except TamilConversionError as exc:
        raise AppError(
            exc.status_code,
            exc.code,
            exc.message,
            details=exc.details,
            headers=exc.headers,
        )

    payload = analysis.to_dict(
        include_characters=include_characters,
        include_page_images=include_page_images,
    )
    payload["sizeBytes"] = len(pdf_bytes)
    return payload


def export_tamil_txt_sync(
    pdf_bytes: bytes,
    *,
    filename: str = "document.pdf",
    password: Optional[str] = None,
    page_range: Optional[str] = None,
    analysis_mode: str = "auto",
    decode_legacy_fonts: bool = True,
    clean_ocr_artifacts: bool = True,
) -> tuple[bytes, dict[str, Any]]:
    eff_mode = validate_analysis_mode(analysis_mode)
    try:
        analysis = analyze_tamil_pdf(
            pdf_bytes,
            filename=filename,
            password=password,
            page_range=page_range,
            analysis_mode=eff_mode,
            decode_legacy_fonts=decode_legacy_fonts,
            clean_ocr_artifacts=clean_ocr_artifacts,
            include_page_images=False,
        )
        txt_str = export_analysis_to_txt(analysis).lstrip("\ufeff")
    except TamilConversionError as exc:
        raise AppError(
            exc.status_code,
            exc.code,
            exc.message,
            details=exc.details,
            headers=exc.headers,
        )

    txt_bytes = txt_str.encode("utf-8")
    stats = dict(analysis.stats)
    stats["output_bytes"] = len(txt_bytes)
    return txt_bytes, stats


def export_tamil_docx_sync(
    pdf_bytes: bytes,
    *,
    filename: str = "document.pdf",
    password: Optional[str] = None,
    page_range: Optional[str] = None,
    analysis_mode: str = "auto",
    style_preset: str = "preserve_template",
    include_page_borders: bool = False,
    decode_legacy_fonts: bool = True,
    clean_ocr_artifacts: bool = True,
) -> tuple[bytes, dict[str, Any]]:
    eff_mode = validate_analysis_mode(analysis_mode)
    eff_preset = validate_style_preset(style_preset)
    try:
        analysis = analyze_tamil_pdf(
            pdf_bytes,
            filename=filename,
            password=password,
            page_range=page_range,
            analysis_mode=eff_mode,
            decode_legacy_fonts=decode_legacy_fonts,
            clean_ocr_artifacts=clean_ocr_artifacts,
            include_page_images=True,
            preview_dpi=150,
        )
        docx_bytes = export_analysis_to_docx(
            analysis,
            style_preset=eff_preset,
            include_page_borders=include_page_borders,
        )
    except TamilConversionError as exc:
        raise AppError(
            exc.status_code,
            exc.code,
            exc.message,
            details=exc.details,
            headers=exc.headers,
        )

    stats = dict(analysis.stats)
    stats["style_preset"] = eff_preset
    stats["pages_converted"] = analysis.stats.get("pages_analyzed", len(analysis.pages))
    stats["output_bytes"] = len(docx_bytes)
    return docx_bytes, stats


def convert_tamil_sync(
    pdf_bytes: bytes,
    *,
    filename: str = "document.pdf",
    password: Optional[str] = None,
    page_range: Optional[str] = None,
    style_preset: str = "book_qa",
    include_page_borders: bool = True,
    clean_ocr_artifacts: bool = True,
    ocr_fallback: bool = False,
    strict_unicode: bool = False,
    decode_legacy_fonts: Optional[bool] = None,
    word_boxes_json: Any = None,
) -> tuple[bytes, dict[str, Any]]:
    try:
        return convert_tamil_pdf_to_docx(
            pdf_bytes,
            password=password,
            page_range=page_range,
            style_preset=style_preset,
            include_page_borders=include_page_borders,
            clean_ocr_artifacts=clean_ocr_artifacts,
            ocr_fallback=ocr_fallback,
            strict_unicode=strict_unicode,
            decode_legacy_fonts=decode_legacy_fonts,
            word_boxes_json=word_boxes_json,
            filename=filename,
        )
    except TamilConversionError as exc:
        raise AppError(
            exc.status_code,
            exc.code,
            exc.message,
            details=exc.details,
            headers=exc.headers,
        )


def convert_tamil_dual_sync(
    pdf_bytes: bytes,
    *,
    filename: str = "document.pdf",
    password: Optional[str] = None,
    page_range: Optional[str] = None,
    style_preset: str = "preserve_template",
    include_page_borders: bool = False,
    clean_ocr_artifacts: bool = True,
    decode_legacy_fonts: bool = True,
    word_boxes_json: Any = None,
) -> tuple[bytes, bytes, dict[str, Any]]:
    try:
        return convert_tamil_pdf_dual(
            pdf_bytes,
            password=password,
            page_range=page_range,
            style_preset=style_preset,
            include_page_borders=include_page_borders,
            clean_ocr_artifacts=clean_ocr_artifacts,
            decode_legacy_fonts=decode_legacy_fonts,
            word_boxes_json=word_boxes_json,
            filename=filename,
        )
    except TamilConversionError as exc:
        raise AppError(
            exc.status_code,
            exc.code,
            exc.message,
            details=exc.details,
            headers=exc.headers,
        )


def _row_to_tamil_job(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "status": row["status"],
        "originalFilename": row["original_filename"],
        "outputFilename": row["output_filename"],
        "contentType": row["content_type"],
        "outputSizeBytes": row["output_size_bytes"],
        "stats": json.loads(row["stats_json"]) if row["stats_json"] else None,
        "errorMessage": row["error_message"],
        "ownerUserId": row["owner_user_id"],
        "expiresAt": row["expires_at"],
        "createdAt": row["created_at"],
        "completedAt": row["completed_at"],
    }


def _output_docx_name(original_filename: str) -> str:
    safe = sanitize_filename(original_filename, default="document.pdf")
    base = safe.rsplit(".", 1)[0] if "." in safe else safe
    return f"{base}_tamil.docx"


def create_tamil_job(
    original_filename: str,
    ttl_seconds: Optional[int] = None,
    owner_user_id: Optional[str] = None,
) -> dict[str, Any]:
    job_id = str(uuid.uuid4())
    now_ts = time.time()
    ttl = max(1, min(86400, int(ttl_seconds or JOB_TTL_SECONDS)))
    expires_ts = now_ts + ttl
    created_at = iso_from_ts(now_ts)
    expires_at = iso_from_ts(expires_ts)
    out_name = _output_docx_name(original_filename)

    with db.connection() as conn:
        conn.execute(
            """
            INSERT INTO tamil_jobs (
                id, status, original_filename, output_filename, content_type,
                output_key, output_size_bytes, stats_json, error_message,
                owner_user_id, expires_at_ts, expires_at, created_at, completed_at
            ) VALUES (?, 'queued', ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, NULL)
            """,
            (
                job_id,
                sanitize_filename(original_filename),
                out_name,
                DOCX_MEDIA_TYPE,
                owner_user_id,
                expires_ts,
                expires_at,
                created_at,
            ),
        )
        row = conn.execute("SELECT * FROM tamil_jobs WHERE id = ?", (job_id,)).fetchone()
    return _row_to_tamil_job(row)


def run_tamil_job_sync(
    job_id: str,
    pdf_bytes: bytes,
    *,
    filename: str,
    password: Optional[str] = None,
    page_range: Optional[str] = None,
    style_preset: str = "book_qa",
    include_page_borders: bool = True,
    clean_ocr_artifacts: bool = True,
    ocr_fallback: bool = False,
    strict_unicode: bool = False,
    decode_legacy_fonts: Optional[bool] = None,
    word_boxes_json: Any = None,
) -> None:
    with db.connection() as conn:
        conn.execute("UPDATE tamil_jobs SET status = 'processing' WHERE id = ?", (job_id,))

    try:
        docx_bytes, stats = convert_tamil_sync(
            pdf_bytes,
            filename=filename,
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
        key, size_bytes = artifact_store.put_object(docx_bytes, ext=".docx")
        with db.connection() as conn:
            conn.execute(
                """
                UPDATE tamil_jobs
                SET status = 'completed',
                    output_key = ?,
                    output_size_bytes = ?,
                    stats_json = ?,
                    completed_at = ?
                WHERE id = ?
                """,
                (key, size_bytes, json.dumps(stats), utc_now_iso(), job_id),
            )
    except AppError as exc:
        with db.connection() as conn:
            conn.execute(
                """
                UPDATE tamil_jobs
                SET status = 'failed',
                    error_message = ?,
                    completed_at = ?
                WHERE id = ?
                """,
                (exc.message, utc_now_iso(), job_id),
            )
    except Exception as exc:
        with db.connection() as conn:
            conn.execute(
                """
                UPDATE tamil_jobs
                SET status = 'failed',
                    error_message = ?,
                    completed_at = ?
                WHERE id = ?
                """,
                (str(exc)[:300], utc_now_iso(), job_id),
            )


def get_tamil_job(job_id: str) -> dict[str, Any]:
    with db.connection() as conn:
        row = conn.execute("SELECT * FROM tamil_jobs WHERE id = ?", (job_id,)).fetchone()
        if not row:
            raise AppError(404, "NOT_FOUND", "Tamil conversion job not found.")
        if row["status"] == "deleted":
            raise AppError(410, "JOB_EXPIRED", "Job output has been deleted.")
        if time.time() > float(row["expires_at_ts"]):
            key = row["output_key"]
            conn.execute("UPDATE tamil_jobs SET status = 'expired', output_key = NULL WHERE id = ?", (job_id,))
            artifact_store.delete_object(key)
            raise AppError(410, "JOB_EXPIRED", "Job output has expired and been purged.")
        return _row_to_tamil_job(row)


def download_tamil_job(job_id: str) -> tuple[bytes, dict[str, Any]]:
    with db.connection() as conn:
        row = conn.execute("SELECT * FROM tamil_jobs WHERE id = ?", (job_id,)).fetchone()
        if not row:
            raise AppError(404, "NOT_FOUND", "Tamil conversion job not found.")
        if row["status"] == "deleted" or time.time() > float(row["expires_at_ts"]):
            key = row["output_key"]
            if time.time() > float(row["expires_at_ts"]):
                conn.execute("UPDATE tamil_jobs SET status = 'expired', output_key = NULL WHERE id = ?", (job_id,))
            artifact_store.delete_object(key)
            raise AppError(410, "JOB_EXPIRED", "Output expired or deleted per retention policy.")
        if row["status"] != "completed" or not row["output_key"]:
            raise AppError(409, "JOB_NOT_READY", f'Job status is "{row["status"]}".')
        data = artifact_store.get_object(row["output_key"])
        if data is None:
            conn.execute("UPDATE tamil_jobs SET status = 'expired', output_key = NULL WHERE id = ?", (job_id,))
            raise AppError(410, "JOB_EXPIRED", "Output expired and has been removed.")
        return data, _row_to_tamil_job(row)
