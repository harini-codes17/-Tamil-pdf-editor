import json
import time
import uuid
from typing import Any, Optional

from tamil_pdf_to_word.converter import TamilConversionError, convert_tamil_pdf_to_docx

from ..config import JOB_TTL_SECONDS
from ..security import AppError, sanitize_filename
from ..storage import artifact_store, db, iso_from_ts, utc_now_iso

DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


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
