import json
import time
import uuid
from typing import Any, Optional

from ..config import JOB_TTL_SECONDS
from ..security import AppError, sanitize_filename
from ..storage import artifact_store, db, iso_from_ts, utc_now_iso
from .pdf_convert import pdf_to_docx
from .pdf_enhance import apply_header_footer_bates, apply_watermark, compress_pdf
from .pdf_organize import organize_pages, rotate_pdf, split_pdf
from .tamil_converter_service import DOCX_MEDIA_TYPE, convert_tamil_sync

ALLOWED_JOB_OPERATIONS = (
    "compress",
    "rotate",
    "split",
    "organize",
    "page-numbers",
    "watermark",
    "to_docx",
    "tamil_pdf_to_word",
)


def _row_to_job(row) -> dict[str, Any]:
    stats_raw = row["stats_json"]
    return {
        "id": row["id"],
        "operation": row["operation"],
        "status": row["status"],
        "originalFilename": row["original_filename"],
        "outputFilename": row["output_filename"],
        "contentType": row["content_type"],
        "outputKey": row["output_key"],
        "outputSizeBytes": row["output_size_bytes"],
        "statsJson": stats_raw,
        "stats": json.loads(stats_raw) if stats_raw else None,
        "errorMessage": row["error_message"],
        "ownerUserId": row["owner_user_id"],
        "expiresAt": row["expires_at"],
        "createdAt": row["created_at"],
        "completedAt": row["completed_at"],
    }


def _default_output_meta(operation: str, safe_name: str) -> tuple[str, str]:
    base = safe_name.rsplit(".", 1)[0] if "." in safe_name else safe_name
    if operation == "to_docx":
        return f"{base}.docx", DOCX_MEDIA_TYPE
    if operation == "tamil_pdf_to_word":
        return f"{base}_tamil.docx", DOCX_MEDIA_TYPE
    return f"{operation}-{safe_name}", "application/pdf"


def create_job(
    *,
    operation: str,
    original_filename: str,
    ttl_seconds: Optional[int] = None,
    owner_user_id: Optional[str] = None,
) -> dict[str, Any]:
    if operation not in ALLOWED_JOB_OPERATIONS:
        raise AppError(
            400,
            "INVALID_REQUEST_PARAMS",
            f"Unsupported job operation '{operation}'.",
        )
    safe_name = sanitize_filename(original_filename, default="document.pdf")
    out_name, content_type = _default_output_meta(operation, safe_name)
    job_id = str(uuid.uuid4())
    now_ts = time.time()
    ttl = max(1, min(86400, int(ttl_seconds or JOB_TTL_SECONDS)))
    expires_ts = now_ts + ttl
    created_at = iso_from_ts(now_ts)
    expires_at = iso_from_ts(expires_ts)

    with db.connection() as conn:
        conn.execute(
            """
            INSERT INTO jobs (
                id, operation, status, original_filename, output_filename, content_type,
                output_key, output_size_bytes, stats_json, error_message,
                owner_user_id, expires_at_ts, expires_at, created_at, completed_at
            ) VALUES (?, ?, 'queued', ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, NULL)
            """,
            (
                job_id,
                operation,
                safe_name,
                out_name,
                content_type,
                owner_user_id,
                expires_ts,
                expires_at,
                created_at,
            ),
        )
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
    return _row_to_job(row)


