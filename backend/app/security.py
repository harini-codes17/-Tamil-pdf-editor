import hashlib
import hmac
import os
import re
import secrets
import threading
import time
import unicodedata
from collections import deque
from typing import Any, Optional
from urllib.parse import quote

from fastapi import Depends, Header, Request, UploadFile
from .config import (
    MAX_FILE_SIZE_BYTES,
    MAX_REQUEST_BYTES,
    is_auth_enforced,
    is_rate_limit_disabled,
)

CHUNK_SIZE = 1024 * 1024  # 1 MiB
PDF_MAGIC = b"%PDF-"
IMAGE_MAGICS = (
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"GIF87a", "image/gif"),
    (b"GIF89a", "image/gif"),
    (b"BM", "image/bmp"),
    (b"II*\x00", "image/tiff"),
    (b"MM\x00*", "image/tiff"),
)

VALID_ROLES = ("guest", "user", "pro", "analyst", "reviewer", "admin")


class AppError(Exception):
    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: Optional[Any] = None,
        headers: Optional[dict[str, str]] = None,
    ):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details
        self.headers = headers or {}


class RequestByteBudget:
    def __init__(self, max_bytes: int = MAX_REQUEST_BYTES):
        self.max_bytes = max_bytes
        self.consumed = 0

    def consume(self, n: int) -> None:
        self.consumed += n
        if self.consumed > self.max_bytes:
            raise AppError(
                413,
                "PAYLOAD_TOO_LARGE",
                f"Total upload payload exceeds maximum allowed size of {self.max_bytes // (1024 * 1024)} MB.",
            )


def sanitize_filename(name: str | None, default: str = "document.pdf", ext: str | None = None) -> str:
    if not name:
        cleaned = default
    else:
        cleaned = name.replace("\x00", "")
        cleaned = cleaned.replace("\\", "/").split("/")[-1]
        cleaned = unicodedata.normalize("NFC", cleaned)
        cleaned = re.sub(r"[\x00-\x1f\x7f\"';<>|:*?]+", "_", cleaned)
        while ".." in cleaned:
            cleaned = cleaned.replace("..", "_")
        cleaned = cleaned.strip(" ._")
        if not cleaned:
            cleaned = default
    if ext:
        base = re.sub(r"\.[^.]+$", "", cleaned) or "output"
        ext_clean = ext if ext.startswith(".") else f".{ext}"
        cleaned = f"{base}{ext_clean}"
    return cleaned[:160]


def ascii_fallback_filename(name: str, default: str = "document.pdf") -> str:
    safe = sanitize_filename(name, default=default)
    ext = ""
    if "." in safe:
        stem, raw_ext = safe.rsplit(".", 1)
        ascii_ext = re.sub(r"[^A-Za-z0-9]+", "", raw_ext)
        if ascii_ext:
            ext = f".{ascii_ext[:12]}"
        safe_stem = stem
    else:
        safe_stem = safe
    nfkd = unicodedata.normalize("NFKD", safe_stem)
    ascii_stem = re.sub(r"[^A-Za-z0-9._\- ]+", "_", nfkd).strip(" ._")
    if not ascii_stem or set(ascii_stem) <= {"_"}:
        ascii_stem = "download"
    return f"{ascii_stem[:140]}{ext}"


def content_disposition_header(filename: str, disposition: str = "attachment") -> str:
    safe_utf8 = sanitize_filename(filename)
    fallback = ascii_fallback_filename(safe_utf8)
    encoded = quote(safe_utf8, safe="")
    return f'{disposition}; filename="{fallback}"; filename*=UTF-8\'\'{encoded}'


def validate_pdf_bytes(data: bytes, filename: str = "document.pdf") -> None:
    safe = sanitize_filename(filename)
    if not data:
        raise AppError(400, "EMPTY_FILE", f"'{safe}' is empty.")
    if len(data) > MAX_FILE_SIZE_BYTES:
        raise AppError(
            413,
            "FILE_TOO_LARGE",
            f"File exceeds maximum allowed size of {MAX_FILE_SIZE_BYTES // (1024 * 1024)} MB.",
        )
    head = data[:1024]
    if PDF_MAGIC not in head:
        raise AppError(
            415,
            "INVALID_PDF_SIGNATURE",
            "Unsupported or invalid PDF file (missing %PDF- header).",
        )


