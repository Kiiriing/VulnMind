from __future__ import annotations

import logging
import os
import signal
import socket
import threading
import time
from datetime import timedelta
from typing import Any, Dict, Optional

from sqlalchemy import func
from sqlalchemy.exc import IntegrityError

from app.core.config import settings
from app.core.db import init_db, session_scope
from app.core.logging import setup_logging
from app.models import SCAN_FAILED, SCAN_QUEUED, SCAN_RUNNING, Scan, ScanEvent, utcnow
from app.services.agent import run_scan

logger = logging.getLogger(__name__)

# 供健康检查判断队列是否真的有消费者。所有 Worker 线程共用同一份状态，
# 独立心跳线程在长任务执行期间也会持续刷新，避免「正在跑长任务」被误判为 Worker 失效。
_worker_state: Dict[str, Any] = {
    "last_beat": 0.0,
    "threads": 0,
    "started_at": 0.0,
    "consumers": [],
}

_requeue_lock = threading.Lock()
_last_requeue = 0.0
_REQUEUE_INTERVAL_SECONDS = 10.0


def worker_id() -> str:
    return "{}:{}:{}".format(socket.gethostname(), os.getpid(), threading.get_ident())


def _next_seq(session, scan_id: str) -> int:
    value = session.query(func.max(ScanEvent.seq)).filter(ScanEvent.scan_id == scan_id).scalar()
    return int(value or 0) + 1


def append_event(session, scan_id: str, kind: str, message: str, payload: Optional[dict] = None) -> ScanEvent:
    """以最大序号 +1 追加事件，并在唯一约束冲突时重试。

    用户取消、重试与 Worker 写事件可能在不同事务里同时计算序号；单靠 `MAX(seq)+1`
    会撞上 `uq_scan_events_seq`。这里在冲突时回滚并重新读取序号，保证不会因竞态直接 500。
    """
    last_exc: Optional[Exception] = None
    for attempt in range(5):
        event = ScanEvent(
            scan_id=scan_id,
            seq=_next_seq(session, scan_id),
            kind=kind,
            message=message,
            payload=payload or {},
        )
        session.add(event)
        try:
            session.commit()
            return event
        except IntegrityError as exc:  # pragma: no cover - 依赖真实并发触发
            last_exc = exc
            session.rollback()
            time.sleep(0.02 * (attempt + 1))
    raise RuntimeError("写入审查事件失败（序号冲突）") from last_exc


def worker_status() -> Dict[str, Any]:
    last = float(_worker_state.get("last_beat") or 0.0)
    age = time.time() - last if last else None
    consumers = _worker_state.get("consumers") or []
    # 只有消费线程本身存活、且心跳新鲜，才算 Worker 在线。
    # 否则仅靠心跳线程刷新会把「消费线程已退出」误报为在线。
    consumers_alive = bool(consumers) and all(thread.is_alive() for thread in consumers)
    threshold = float(settings.worker_stale_seconds)
    alive = age is not None and age < threshold and consumers_alive
    return {
        "alive": alive,
        "concurrency": int(_worker_state.get("threads") or 0),
        "consumers_alive": consumers_alive,
        "last_heartbeat_seconds": round(age, 1) if age is not None else None,
    }


def requeue_expired(session) -> int:
    now = utcnow()
    rows = (
        session.query(Scan)
        .filter(Scan.status == SCAN_RUNNING, Scan.lease_until.isnot(None), Scan.lease_until < now)
        .all()
    )
    count = 0
    for scan in rows:
        if int(scan.attempts or 0) >= settings.max_attempts:
            scan.status = SCAN_FAILED
            scan.stage = "已停止"
            scan.error = "Worker 中断且超过重试上限"
            scan.stopped_reason = scan.error
            scan.finished_at = now
            kind, message = "error", "租约过期且超过重试上限，任务已失败"
        else:
            scan.status = SCAN_QUEUED
            scan.stage = "重新排队"
            scan.lease_until = None
            scan.worker_id = ""
            kind, message = "warning", "上一个 Worker 中断，任务重新排队"
        session.add(
            ScanEvent(scan_id=scan.id, seq=_next_seq(session, scan.id), kind=kind, message=message, payload={})
        )
        count += 1
    if count:
        session.commit()
    return count


