import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
BACKEND_DIR = BASE_DIR.parent
WORKSPACE_DIR = BACKEND_DIR.parent
ASSETS_DIR = BASE_DIR / "assets"
SRGB_ICC_PATH = ASSETS_DIR / "sRGB.icc"
FRONTEND_DIST_DIR = WORKSPACE_DIR / "frontend" / "dist"


def _resolve_backend_path(raw: str | None, default: Path) -> Path:
    if not raw or not raw.strip():
        return default
    p = Path(raw.strip())
    if p.is_absolute():
        return p
    norm = raw.strip().replace("\\", "/")
    if norm.startswith("./backend/") or norm.startswith("backend/"):
        return (WORKSPACE_DIR / p).resolve()
    return (BACKEND_DIR / p).resolve()


TEMP_STORAGE_DIR = _resolve_backend_path(
    os.getenv("CHUVADI_TEMP_DIR"),
    BACKEND_DIR / ".tmp_sessions",
)
DB_PATH = _resolve_backend_path(
    os.getenv("CHUVADI_DB_PATH"),
    TEMP_STORAGE_DIR / "chuvadi.db",
)

HOST = os.getenv("CHUVADI_HOST", "127.0.0.1")
PORT = int(os.getenv("CHUVADI_PORT", "8000"))

MAX_FILE_SIZE_MB = int(os.getenv("CHUVADI_MAX_FILE_SIZE_MB", "100"))
MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024
MAX_REQUEST_MB = int(os.getenv("CHUVADI_MAX_REQUEST_MB", "200"))
MAX_REQUEST_BYTES = MAX_REQUEST_MB * 1024 * 1024
MAX_PAGES = int(os.getenv("CHUVADI_MAX_PAGES", "500"))

SESSION_TTL_SECONDS = int(os.getenv("CHUVADI_SESSION_TTL_SECONDS", "1800"))
JOB_TTL_SECONDS = int(os.getenv("CHUVADI_JOB_TTL_SECONDS", "7200"))
AUTH_SESSION_TTL_SECONDS = int(os.getenv("CHUVADI_AUTH_SESSION_TTL_SECONDS", str(24 * 60 * 60)))
CLEANUP_INTERVAL_SECONDS = int(os.getenv("CHUVADI_CLEANUP_INTERVAL_SECONDS", "300"))

ALLOWED_ORIGINS = [
    o.strip()
    for o in os.getenv(
        "CHUVADI_CORS_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173",
    ).split(",")
    if o.strip()
]

SERVE_STATIC = os.getenv("CHUVADI_SERVE_STATIC", "auto").strip().lower()

APP_NAME = "Chuvadi Studio"
APP_TITLE = "Chuvadi Studio API"
APP_VERSION = "1.0.0"
PDF_PRODUCER = "Chuvadi Studio PDF Engine"
PDF_CREATOR = "Chuvadi Studio"

SUPPORTED_LANGUAGES = (
    "en",
    "ta",
    "hi",
    "ar",
    "de",
    "es",
    "fr",
    "id",
    "it",
    "ja",
    "ko",
    "nl",
    "pl",
    "pt",
    "ru",
    "tr",
    "zh",
)


def is_auth_enforced() -> bool:
    return os.getenv("CHUVADI_ENFORCE_AUTH", "false").strip().lower() in ("1", "true", "yes", "on")


def is_rate_limit_disabled() -> bool:
    return os.getenv("CHUVADI_DISABLE_RATE_LIMIT", "0").strip().lower() in ("1", "true", "yes", "on")