def is_image_bytes(data: bytes) -> bool:
    if not data or len(data) < 12:
        return False
    for magic, _ in IMAGE_MAGICS:
        if data.startswith(magic):
            return True
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return True
    return False


def validate_image_bytes(data: bytes, filename: str = "image.png") -> None:
    safe = sanitize_filename(filename, default="image.png")
    if not data:
        raise AppError(400, "EMPTY_FILE", f"'{safe}' is empty.")
    if len(data) > MAX_FILE_SIZE_BYTES:
        raise AppError(
            413,
            "FILE_TOO_LARGE",
            f"Image exceeds maximum allowed size of {MAX_FILE_SIZE_BYTES // (1024 * 1024)} MB.",
        )
    if not is_image_bytes(data):
        raise AppError(
            415,
            "INVALID_IMAGE_SIGNATURE",
            f"Unsupported image format for '{safe}'. Allowed: PNG, JPEG, WebP, GIF, BMP, TIFF.",
        )


async def _read_upload_chunked(
    file: UploadFile,
    max_file_bytes: int = MAX_FILE_SIZE_BYTES,
    budget: Optional[RequestByteBudget] = None,
) -> bytes:
    buf = bytearray()
    while True:
        chunk = await file.read(CHUNK_SIZE)
        if not chunk:
            break
        if len(buf) + len(chunk) > max_file_bytes:
            raise AppError(
                413,
                "FILE_TOO_LARGE",
                f"File exceeds maximum allowed size of {max_file_bytes // (1024 * 1024)} MB.",
            )
        if budget is not None:
            budget.consume(len(chunk))
        buf.extend(chunk)
    return bytes(buf)


async def read_upload_pdf(
    file: UploadFile,
    budget: Optional[RequestByteBudget] = None,
) -> tuple[bytes, str]:
    filename = sanitize_filename(file.filename or "document.pdf", ext=".pdf")
    data = await _read_upload_chunked(file, max_file_bytes=MAX_FILE_SIZE_BYTES, budget=budget)
    validate_pdf_bytes(data, filename)
    return data, filename


async def read_upload_image(
    file: UploadFile,
    budget: Optional[RequestByteBudget] = None,
) -> tuple[bytes, str]:
    filename = sanitize_filename(file.filename or "image.png", default="image.png")
    data = await _read_upload_chunked(file, max_file_bytes=MAX_FILE_SIZE_BYTES, budget=budget)
    validate_image_bytes(data, filename)
    return data, filename


def parse_page_range(range_str: str | None, total_pages: int) -> list[int]:
    """Parse 1-based page range like '1-3, 5, 7-9' into sorted unique 0-based indices."""
    if not range_str or not range_str.strip() or range_str.strip().lower() == "all":
        return list(range(total_pages))
    pages: set[int] = set()
    for part in range_str.split(","):
        p = part.strip()
        if not p:
            continue
        if "-" in p:
            bounds = p.split("-", 1)
            try:
                start = int(bounds[0].strip()) if bounds[0].strip() else 1
                end = int(bounds[1].strip()) if bounds[1].strip() else total_pages
            except ValueError:
                raise AppError(400, "INVALID_PAGE_RANGE", f"Invalid page range: '{p}'")
            if start < 1 or end < start or end > total_pages:
                raise AppError(
                    400,
                    "INVALID_PAGE_RANGE",
                    f"Page range '{p}' out of bounds (1-{total_pages}).",
                )
            pages.update(range(start - 1, end))
        else:
            try:
                num = int(p)
            except ValueError:
                raise AppError(400, "INVALID_PAGE_RANGE", f"Invalid page number: '{p}'")
            if num < 1 or num > total_pages:
                raise AppError(
                    400,
                    "INVALID_PAGE_RANGE",
                    f"Page {num} out of bounds (1-{total_pages}).",
                )
            pages.add(num - 1)
    if not pages:
        raise AppError(400, "INVALID_PAGE_RANGE", "Page range matched no pages.")
    return sorted(pages)


