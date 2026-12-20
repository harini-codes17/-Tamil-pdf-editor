import asyncio
import contextlib
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from tamil_pdf_to_word.converter import TamilConversionError

from .config import (
    ALLOWED_ORIGINS,
    APP_NAME,
    APP_TITLE,
    APP_VERSION,
    CLEANUP_INTERVAL_SECONDS,
    FRONTEND_DIST_DIR,
    SERVE_STATIC,
)
from .routers import analysis, auth, documents, health, jobs, orchestrator, tamil, tools
from .security import AppError
from .services.orchestrator_service import ensure_default_agents
from .storage import db, run_ttl_cleanup


async def _ttl_reaper_loop() -> None:
    interval = max(10, CLEANUP_INTERVAL_SECONDS)
    while True:
        await asyncio.sleep(interval)
        try:
            await asyncio.to_thread(run_ttl_cleanup)
        except Exception:
            pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_default_agents()
    db.recover_stale_jobs()
    run_ttl_cleanup()
    reaper_task = asyncio.create_task(_ttl_reaper_loop())
    try:
        yield
    finally:
        reaper_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await reaper_task


app = FastAPI(
    title=APP_TITLE,
    version=APP_VERSION,
    description="Chuvadi Studio — Unified Document Intelligence, PDF Studio & Tamil Script Conversion API",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=[
        "Content-Disposition",
        "X-Request-Id",
        "X-Tamil-Conversion-Stats",
        "X-Original-Size",
        "X-Compressed-Size",
        "X-Saved-Percent",
        "X-Images-Recompressed",
        "X-Image-Count",
        "X-Replaced-Count",
        "X-PDFA-Report",
        "X-Redact-Stats",
        "X-Flatten-Stats",
        "X-OCR-Stats",
        "X-Flow-Report",
        "X-Editor-Stats",
        "X-PDF-Encrypted",
    ],
)


@app.middleware("http")
async def request_context_and_security_headers(request: Request, call_next):
    request_id = str(uuid.uuid4())
    request.state.request_id = request_id
    response = await call_next(request)
    response.headers.setdefault("X-Request-Id", request_id)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    if not request.url.path.startswith(("/docs", "/redoc", "/openapi.json")):
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob:; "
            "connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
        )
    return response


def _error_payload(code: str, message: str, details=None) -> dict:
    err: dict = {"code": code, "message": str(message)}
    if details is not None:
        err["details"] = jsonable_encoder(details, custom_encoder={BaseException: str})
    return {"detail": str(message), "error": err}


@app.exception_handler(AppError)
async def app_error_handler(_request: Request, exc: AppError):
    return JSONResponse(
        status_code=exc.status_code,
        content=_error_payload(exc.code, exc.message, exc.details),
        headers=exc.headers,
    )


@app.exception_handler(TamilConversionError)
async def tamil_error_handler(_request: Request, exc: TamilConversionError):
    return JSONResponse(
        status_code=exc.status_code,
        content=_error_payload(exc.code, exc.message, exc.details),
        headers=exc.headers,
    )


@app.exception_handler(HTTPException)
async def http_exception_handler(_request: Request, exc: HTTPException):
    msg = exc.detail if isinstance(exc.detail, str) else "Request failed."
    details = None if isinstance(exc.detail, str) else exc.detail
    return JSONResponse(
        status_code=exc.status_code,
        content=_error_payload(f"HTTP_{exc.status_code}", msg, details),
        headers=getattr(exc, "headers", None),
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(_request: Request, exc: RequestValidationError):
    return JSONResponse(
        status_code=400,
        content=_error_payload(
            "INVALID_REQUEST_PARAMS",
            "Request validation failed.",
            jsonable_encoder(exc.errors(), custom_encoder={BaseException: str}),
        ),
    )


@app.exception_handler(Exception)
async def safe_error_handler(_request: Request, _exc: Exception):
    return JSONResponse(
        status_code=500,
        content=_error_payload(
            "INTERNAL_ERROR",
            "An internal error occurred while processing the request.",
        ),
    )


app.include_router(health.router)
app.include_router(auth.router)
app.include_router(documents.router)
app.include_router(tools.router)
app.include_router(jobs.router)
app.include_router(orchestrator.router)
app.include_router(analysis.router)
app.include_router(tamil.router)


def _should_serve_static() -> bool:
    if SERVE_STATIC == "false":
        return False
    return (FRONTEND_DIST_DIR / "index.html").is_file()


if _should_serve_static():
    assets_dir = FRONTEND_DIST_DIR / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="frontend-assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str):
        if full_path.startswith("api/") or full_path == "api":
            raise AppError(404, "NOT_FOUND", f"Endpoint '/{full_path}' was not found.")
        dist_root = FRONTEND_DIST_DIR.resolve()
        candidate = (dist_root / full_path).resolve() if full_path else dist_root / "index.html"
        if candidate.is_file() and candidate.is_relative_to(dist_root):
            return FileResponse(str(candidate))
        return FileResponse(str(dist_root / "index.html"))
else:
    @app.get("/")
    def root():
        return {
            "name": APP_TITLE,
            "app": APP_NAME,
            "version": APP_VERSION,
            "docs": "/docs",
        }
