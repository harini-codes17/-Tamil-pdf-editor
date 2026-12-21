import hashlib
import json
import os
import shutil
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Optional

from .config import DB_PATH, JOB_TTL_SECONDS, SESSION_TTL_SECONDS, TEMP_STORAGE_DIR


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def iso_from_ts(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat().replace("+00:00", "Z")


class SessionStore:
    def __init__(self, root: Path = TEMP_STORAGE_DIR / "sessions", ttl: int = SESSION_TTL_SECONDS):
        self.root = Path(root)
        self.ttl = ttl
        self.root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def _safe_dir(self, doc_id: str) -> Path:
        if not doc_id or not doc_id.replace("-", "").isalnum():
            raise ValueError("Invalid document ID")
        try:
            uuid.UUID(doc_id)
        except ValueError:
            raise ValueError("Invalid document ID")
        root_resolved = self.root.resolve()
        d = (self.root / doc_id).resolve()
        if not d.is_relative_to(root_resolved) or d == root_resolved:
            raise ValueError("Unsafe document path")
        return d

    def create(self, pdf_bytes: bytes, filename: str, password: Optional[str] = None) -> dict:
        self.cleanup_expired()
        doc_id = uuid.uuid4().hex
        d = self._safe_dir(doc_id)
        d.mkdir(parents=True, exist_ok=True)
        (d / "document.pdf").write_bytes(pdf_bytes)
        pdf_sha256 = hashlib.sha256(pdf_bytes).hexdigest()
        now = time.time()
        meta = {
            "doc_id": doc_id,
            "filename": filename,
            "size": len(pdf_bytes),
            "pdf_sha256": pdf_sha256,
            "password": password or "",
            "created_at": now,
            "updated_at": now,
        }
        (d / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
        return meta

    def get_meta(self, doc_id: str) -> Optional[dict]:
        try:
            d = self._safe_dir(doc_id)
        except ValueError:
            return None
        mp = d / "meta.json"
        if not mp.exists():
            return None
        meta = json.loads(mp.read_text(encoding="utf-8"))
        if time.time() - meta.get("updated_at", 0) > self.ttl:
            self.delete(doc_id)
            return None
        return meta

    def get_pdf_bytes(self, doc_id: str) -> Optional[bytes]:
        meta = self.get_meta(doc_id)
        if not meta:
            return None
        p = self._safe_dir(doc_id) / "document.pdf"
        if not p.exists():
            return None
        return p.read_bytes()

    def _invalidate_paired_docx_locked(self, d: Path) -> None:
        for fname in ("paired.docx", "paired_docx_meta.json"):
            fp = d / fname
            if fp.exists():
                try:
                    fp.unlink()
                except OSError:
                    pass

    def update_pdf(self, doc_id: str, pdf_bytes: bytes, filename: Optional[str] = None) -> dict:
        with self._lock:
            meta = self.get_meta(doc_id)
            if not meta:
                raise FileNotFoundError("Document session not found or expired.")
            d = self._safe_dir(doc_id)
            self._invalidate_paired_docx_locked(d)
            (d / "document.pdf").write_bytes(pdf_bytes)
            meta["size"] = len(pdf_bytes)
            meta["pdf_sha256"] = hashlib.sha256(pdf_bytes).hexdigest()
            if filename:
                meta["filename"] = filename
            meta["updated_at"] = time.time()
            (d / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
            return meta

    def save_paired_docx(
        self,
        doc_id: str,
        docx_bytes: bytes,
        *,
        pdf_sha256: str,
        filename: str,
        stats: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        with self._lock:
            meta = self.get_meta(doc_id)
            if not meta:
                raise FileNotFoundError("Document session not found or expired.")
            d = self._safe_dir(doc_id)
            (d / "paired.docx").write_bytes(docx_bytes)
            paired_meta = {
                "filename": filename,
                "size_bytes": len(docx_bytes),
                "pdf_sha256": pdf_sha256,
                "stats": stats or {},
                "updated_at": time.time(),
            }
            (d / "paired_docx_meta.json").write_text(json.dumps(paired_meta), encoding="utf-8")
            return paired_meta

    def get_paired_docx(self, doc_id: str) -> Optional[tuple[bytes, dict[str, Any]]]:
        with self._lock:
            meta = self.get_meta(doc_id)
            if not meta:
                return None
            d = self._safe_dir(doc_id)
            docx_path = d / "paired.docx"
            meta_path = d / "paired_docx_meta.json"
            pdf_path = d / "document.pdf"
            if not docx_path.exists() or not meta_path.exists() or not pdf_path.exists():
                return None
            try:
                paired_meta = json.loads(meta_path.read_text(encoding="utf-8"))
                current_sha = hashlib.sha256(pdf_path.read_bytes()).hexdigest()
                if paired_meta.get("pdf_sha256") != current_sha:
                    self._invalidate_paired_docx_locked(d)
                    return None
                return docx_path.read_bytes(), paired_meta
            except Exception:
                return None

    def delete(self, doc_id: str) -> bool:
        try:
            d = self._safe_dir(doc_id)
        except ValueError:
            return False
        if d.exists():
            shutil.rmtree(d, ignore_errors=True)
            return True
        return False

    def cleanup_expired(self) -> int:
        if not self.root.exists():
            return 0
        removed = 0
        now = time.time()
        for child in self.root.iterdir():
            if not child.is_dir():
                continue
            mp = child / "meta.json"
            try:
                if mp.exists():
                    meta = json.loads(mp.read_text(encoding="utf-8"))
                    if now - meta.get("updated_at", 0) > self.ttl:
                        shutil.rmtree(child, ignore_errors=True)
                        removed += 1
                elif now - child.stat().st_mtime > self.ttl:
                    shutil.rmtree(child, ignore_errors=True)
                    removed += 1
            except Exception:
                continue
        return removed


class JobArtifactStore:
    def __init__(self, root: Path = TEMP_STORAGE_DIR / "artifacts"):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def _safe_artifact_path(self, key: str) -> Path:
        if not key or not key.replace("-", "").replace(".", "").isalnum():
            raise ValueError("Invalid artifact key")
        root_resolved = self.root.resolve()
        p = (self.root / key).resolve()
        if not p.is_relative_to(root_resolved) or p == root_resolved:
            raise ValueError("Unsafe artifact path")
        return p

    def put_object(self, data: bytes, ext: str = ".bin") -> tuple[str, int]:
        ext_clean = ext if ext.startswith(".") else f".{ext}"
        key = f"{uuid.uuid4().hex}{ext_clean}"
        path = self._safe_artifact_path(key)
        with self._lock:
            path.write_bytes(data)
        return key, len(data)

    def get_object(self, key: str) -> Optional[bytes]:
        try:
            path = self._safe_artifact_path(key)
        except ValueError:
            return None
        if not path.exists():
            return None
        return path.read_bytes()

    def delete_object(self, key: Optional[str]) -> bool:
        if not key:
            return False
        try:
            path = self._safe_artifact_path(key)
        except ValueError:
            return False
        if path.exists():
            try:
                path.unlink()
                return True
            except OSError:
                return False
        return False

    def cleanup_orphaned(self, active_keys: set[str], max_age_seconds: int = JOB_TTL_SECONDS) -> int:
        if not self.root.exists():
            return 0
        removed = 0
        now = time.time()
        for child in self.root.iterdir():
            if not child.is_file():
                continue
            if child.name not in active_keys:
                try:
                    if now - child.stat().st_mtime > max_age_seconds and child.name not in active_keys:
                        child.unlink()
                        removed += 1
                except OSError:
                    continue
        return removed


class SQLiteStore:
    def __init__(self, db_path: Path = DB_PATH):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=5.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA busy_timeout=5000;")
        conn.execute("PRAGMA foreign_keys=ON;")
        return conn

    @contextmanager
    def connection(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            conn = self._connect()
            try:
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()

    def _init_schema(self) -> None:
        with self.connection() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    email TEXT UNIQUE NOT NULL,
                    name TEXT NOT NULL,
                    role TEXT NOT NULL,
                    preferred_language TEXT NOT NULL,
                    password_hash TEXT NOT NULL,
                    password_salt TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    expires_at REAL NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY,
                    operation TEXT NOT NULL,
                    status TEXT NOT NULL,
                    original_filename TEXT NOT NULL,
                    output_filename TEXT NOT NULL,
                    content_type TEXT NOT NULL,
                    output_key TEXT,
                    output_size_bytes INTEGER,
                    stats_json TEXT,
                    error_message TEXT,
                    owner_user_id TEXT,
                    expires_at_ts REAL NOT NULL,
                    expires_at TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    completed_at TEXT
                );

                CREATE TABLE IF NOT EXISTS tamil_jobs (
                    id TEXT PRIMARY KEY,
                    status TEXT NOT NULL,
                    original_filename TEXT NOT NULL,
                    output_filename TEXT NOT NULL,
                    content_type TEXT NOT NULL,
                    output_key TEXT,
                    output_size_bytes INTEGER,
                    stats_json TEXT,
                    error_message TEXT,
                    owner_user_id TEXT,
                    expires_at_ts REAL NOT NULL,
                    expires_at TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    completed_at TEXT
                );

                CREATE TABLE IF NOT EXISTS agents (
                    slug TEXT PRIMARY KEY,
                    display_name TEXT NOT NULL,
                    specialty TEXT NOT NULL,
                    capabilities_json TEXT NOT NULL,
                    allowed_tools_json TEXT NOT NULL,
                    owned_paths_json TEXT NOT NULL,
                    max_concurrency INTEGER NOT NULL,
                    enabled INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS tasks (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    agent_slug TEXT,
                    status TEXT NOT NULL,
                    depends_on_json TEXT NOT NULL,
                    attempt_count INTEGER NOT NULL,
                    max_attempts INTEGER NOT NULL,
                    correlation_id TEXT NOT NULL,
                    output_summary TEXT,
                    last_error TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS approvals (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL,
                    gate_code TEXT NOT NULL,
                    action_description TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    risk_level TEXT NOT NULL,
                    affected_resources_json TEXT NOT NULL,
                    requested_by TEXT NOT NULL,
                    status TEXT NOT NULL,
                    decided_by TEXT,
                    decision_note TEXT,
                    decided_at TEXT,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS projects (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    target_url TEXT NOT NULL,
                    scope_summary TEXT NOT NULL,
                    objectives TEXT NOT NULL,
                    status TEXT NOT NULL,
                    created_by TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS project_permissions (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    ownership_type TEXT NOT NULL,
                    declaration_text TEXT NOT NULL,
                    evidence_reference TEXT NOT NULL,
                    allowed_methods_json TEXT NOT NULL,
                    status TEXT NOT NULL,
                    reviewed_by TEXT,
                    reviewed_at TEXT,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS evidence (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    title TEXT NOT NULL,
                    category TEXT NOT NULL,
                    source_ref TEXT NOT NULL,
                    content_summary TEXT NOT NULL,
                    submitted_by TEXT NOT NULL,
                    observed_at TEXT NOT NULL,
                    version INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS findings (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    evidence_id TEXT REFERENCES evidence(id) ON DELETE SET NULL,
                    category TEXT NOT NULL,
                    title TEXT NOT NULL,
                    description TEXT NOT NULL,
                    source_ref TEXT NOT NULL,
                    classification TEXT NOT NULL,
                    confidence TEXT NOT NULL,
                    agent_id TEXT,
                    verified_by TEXT,
                    verified_at TEXT,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS reports (
                    id TEXT PRIMARY KEY,
                    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                    title TEXT NOT NULL,
                    report_type TEXT NOT NULL,
                    format TEXT NOT NULL,
                    content TEXT NOT NULL,
                    evidence_ids_json TEXT NOT NULL,
                    generated_by TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS audit_events (
                    seq INTEGER PRIMARY KEY AUTOINCREMENT,
                    id TEXT NOT NULL,
                    project_id TEXT,
                    actor TEXT NOT NULL,
                    action TEXT NOT NULL,
                    target_type TEXT NOT NULL,
                    target_id TEXT NOT NULL,
                    outcome TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                """
            )

    def get_session_user(self, token_hash: str) -> Optional[dict[str, Any]]:
        now = time.time()
        with self.connection() as conn:
            row = conn.execute(
                """
                SELECT u.id, u.email, u.name, u.role, u.preferred_language, u.created_at, s.expires_at
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ?
                """,
                (token_hash,),
            ).fetchone()
            if not row:
                return None
            if float(row["expires_at"]) < now:
                conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
                return None
            return {
                "id": row["id"],
                "email": row["email"],
                "name": row["name"],
                "role": row["role"],
                "preferredLanguage": row["preferred_language"],
                "createdAt": row["created_at"],
            }

    def recover_stale_jobs(self) -> int:
        now_iso = utc_now_iso()
        total = 0
        with self.connection() as conn:
            for table in ("jobs", "tamil_jobs"):
                cur = conn.execute(
                    f"""
                    UPDATE {table}
                    SET status = 'failed',
                        error_message = 'Interrupted by server restart',
                        completed_at = ?
                    WHERE status IN ('queued', 'processing')
                    """,
                    (now_iso,),
                )
                total += cur.rowcount
        return total

    def purge_expired_rows(self) -> tuple[int, list[str]]:
        now = time.time()
        purged = 0
        keys_to_delete: list[str] = []
        with self.connection() as conn:
            cur_sess = conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
            purged += cur_sess.rowcount
            for table in ("jobs", "tamil_jobs"):
                rows = conn.execute(
                    f"SELECT id, output_key FROM {table} WHERE expires_at_ts < ?",
                    (now,),
                ).fetchall()
                for r in rows:
                    if r["output_key"]:
                        keys_to_delete.append(r["output_key"])
                if rows:
                    cur = conn.execute(f"DELETE FROM {table} WHERE expires_at_ts < ?", (now,))
                    purged += cur.rowcount
        return purged, keys_to_delete

    def active_artifact_keys(self) -> set[str]:
        keys: set[str] = set()
        with self.connection() as conn:
            for table in ("jobs", "tamil_jobs"):
                rows = conn.execute(
                    f"SELECT output_key FROM {table} WHERE output_key IS NOT NULL AND status != 'deleted'"
                ).fetchall()
                for r in rows:
                    if r["output_key"]:
                        keys.add(r["output_key"])
        return keys


db = SQLiteStore()
store = SessionStore()
artifact_store = JobArtifactStore()


def run_ttl_cleanup() -> dict[str, int]:
    sessions_removed = store.cleanup_expired()
    rows_removed, expired_keys = db.purge_expired_rows()
    for k in expired_keys:
        artifact_store.delete_object(k)
    active_keys = db.active_artifact_keys()
    orphans_removed = artifact_store.cleanup_orphaned(active_keys)
    return {
        "sessions_removed": sessions_removed,
        "db_rows_removed": rows_removed,
        "artifacts_removed": len(expired_keys) + orphans_removed,
    }
