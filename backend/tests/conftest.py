from __future__ import annotations

import asyncio
import io
import os
import shutil
import sys
import tempfile
import uuid
from pathlib import Path
from typing import Any, Optional

import httpx
import pymupdf
import pytest
from PIL import Image, ImageDraw

WORKSPACE_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = WORKSPACE_ROOT / "backend"
SAMPLES_DIR = WORKSPACE_ROOT / "samples"

if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

_TEST_TEMP_DIR = Path(tempfile.mkdtemp(prefix="chuvadi_pytest_"))
os.environ["CHUVADI_TEMP_DIR"] = str(_TEST_TEMP_DIR)
os.environ["CHUVADI_DB_PATH"] = str(_TEST_TEMP_DIR / "chuvadi_test.db")
os.environ["CHUVADI_DISABLE_RATE_LIMIT"] = "1"
os.environ["CHUVADI_SERVE_STATIC"] = "false"

from app.main import app  # noqa: E402
from app.storage import db  # noqa: E402


class AsgiTestClient:
    """In-process ASGI client over httpx.AsyncClient + ASGITransport (compatible with httpx 0.28.x)."""

    def __init__(self, runner: asyncio.Runner, client: httpx.AsyncClient):
        self._runner = runner
        self._client = client

    def request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        return self._runner.run(self._client.request(method, url, **kwargs))

    def get(self, url: str, **kwargs: Any) -> httpx.Response:
        return self.request("GET", url, **kwargs)

    def post(self, url: str, **kwargs: Any) -> httpx.Response:
        return self.request("POST", url, **kwargs)

    def patch(self, url: str, **kwargs: Any) -> httpx.Response:
        return self.request("PATCH", url, **kwargs)

    def put(self, url: str, **kwargs: Any) -> httpx.Response:
        return self.request("PUT", url, **kwargs)

    def delete(self, url: str, **kwargs: Any) -> httpx.Response:
        return self.request("DELETE", url, **kwargs)


@pytest.fixture(scope="session")
def client():
    async def _startup():
        cm = app.router.lifespan_context(app)
        await cm.__aenter__()
        ac = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
        )
        await ac.__aenter__()
        return cm, ac

    async def _shutdown(cm, ac):
        await ac.__aexit__(None, None, None)
        await cm.__aexit__(None, None, None)

    with asyncio.Runner() as runner:
        cm, ac = runner.run(_startup())
        try:
            yield AsgiTestClient(runner, ac)
        finally:
            runner.run(_shutdown(cm, ac))
            shutil.rmtree(_TEST_TEMP_DIR, ignore_errors=True)


def unique_email(prefix: str = "user") -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}@chuvadi.test"


def register_user(
    client: AsgiTestClient,
    *,
    email: Optional[str] = None,
    name: str = "Test Operator",
    password: str = "ChuvadiPass123!",
    preferred_language: str = "en",
    role: Optional[str] = None,
) -> dict[str, Any]:
    target_email = email or unique_email()
    res = client.post(
        "/api/v1/auth/register",
        json={
            "email": target_email,
            "name": name,
            "password": password,
            "preferredLanguage": preferred_language,
        },
    )
    assert res.status_code == 201, f"Register failed: {res.status_code} {res.text}"
    body = res.json()
    if role and role != "user":
        with db.connection() as conn:
            conn.execute("UPDATE users SET role = ? WHERE id = ?", (role, body["user"]["id"]))
        body["user"]["role"] = role
    return {
        "user": body["user"],
        "token": body["token"],
        "headers": {"Authorization": f"Bearer {body['token']}"},
        "password": password,
    }


def make_text_pdf(
    pages: list[str],
    *,
    width: float = 595.0,
    height: float = 842.0,
    title: str = "Synthetic Test PDF",
) -> bytes:
    doc = pymupdf.open()
    try:
        for text in pages:
            page = doc.new_page(width=width, height=height)
            page.insert_textbox(
                pymupdf.Rect(48, 48, width - 48, height - 48),
                text,
                fontsize=12,
                fontname="helv",
            )
        doc.set_metadata({"title": title, "author": "Chuvadi QA"})
        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()


def make_png_bytes(width: int = 240, height: int = 160, color: tuple[int, int, int] = (22, 120, 180)) -> bytes:
    im = Image.new("RGB", (width, height), color)
    draw = ImageDraw.Draw(im)
    draw.rectangle((20, 20, width - 20, height - 20), outline=(255, 255, 255), width=4)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def make_image_pdf(width: float = 400.0, height: float = 300.0) -> bytes:
    """Create a PDF containing an embedded image and NO text layer (simulating a scan)."""
    png = make_png_bytes(320, 240, (240, 240, 240))
    doc = pymupdf.open()
    try:
        page = doc.new_page(width=width, height=height)
        page.insert_image(pymupdf.Rect(20, 20, width - 20, height - 20), stream=png)
        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()


def make_pdf_with_annotation(text: str = "Annotated page") -> bytes:
    doc = pymupdf.open()
    try:
        page = doc.new_page()
        page.insert_text(pymupdf.Point(50, 80), text, fontsize=12)
        page.add_text_annot(pymupdf.Point(100, 100), "Sticky note comment")
        return doc.tobytes(garbage=3, deflate=True)
    finally:
        doc.close()


@pytest.fixture(scope="session")
def sample_english_bytes() -> bytes:
    return (SAMPLES_DIR / "sample_english.pdf").read_bytes()


@pytest.fixture(scope="session")
def sample_tamil_bytes() -> bytes:
    return (SAMPLES_DIR / "sample_tamil.pdf").read_bytes()
