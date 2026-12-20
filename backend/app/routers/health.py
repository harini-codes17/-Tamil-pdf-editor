import pymupdf
from fastapi import APIRouter

from ..config import APP_NAME, APP_VERSION, JOB_TTL_SECONDS, MAX_FILE_SIZE_MB, MAX_PAGES, MAX_REQUEST_MB

router = APIRouter()


def _health_payload() -> dict:
    return {
        "status": "ok",
        "app": APP_NAME,
        "version": APP_VERSION,
        "pymupdf_version": pymupdf.__version__,
        "ocr_mode": "in_process_word_boxes_only",
        "limits": {
            "max_file_size_mb": MAX_FILE_SIZE_MB,
            "max_request_mb": MAX_REQUEST_MB,
            "max_pages": MAX_PAGES,
            "job_ttl_seconds": JOB_TTL_SECONDS,
        },
    }


@router.get("/api/v1/health")
def health_v1():
    return _health_payload()


@router.get("/api/health")
def health_alias():
    return _health_payload()