def execute_job_sync(
    job_id: str,
    operation: str,
    pdf_bytes: bytes,
    original_filename: str,
    *,
    pages: Optional[str] = None,
    angle: Optional[int] = None,
    page_order: Optional[str] = None,
    plan_json: Optional[str] = None,
    text: Optional[str] = None,
    style_preset: Optional[str] = None,
    password: Optional[str] = None,
) -> None:
    with db.connection() as conn:
        conn.execute("UPDATE jobs SET status = 'processing' WHERE id = ?", (job_id,))

    try:
        out_bytes: bytes
        content_type = "application/pdf"
        safe_name = sanitize_filename(original_filename, default="document.pdf")
        out_filename, content_type = _default_output_meta(operation, safe_name)
        stats: Optional[dict[str, Any]] = None

        if operation == "compress":
            out_bytes, stats = compress_pdf(pdf_bytes, preset="balanced", password=password)
        elif operation == "rotate":
            rot_angle = angle if angle in (90, 180, 270) else 90
            out_bytes = rotate_pdf(pdf_bytes, angle=rot_angle, page_range=pages, password=password)
        elif operation == "split":
            out_bytes, media, _ = split_pdf(
                pdf_bytes, mode="ranges", ranges=pages or "1", password=password
            )
            content_type = media
            if media == "application/zip":
                base = safe_name.rsplit(".", 1)[0]
                out_filename = f"{base}_split.zip"
        elif operation == "organize":
            if plan_json and plan_json.strip():
                try:
                    plan = json.loads(plan_json)
                except Exception:
                    raise AppError(400, "INVALID_REQUEST_PARAMS", "Invalid plan_json format.")
                if not isinstance(plan, list):
                    raise AppError(400, "INVALID_REQUEST_PARAMS", "plan_json must be a JSON array.")
            else:
                raw_order = page_order or "1"
                try:
                    nums = [int(p.strip()) for p in raw_order.split(",") if p.strip()]
                except ValueError:
                    raise AppError(400, "INVALID_REQUEST_PARAMS", "pageOrder must be comma-separated integers.")
                plan = [{"kind": "source", "page": n, "rotation": 0} for n in nums]
            out_bytes = organize_pages(pdf_bytes, plan, password=password)
        elif operation == "page-numbers":
            out_bytes = apply_header_footer_bates(
                pdf_bytes,
                footer_center="Page {page} of {total}",
                password=password,
            )
        elif operation == "watermark":
            out_bytes = apply_watermark(
                pdf_bytes,
                text=(text or "CONFIDENTIAL"),
                password=password,
            )
        elif operation == "to_docx":
            out_bytes = pdf_to_docx(pdf_bytes, password=password)
            content_type = DOCX_MEDIA_TYPE
        elif operation == "tamil_pdf_to_word":
            out_bytes, stats = convert_tamil_sync(
                pdf_bytes,
                filename=safe_name,
                password=password,
                style_preset=style_preset or "book_qa",
            )
            content_type = DOCX_MEDIA_TYPE
        else:
            raise AppError(400, "INVALID_REQUEST_PARAMS", f"Unsupported operation: {operation}")

        ext = ".docx" if content_type == DOCX_MEDIA_TYPE else (".zip" if content_type == "application/zip" else ".pdf")
        key, size_bytes = artifact_store.put_object(out_bytes, ext=ext)
        with db.connection() as conn:
            conn.execute(
                """
                UPDATE jobs
                SET status = 'completed',
                    output_filename = ?,
                    content_type = ?,
                    output_key = ?,
                    output_size_bytes = ?,
                    stats_json = ?,
                    completed_at = ?
                WHERE id = ?
                """,
                (
                    out_filename,
                    content_type,
                    key,
                    size_bytes,
                    json.dumps(stats) if stats is not None else None,
                    utc_now_iso(),
                    job_id,
                ),
            )
    except AppError as exc:
        with db.connection() as conn:
            conn.execute(
                """
                UPDATE jobs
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
                UPDATE jobs
                SET status = 'failed',
                    error_message = ?,
                    completed_at = ?
                WHERE id = ?
                """,
                (str(exc)[:300], utc_now_iso(), job_id),
            )


def list_jobs() -> list[dict[str, Any]]:
    now = time.time()
    with db.connection() as conn:
        rows = conn.execute("SELECT * FROM jobs ORDER BY created_at DESC").fetchall()
    result = []
    for row in rows:
        item = _row_to_job(row)
        if item["status"] != "deleted" and now > float(row["expires_at_ts"]):
            item["status"] = "expired"
        result.append(item)
    return result


def get_job(job_id: str) -> dict[str, Any]:
    with db.connection() as conn:
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if not row:
            raise AppError(404, "NOT_FOUND", "Job not found.")
        if row["status"] == "deleted":
            raise AppError(410, "JOB_EXPIRED", "Job output has been deleted.")
        if time.time() > float(row["expires_at_ts"]):
            key = row["output_key"]
            conn.execute("UPDATE jobs SET status = 'expired', output_key = NULL WHERE id = ?", (job_id,))
            artifact_store.delete_object(key)
            raise AppError(410, "JOB_EXPIRED", "Job output has expired and been purged.")
        return _row_to_job(row)


def download_job(job_id: str) -> tuple[bytes, dict[str, Any]]:
    with db.connection() as conn:
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if not row:
            raise AppError(404, "NOT_FOUND", "Job not found.")
        if row["status"] == "deleted" or time.time() > float(row["expires_at_ts"]):
            key = row["output_key"]
            if time.time() > float(row["expires_at_ts"]):
                conn.execute("UPDATE jobs SET status = 'expired', output_key = NULL WHERE id = ?", (job_id,))
            artifact_store.delete_object(key)
            raise AppError(410, "JOB_EXPIRED", "Output expired or deleted per retention policy.")
        if row["status"] != "completed" or not row["output_key"]:
            raise AppError(409, "JOB_NOT_READY", f'Job status is "{row["status"]}".')
        data = artifact_store.get_object(row["output_key"])
        if data is None:
            conn.execute("UPDATE jobs SET status = 'expired', output_key = NULL WHERE id = ?", (job_id,))
            raise AppError(410, "JOB_EXPIRED", "Output expired and has been removed.")
        return data, _row_to_job(row)


def delete_job(job_id: str, actor_user: Optional[dict[str, Any]] = None) -> None:
    with db.connection() as conn:
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if not row:
            raise AppError(404, "NOT_FOUND", "Job not found.")
        if actor_user is not None:
            owner_id = row["owner_user_id"]
            if actor_user["role"] != "admin" and owner_id != actor_user["id"]:
                raise AppError(403, "FORBIDDEN", "Insufficient permissions to delete this job.")
        key = row["output_key"]
        conn.execute(
            "UPDATE jobs SET status = 'deleted', output_key = NULL WHERE id = ?",
            (job_id,),
        )
    artifact_store.delete_object(key)
