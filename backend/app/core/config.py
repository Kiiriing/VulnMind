from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional

BACKEND_DIR = Path(__file__).resolve().parents[2]

try:  # optional: local development convenience (backend/.env)
    from dotenv import load_dotenv
except ImportError:  # pragma: no cover
    load_dotenv = None  # type: ignore[assignment]


def _load_local_env() -> None:
    """Load backend/.env without overriding real environment variables."""
    if load_dotenv is None:
        return
    candidate = BACKEND_DIR / ".env"
    if candidate.exists():
        load_dotenv(candidate, override=False)


def _env(name: str, default: Optional[str] = None) -> Optional[str]:
    value = os.environ.get(name)
    if value is None or value == "":
        return default
    return value


def _env_bool(name: str, default: bool) -> bool:
    value = _env(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _env_int(name: str, default: int) -> int:
    value = _env(name)
    if value is None:
        return default
    try:
        return int(value)
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    secret_key: str = ""
    data_dir: Path = field(default_factory=lambda: BACKEND_DIR / "data")
    database_url: str = ""
    cors_origins: List[str] = field(default_factory=list)
    admin_email: str = "admin@vulnhunter.local"
    admin_password: str = "admin12345"

    # Sandbox / tooling
    sandbox_mode: str = "auto"  # auto | docker | local
    sandbox_image: str = "vulnhunter/sandbox:latest"
    sandbox_network: str = "bridge"
    tool_timeout_seconds: int = 240
    tool_output_limit: int = 20000

    # Agent
    max_scan_steps: int = 30
    max_scan_seconds: int = 900
    llm_timeout_seconds: int = 120
    allow_private_targets: bool = False
    enable_exploitation_default: bool = True

    # Uploads
    max_upload_mb: int = 50
    max_extract_mb: int = 400
    max_indexed_files: int = 4000

    # Runtime
    inline_worker: bool = True
    worker_poll_seconds: float = 1.5
    lease_seconds: int = 120
    max_attempts: int = 3
    # 单容器内可同时消费队列的 Worker 线程数。任务多由 IO/模型等待主导，适度并发比串行更能吃满时间。
    worker_concurrency: int = 2
    # 单个账号同时处于 queued/running 的任务上限，避免一个账号把全局队列占满。
    max_pending_scans_per_user: int = 3
    # 全站待处理任务上限，保护单容器下有限的 CPU、磁盘与数据库写入能力。
    max_pending_scans_total: int = 50
    # 实时进度推送的轮询间隔；调大可明显降低 SSE 连接对数据库的查询压力。
    sse_poll_seconds: float = 2.0
    # 同一时刻允许执行多少条补丁生成，避免并发模型调用挤占请求线程与数据库连接。
    max_concurrent_patches: int = 1
    # SQLite 写锁等待时间；默认 8 秒在高并发写入时容易直接报 database is locked。
    db_busy_timeout_ms: int = 15000
    # PostgreSQL 连接池：保留连接与溢出连接，以及启动时是否按总预算预热连接。
    pg_pool_size: int = 5
    pg_max_overflow: int = 10
    pg_pool_timeout: int = 30
    pg_pool_prewarm: bool = True
    # 上传/解压的并行数量与磁盘余量保护。
    max_concurrent_uploads: int = 2
    min_free_disk_mb: int = 500
    # 队列最老等待时间 / Worker 心跳超过该值视为消费停滞，就绪探针据此返回 503。
    worker_stale_seconds: int = 180
    # 后端日志：按自然日写入 log_dir/vulnhunter-YYYY-MM-DD.log，保留天数 0 表示不自动清理。
    log_dir: Path = field(default_factory=lambda: BACKEND_DIR / "data" / "logs")
    log_level: str = "INFO"
    log_retention_days: int = 30

    # Pip 宠物：固定上线日期，仅计算该日期及之后的签到亲密度。
    pet_affection_start_date: str = "2026-12-19"

    # Served frontend build (optional)
    frontend_dist: Optional[Path] = None

    @property
    def upload_dir(self) -> Path:
        return self.data_dir / "uploads"

    @property
    def artifact_dir(self) -> Path:
        return self.data_dir / "artifacts"

    @property
    def workspace_dir(self) -> Path:
        return self.data_dir / "workspaces"

    @property
    def is_sqlite(self) -> bool:
        return self.database_url.startswith("sqlite")

    def ensure_dirs(self) -> None:
        for path in (self.data_dir, self.upload_dir, self.artifact_dir, self.workspace_dir, self.log_dir):
            path.mkdir(parents=True, exist_ok=True)


def _load_or_create_secret(data_dir: Path) -> str:
    """Keep a stable development secret so tokens and encrypted keys survive restarts."""
    configured = _env("VULNHUNTER_SECRET_KEY")
    if configured:
        return configured
    path = data_dir / ".secret_key"
    try:
        data_dir.mkdir(parents=True, exist_ok=True)
        if path.exists():
            value = path.read_text(encoding="utf-8").strip()
            if value:
                return value
        value = secrets.token_urlsafe(48)
        path.write_text(value, encoding="utf-8")
        return value
    except OSError:
        return "dev-only-change-me-" + secrets.token_urlsafe(8)


def load_settings() -> Settings:
    _load_local_env()
    data_dir = Path(_env("VULNHUNTER_DATA_DIR", str(BACKEND_DIR / "data"))).resolve()
    database_url = _env("VULNHUNTER_DATABASE_URL", "sqlite:///" + (data_dir / "vulnhunter.db").as_posix())
    origins = _env("VULNHUNTER_CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173")
    frontend_dist_env = _env("VULNHUNTER_FRONTEND_DIST")
    log_dir_env = _env("VULNHUNTER_LOG_DIR")
    log_dir = Path(log_dir_env).resolve() if log_dir_env else data_dir / "logs"
    return Settings(
        log_dir=log_dir,
        log_level=(_env("VULNHUNTER_LOG_LEVEL", "INFO") or "INFO").strip().upper(),
        log_retention_days=max(0, _env_int("VULNHUNTER_LOG_RETENTION_DAYS", 30)),
        secret_key=_load_or_create_secret(data_dir),
        data_dir=data_dir,
        database_url=database_url or "",
        cors_origins=[item.strip() for item in (origins or "").split(",") if item.strip()],
        admin_email=_env("VULNHUNTER_ADMIN_EMAIL", "admin@vulnhunter.local") or "admin@vulnhunter.local",
        admin_password=_env("VULNHUNTER_ADMIN_PASSWORD", "admin12345") or "admin12345",
        sandbox_mode=_env("VULNHUNTER_SANDBOX_MODE", "auto") or "auto",
        sandbox_image=_env("VULNHUNTER_SANDBOX_IMAGE", "vulnhunter/sandbox:latest") or "",
        sandbox_network=_env("VULNHUNTER_SANDBOX_NETWORK", "bridge") or "bridge",
        tool_timeout_seconds=_env_int("VULNHUNTER_TOOL_TIMEOUT", 240),
        tool_output_limit=_env_int("VULNHUNTER_TOOL_OUTPUT_LIMIT", 20000),
        max_scan_steps=_env_int("VULNHUNTER_MAX_STEPS", 30),
        max_scan_seconds=_env_int("VULNHUNTER_MAX_SCAN_SECONDS", 900),
        llm_timeout_seconds=_env_int("VULNHUNTER_LLM_TIMEOUT", 120),
        allow_private_targets=_env_bool("VULNHUNTER_ALLOW_PRIVATE_TARGETS", False),
        enable_exploitation_default=_env_bool("VULNHUNTER_ENABLE_EXPLOITATION", True),
        max_upload_mb=_env_int("VULNHUNTER_MAX_UPLOAD_MB", 50),
        max_extract_mb=_env_int("VULNHUNTER_MAX_EXTRACT_MB", 400),
        max_indexed_files=_env_int("VULNHUNTER_MAX_INDEXED_FILES", 4000),
        inline_worker=_env_bool("VULNHUNTER_INLINE_WORKER", True),
        worker_poll_seconds=float(_env("VULNHUNTER_WORKER_POLL", "1.5") or "1.5"),
        lease_seconds=_env_int("VULNHUNTER_LEASE_SECONDS", 120),
        max_attempts=_env_int("VULNHUNTER_MAX_ATTEMPTS", 3),
        worker_concurrency=max(1, min(_env_int("VULNHUNTER_WORKER_CONCURRENCY", 2), 8)),
        max_pending_scans_per_user=max(1, _env_int("VULNHUNTER_MAX_PENDING_SCANS", 3)),
        max_pending_scans_total=max(1, _env_int("VULNHUNTER_MAX_PENDING_TOTAL", 50)),
        sse_poll_seconds=max(0.5, float(_env("VULNHUNTER_SSE_POLL", "2.0") or "2.0")),
        max_concurrent_patches=max(1, _env_int("VULNHUNTER_MAX_CONCURRENT_PATCHES", 1)),
        db_busy_timeout_ms=max(1000, _env_int("VULNHUNTER_DB_BUSY_TIMEOUT_MS", 15000)),
        pg_pool_size=max(1, _env_int("VULNHUNTER_PG_POOL_SIZE", 5)),
        pg_max_overflow=max(0, _env_int("VULNHUNTER_PG_MAX_OVERFLOW", 10)),
        pg_pool_timeout=max(1, _env_int("VULNHUNTER_PG_POOL_TIMEOUT", 30)),
        pg_pool_prewarm=_env_bool("VULNHUNTER_PG_POOL_PREWARM", True),
        max_concurrent_uploads=max(1, _env_int("VULNHUNTER_MAX_CONCURRENT_UPLOADS", 2)),
        min_free_disk_mb=max(0, _env_int("VULNHUNTER_MIN_FREE_DISK_MB", 500)),
        worker_stale_seconds=max(30, _env_int("VULNHUNTER_WORKER_STALE_SECONDS", 180)),
        pet_affection_start_date=_env("VULNHUNTER_PET_AFFECTION_START_DATE", "2026-12-19")
        or "2026-12-19",
        frontend_dist=Path(frontend_dist_env).resolve() if frontend_dist_env else None,
    )


settings = load_settings()
settings.ensure_dirs()