def _requeue_expired_throttled(session) -> int:
    """多个 Worker 线程会同时轮询，没必要每次领取都全表扫描过期租约。"""
    global _last_requeue
    now = time.monotonic()
    if now - _last_requeue < _REQUEUE_INTERVAL_SECONDS:
        return 0
    if not _requeue_lock.acquire(blocking=False):
        return 0
    try:
        if time.monotonic() - _last_requeue < _REQUEUE_INTERVAL_SECONDS:
            return 0
        _last_requeue = time.monotonic()
        return requeue_expired(session)
    finally:
        _requeue_lock.release()


def claim_next(session, worker: str) -> Optional[str]:
    _requeue_expired_throttled(session)
    query = session.query(Scan).filter(Scan.status == SCAN_QUEUED).order_by(Scan.created_at)
    if not settings.is_sqlite:
        query = query.with_for_update(skip_locked=True)
    scan = query.first()
    if scan is None:
        return None
    updated = (
        session.query(Scan)
        .filter(Scan.id == scan.id, Scan.status == SCAN_QUEUED)
        .update(
            {
                Scan.status: SCAN_RUNNING,
                Scan.stage: "领取中",
                Scan.worker_id: worker,
                Scan.lease_until: utcnow() + timedelta(seconds=settings.lease_seconds),
            },
            synchronize_session=False,
        )
    )
    if not updated:
        session.rollback()
        return None
    session.commit()
    return scan.id


def worker_loop(stop_event: threading.Event, worker: Optional[str] = None) -> None:
    name = worker or worker_id()
    while not stop_event.is_set():
        claimed = None
        try:
            with session_scope() as session:
                claimed = claim_next(session, name)
        except Exception as exc:
            logger.warning("领取任务失败：%s", exc)
            stop_event.wait(2)
            continue
        if not claimed:
            stop_event.wait(settings.worker_poll_seconds)
            continue
        logger.info("领取审查任务：scan=%s worker=%s", claimed, name)
        try:
            run_scan(claimed, name)
        except Exception as exc:  # pragma: no cover - defensive
            logger.exception("审查任务执行异常：scan=%s", claimed)
            with session_scope() as session:
                scan = session.get(Scan, claimed)
                if scan is not None and scan.status not in ("completed", "failed", "cancelled"):
                    scan.status = SCAN_FAILED
                    scan.error = "Worker 异常：{}".format(exc)
                    scan.stage = "已停止"
                    scan.finished_at = utcnow()
                    session.add(
                        ScanEvent(
                            scan_id=scan.id,
                            seq=_next_seq(session, scan.id),
                            kind="error",
                            message=scan.error,
                            payload={},
                        )
                    )


def run_workers(stop_event: threading.Event, count: Optional[int] = None) -> None:
    """在单容器内启动多个 Worker 线程共享同一队列，并维持心跳供健康检查使用。"""
    total = max(1, int(count or settings.worker_concurrency))
    _worker_state["threads"] = total
    _worker_state["started_at"] = time.time()
    _worker_state["last_beat"] = time.time()
    consumers = [
        threading.Thread(
            target=worker_loop,
            args=(stop_event,),
            daemon=True,
            name="vh-worker-{}".format(index),
        )
        for index in range(total)
    ]
    _worker_state["consumers"] = consumers

    def _heartbeat() -> None:
        while not stop_event.is_set():
            _worker_state["last_beat"] = time.time()
            stop_event.wait(3.0)

    threading.Thread(target=_heartbeat, daemon=True, name="vh-worker-heartbeat").start()
    for thread in consumers:
        thread.start()


def main() -> None:
    setup_logging()
    init_db()
    stop = threading.Event()

    def _handle(signum, frame):  # pragma: no cover
        stop.set()

    try:
        signal.signal(signal.SIGINT, _handle)
        signal.signal(signal.SIGTERM, _handle)
    except ValueError:
        pass
    name = worker_id()
    logger.info("Worker 启动：%s concurrency=%d", name, settings.worker_concurrency)
    run_workers(stop, settings.worker_concurrency)
    stop.wait()
    logger.info("Worker 停止：%s", name)


if __name__ == "__main__":
    main()