def hex_to_rgb_float(
    hex_color: str | None,
    default: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> tuple[float, float, float]:
    if not hex_color:
        return default
    h = hex_color.strip().lstrip("#")
    if len(h) == 3:
        h = "".join(ch * 2 for ch in h)
    if len(h) != 6:
        return default
    try:
        return (int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0)
    except ValueError:
        return default


# ─── Password & Token Security ────────────────────────────────────────────────

def hash_password(password: str, salt_hex: Optional[str] = None) -> tuple[str, str]:
    salt = salt_hex or secrets.token_hex(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt.encode("utf-8"),
        n=16384,
        r=8,
        p=1,
        dklen=64,
    )
    return derived.hex(), salt


def verify_password(password: str, stored_hash: str, stored_salt: str) -> bool:
    derived_hex, _ = hash_password(password, stored_salt)
    return hmac.compare_digest(
        bytes.fromhex(derived_hex),
        bytes.fromhex(stored_hash),
    )


def generate_token() -> str:
    return secrets.token_hex(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def extract_bearer_token(authorization: Optional[str]) -> Optional[str]:
    if not authorization or not authorization.startswith("Bearer "):
        return None
    tok = authorization[7:].strip()
    return tok if tok else None


# ─── Sliding-Window Auth Rate Limiter ─────────────────────────────────────────

class AuthRateLimiter:
    MAX_TRACKED_KEYS = 10000

    def __init__(
        self,
        max_requests: int = 30,
        window_seconds: int = 900,
        max_tracked_keys: int = MAX_TRACKED_KEYS,
    ):
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self.max_tracked_keys = max(1, max_tracked_keys)
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def _prune_expired_locked(self, cutoff: float) -> None:
        for k in list(self._hits.keys()):
            dq = self._hits[k]
            while dq and dq[0] < cutoff:
                dq.popleft()
            if not dq:
                del self._hits[k]

    def check(self, key: str) -> None:
        if is_rate_limit_disabled():
            return
        now = time.time()
        cutoff = now - self.window_seconds
        with self._lock:
            q = self._hits.get(key)
            if q is not None:
                while q and q[0] < cutoff:
                    q.popleft()
                if not q:
                    del self._hits[key]
                    q = None
            if (len(q) if q is not None else 0) >= self.max_requests:
                raise AppError(
                    429,
                    "RATE_LIMIT_EXCEEDED",
                    "Too many authentication attempts. Please try again later.",
                )
            if q is None:
                q = deque()
            else:
                del self._hits[key]
            q.append(now)
            self._hits[key] = q
            if len(self._hits) > self.max_tracked_keys:
                self._prune_expired_locked(cutoff)
                while len(self._hits) > self.max_tracked_keys:
                    oldest_key = next(iter(self._hits))
                    del self._hits[oldest_key]

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


auth_rate_limiter = AuthRateLimiter(
    max_requests=int(os.getenv("CHUVADI_AUTH_RATE_LIMIT", "30")),
    window_seconds=int(os.getenv("CHUVADI_RATE_LIMIT_WINDOW_SECONDS", "900")),
)


def rate_limit_auth(request: Request) -> None:
    client_host = request.client.host if request.client else "unknown"
    auth_rate_limiter.check(client_host)


# ─── Auth / RBAC Dependencies ─────────────────────────────────────────────────

def _resolve_user_from_header(authorization: Optional[str]) -> Optional[dict[str, Any]]:
    token = extract_bearer_token(authorization)
    if not token:
        return None
    from .storage import db

    tok_hash = hash_token(token)
    user = db.get_session_user(tok_hash)
    if not user:
        raise AppError(401, "INVALID_SESSION", "Session expired or invalid.")
    user["_token_hash"] = tok_hash
    return user


def require_auth(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    token = extract_bearer_token(authorization)
    if not token:
        raise AppError(401, "UNAUTHORIZED", "Authentication required.")
    user = _resolve_user_from_header(authorization)
    assert user is not None
    return user


def get_optional_user(authorization: Optional[str] = Header(default=None)) -> Optional[dict[str, Any]]:
    token = extract_bearer_token(authorization)
    if not token:
        if is_auth_enforced():
            raise AppError(401, "UNAUTHORIZED", "Authentication required.")
        return None
    return _resolve_user_from_header(authorization)


def require_roles(*allowed_roles: str):
    def _dep(user: Optional[dict[str, Any]] = Depends(get_optional_user)) -> Optional[dict[str, Any]]:
        if user is None:
            return None
        if user["role"] not in allowed_roles:
            raise AppError(403, "FORBIDDEN", "Insufficient permissions.")
        return user

    return _dep
