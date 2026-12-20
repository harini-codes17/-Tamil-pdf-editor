import time
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field, field_validator

from ..config import AUTH_SESSION_TTL_SECONDS, SUPPORTED_LANGUAGES
from ..security import (
    AppError,
    generate_token,
    hash_password,
    hash_token,
    rate_limit_auth,
    require_auth,
    verify_password,
)
from ..storage import db, iso_from_ts, utc_now_iso

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


class RegisterRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=254)
    name: str = Field(..., min_length=2, max_length=100)
    password: str = Field(..., min_length=8, max_length=128)
    preferredLanguage: str = Field(default="en")

    @field_validator("email")
    @classmethod
    def validate_email(cls, v: str) -> str:
        cleaned = v.strip().lower()
        if "@" not in cleaned or "." not in cleaned.split("@", 1)[-1] or len(cleaned.split("@")) != 2:
            raise ValueError("Invalid email address.")
        return cleaned

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        cleaned = v.strip()
        if len(cleaned) < 2:
            raise ValueError("Name must be at least 2 characters.")
        return cleaned

    @field_validator("preferredLanguage")
    @classmethod
    def validate_lang(cls, v: str) -> str:
        cleaned = (v or "en").strip().lower()
        if cleaned not in SUPPORTED_LANGUAGES:
            raise ValueError(f"Unsupported language '{v}'.")
        return cleaned


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=254)
    password: str = Field(..., min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: str) -> str:
        return v.strip().lower()


def _issue_session(user_id: str) -> tuple[str, str]:
    raw_token = generate_token()
    tok_hash = hash_token(raw_token)
    expires_ts = time.time() + AUTH_SESSION_TTL_SECONDS
    with db.connection() as conn:
        conn.execute(
            "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
            (tok_hash, user_id, expires_ts, utc_now_iso()),
        )
    return raw_token, iso_from_ts(expires_ts)


def _public_user(row) -> dict:
    return {
        "id": row["id"],
        "email": row["email"],
        "name": row["name"],
        "role": row["role"],
        "preferredLanguage": row["preferred_language"],
        "createdAt": row["created_at"],
    }


@router.post("/register", status_code=201, dependencies=[Depends(rate_limit_auth)])
def register(payload: RegisterRequest):
    pwd_hash, pwd_salt = hash_password(payload.password)
    uid = str(uuid.uuid4())
    created_at = utc_now_iso()

    with db.connection() as conn:
        existing = conn.execute("SELECT 1 FROM users WHERE email = ?", (payload.email,)).fetchone()
        if existing:
            raise AppError(409, "EMAIL_EXISTS", "An account with this email already exists.")
        conn.execute(
            """
            INSERT INTO users (id, email, name, role, preferred_language, password_hash, password_salt, created_at)
            VALUES (?, ?, ?, 'user', ?, ?, ?, ?)
            """,
            (uid, payload.email, payload.name, payload.preferredLanguage, pwd_hash, pwd_salt, created_at),
        )
        user_row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()

    token, expires_at = _issue_session(uid)
    return {
        "user": _public_user(user_row),
        "token": token,
        "expiresAt": expires_at,
    }


@router.post("/login", dependencies=[Depends(rate_limit_auth)])
def login(payload: LoginRequest):
    with db.connection() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (payload.email,)).fetchone()
    if not row or not verify_password(payload.password, row["password_hash"], row["password_salt"]):
        raise AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.")
    token, expires_at = _issue_session(row["id"])
    return {
        "user": _public_user(row),
        "token": token,
        "expiresAt": expires_at,
    }


@router.post("/refresh", dependencies=[Depends(rate_limit_auth)])
def refresh(user: dict = Depends(require_auth)):
    tok_hash = user.get("_token_hash")
    if tok_hash:
        with db.connection() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (tok_hash,))
    token, expires_at = _issue_session(user["id"])
    pub = {k: v for k, v in user.items() if not k.startswith("_")}
    return {
        "user": pub,
        "token": token,
        "expiresAt": expires_at,
    }


@router.post("/logout", status_code=204, dependencies=[Depends(rate_limit_auth)])
def logout(user: dict = Depends(require_auth)):
    tok_hash = user.get("_token_hash")
    if tok_hash:
        with db.connection() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (tok_hash,))
    return Response(status_code=204)


@router.get("/me")
def me(user: dict = Depends(require_auth)):
    pub = {k: v for k, v in user.items() if not k.startswith("_")}
    return {"user": pub}
