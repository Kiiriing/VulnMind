from __future__ import annotations

import asyncio
import logging
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import func, text
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api import account, admin, auth, feedback, findings, notifications, pet, points, projects, scans, usage
from app.api import settings as settings_api
from app.core.config import settings
from app.core.db import init_db, prewarm_pool, session_scope
from app.core.logging import setup_logging
from app.core.security import hash_password
from app.models import SCAN_QUEUED, Scan, User, utcnow
from app.services.sandbox import sandbox
from app.worker import run_workers, worker_status

setup_logging()
logger = logging.getLogger(__name__)
access_logger = logging.getLogger("vulnhunter.access")


def _seed_admin() -> None:
    with session_scope() as session:
        if session.query(User).count() == 0:
            session.add(
                User(
                    email=settings.admin_email.strip().lower(),
                    name="管理员",
                    password_hash=hash_password(settings.admin_password),
                )
            )


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("正在初始化数据库与 Worker...")
    init_db()
    _seed_admin()
    prewarm_pool()
    stop_event = threading.Event()
    app.state.worker_stop = stop_event
    if settings.inline_worker:
        run_workers(stop_event, settings.worker_concurrency)
    logger.info("API 启动完成：sandbox=%s", sandbox.active_mode())
    if not sandbox.docker_available():
        logger.warning("未检测到 Docker，工具将回退到本地二进制")
    try:
        yield
    except asyncio.CancelledError:
        # uvicorn 在 Windows 收到退出信号并优雅关闭时会取消 lifespan 任务；
        # 应用已完成收尾，这里抑制取消异常，避免被 Starlette 误报为 shutdown failed。
        pass
    finally:
        stop_event.set()
        logger.info("API 已停止")


class AccessLogMiddleware:
    """记录 HTTP 请求耗时与状态码；SSE 流式响应直接透传，不缓冲响应体。"""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        started = time.perf_counter()
        method = str(scope.get("method") or "-")
        path = str(scope.get("path") or "-")
        client = scope.get("client")
        client_host = client[0] if client else "-"
        status_code = 500

        async def send_wrapper(message: Message) -> None:
            nonlocal status_code
            if message.get("type") == "http.response.start":
                status_code = int(message.get("status") or 500)
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception as exc:
            elapsed_ms = (time.perf_counter() - started) * 1000
            access_logger.error(
                "%s %s -> 500 %.1fms client=%s error=%s",
                method,
                path,
                elapsed_ms,
                client_host,
                exc,
            )
            raise
        else:
            elapsed_ms = (time.perf_counter() - started) * 1000
            if path in ("/api/health", "/api/health/ready"):
                access_logger.debug(
                    "%s %s -> %d %.1fms client=%s",
                    method,
                    path,
                    status_code,
                    elapsed_ms,
                    client_host,
                )
            else:
                access_logger.info(
                    "%s %s -> %d %.1fms client=%s",
                    method,
                    path,
                    status_code,
                    elapsed_ms,
                    client_host,
                )


app = FastAPI(
    title="VulnHunter AI",
    version="0.1.0",
    description="自主安全审查与补丁工作台",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins or ["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition"],
)
app.add_middleware(AccessLogMiddleware)

app.include_router(auth.router)
app.include_router(projects.router)
app.include_router(scans.router)
app.include_router(findings.router)
app.include_router(settings_api.router)
app.include_router(usage.router)
app.include_router(account.router)
app.include_router(points.router)
app.include_router(pet.router)
app.include_router(notifications.router)
app.include_router(feedback.router)
app.include_router(admin.router)


@app.get("/api/health")
def health() -> dict:
    """存活探针：进程能响应即返回 200，不因业务降级而重启容器。"""
    payload, _ready = _health_snapshot()
    return payload


@app.get("/api/health/ready")
def readiness() -> JSONResponse:
    """就绪探针：数据库、队列消费与积压等待任一异常时返回 503。"""
    payload, ready = _health_snapshot()
    payload["status"] = "ok" if ready else "degraded"
    return JSONResponse(payload, status_code=200 if ready else 503)


def _health_snapshot():
    db_ok = True
    queue_pending = 0
    oldest_wait = None
    try:
        with session_scope() as session:
            session.execute(text("SELECT 1"))
            queue_pending = int(
                session.query(func.count(Scan.id)).filter(Scan.status == SCAN_QUEUED).scalar() or 0
            )
            oldest = (
                session.query(func.min(Scan.created_at)).filter(Scan.status == SCAN_QUEUED).scalar()
            )
            if oldest is not None:
                naive = oldest.replace(tzinfo=None) if getattr(oldest, "tzinfo", None) else oldest
                oldest_wait = round(max(0.0, (utcnow() - naive).total_seconds()), 1)
    except Exception:
        db_ok = False
    info = sandbox.status()
    worker = worker_status()
    # 只有 API 进程内嵌 Worker 时才能确认消费者是否存活；独立 Worker 容器由编排层负责。
    consumer_stalled = settings.inline_worker and queue_pending > 0 and not worker["alive"]
    queue_stuck = (
        oldest_wait is not None and oldest_wait > settings.worker_stale_seconds * 4
    )
    ready = db_ok and not consumer_stalled and not queue_stuck
    payload = {
        "status": "ok" if ready else "degraded",
        "database": "ok" if db_ok else "error",
        "sandbox": info,
        "model_protocol": "openai-compatible",
        "version": app.version,
        "queue": {
            "pending": queue_pending,
            "oldest_wait_seconds": oldest_wait,
            "consumer_ok": worker["alive"] if settings.inline_worker else None,
            "worker_alive": worker["alive"],
            "worker_concurrency": worker["concurrency"],
        },
    }
    return payload, ready


dist = settings.frontend_dist
if dist is not None and (Path(dist) / "index.html").exists():
    assets = Path(dist) / "assets"
    if assets.exists():
        app.mount("/assets", StaticFiles(directory=str(assets)), name="assets")

    @app.get("/{full_path:path}")
    def spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")
        candidate = Path(dist) / full_path
        if full_path and candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(Path(dist) / "index.html"))
