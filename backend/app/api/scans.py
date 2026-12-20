from __future__ import annotations

import asyncio
import json
import shutil
import threading
from pathlib import Path
from typing import AsyncGenerator, List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, PlainTextResponse, StreamingResponse
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.api.deps import audit, current_user, get_db, get_scan
from app.core.config import settings
from app.core.db import session_scope
from app.models import (
    MODEL_SOURCE_BUILTIN,
    SCAN_CANCELLED,
    SCAN_COMPLETED,
    SCAN_FAILED,
    SCAN_QUEUED,
    SCAN_RUNNING,
    Finding,
    Patch,
    Project,
    Scan,
    ScanEvent,
    ScanStep,
    SourceMatch,
    SourceVersion,
    User,
    Verification,
    utcnow,
)
from app.schemas import (
    ScanCreateIn,
    ScanDetailOut,
    ScanEventOut,
    ScanOut,
    ScanStepOut,
)
from app.services.model_access import resolve_model
from app.services.points import get_balance
from app.services.sandbox import sandbox
from app.services.targets import TargetRejected, resolve_target
from app.worker import append_event

router = APIRouter(prefix="/api/scans", tags=["scans"])

TERMINAL = {SCAN_COMPLETED, SCAN_FAILED, SCAN_CANCELLED}

# 单容器下 API 只有一个进程，用进程内锁把「检查配额 + 插入任务」串行化，
# 避免并发提交同时通过计数检查而突破上限。
_admission_lock = threading.Lock()


def _scoped_key(user_id: str, key: str) -> str:
    """幂等键按账号隔离存储，与「只在本账号内查询」的语义和唯一约束保持一致。"""
    return ("{}:{}".format(user_id, key))[:120]


def _pending_counts(session: Session, user_id: str, exclude_id: Optional[str] = None):
    active = (SCAN_QUEUED, SCAN_RUNNING)
    per_user_query = (
        session.query(func.count(Scan.id))
        .join(Project, Project.id == Scan.project_id)
        .filter(Project.owner_id == user_id, Scan.status.in_(active))
    )
    total_query = session.query(func.count(Scan.id)).filter(Scan.status.in_(active))
    if exclude_id:
        per_user_query = per_user_query.filter(Scan.id != exclude_id)
        total_query = total_query.filter(Scan.id != exclude_id)
    return int(per_user_query.scalar() or 0), int(total_query.scalar() or 0)


def _quota_error(per_user: int, total: int) -> Optional[HTTPException]:
    if per_user >= settings.max_pending_scans_per_user:
        return HTTPException(
            status_code=429,
            detail="本账号待处理任务已达上限（{} 个），请等待已有任务完成后再提交".format(
                settings.max_pending_scans_per_user
            ),
        )
    if total >= settings.max_pending_scans_total:
        return HTTPException(
            status_code=503,
            detail="系统待处理任务已满，请稍后重试",
            headers={"Retry-After": "30"},
        )
    return None


def _scan_matches(scan: Scan, mode: str, target_url: Optional[str], source_version_id: Optional[str], objective: str) -> bool:
    return (
        scan.mode == mode
        and (scan.target_url or "") == (target_url or "")
        and (scan.source_version_id or "") == (source_version_id or "")
        and (scan.objective or "") == objective
    )


def _finding_counts(session: Session, scan_ids: List[str]) -> dict:
    if not scan_ids:
        return {}
    rows = (
        session.query(Finding.scan_id, func.count(Finding.id))
        .filter(Finding.scan_id.in_(scan_ids))
        .group_by(Finding.scan_id)
        .all()
    )
    return {scan_id: int(count) for scan_id, count in rows}


def _serialize_scan(session: Session, scan: Scan, finding_count: Optional[int] = None) -> ScanOut:
    item = ScanOut.model_validate(scan)
    if finding_count is None:
        finding_count = int(
            session.query(func.count(Finding.id)).filter(Finding.scan_id == scan.id).scalar() or 0
        )
    item.finding_count = finding_count
    return item


def _ensure_project(session: Session, user: User, project_id: Optional[str], name: str) -> Project:
    if project_id:
        project = session.get(Project, project_id)
        if project is None or project.owner_id != user.id:
            raise HTTPException(status_code=404, detail="项目不存在")
        return project
    project = Project(owner_id=user.id, name=name or "默认项目")
    session.add(project)
    session.commit()
    return project


@router.post("", response_model=ScanOut)
def create_scan(
    payload: ScanCreateIn,
    idempotency_key: Optional[str] = Header(default=None, alias="Idempotency-Key"),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> ScanOut:
    mode = (payload.mode or "web").lower()
    if mode not in ("web", "source"):
        raise HTTPException(status_code=400, detail="mode 只能是 web 或 source")
    if not payload.authorization_confirmed:
        raise HTTPException(status_code=400, detail="需要先确认你拥有对该目标的测试授权")

    target_url = None
    source_version: Optional[SourceVersion] = None
    if mode == "web":
        if not payload.target_url:
            raise HTTPException(status_code=400, detail="请填写目标网址")
        try:
            target_url = resolve_target(payload.target_url).url
        except TargetRejected as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    else:
        if not payload.source_version_id:
            raise HTTPException(status_code=400, detail="请选择要审查的源码版本")
        source_version = session.get(SourceVersion, payload.source_version_id)
        if source_version is None:
            raise HTTPException(status_code=404, detail="源码版本不存在")
        project = session.get(Project, source_version.project_id)
        if project is None or project.owner_id != user.id:
            raise HTTPException(status_code=404, detail="源码版本不存在")

    project_name = payload.project_name or (
        (target_url.split("//")[-1].split("/")[0] if target_url else "") or "源码审查"
    )
    source_version_id = source_version.id if source_version else None
    objective = payload.objective.strip()
    scoped_key = _scoped_key(user.id, idempotency_key) if idempotency_key else None

    options = dict(payload.options or {})
    options.setdefault("enable_exploitation", settings.enable_exploitation_default)
    options["max_steps"] = max(3, min(int(options.get("max_steps", settings.max_scan_steps)), 30))

    # 隔离不可用时给出与界面一致的可读提示，而不是等到 Worker 执行阶段才失败。
    if (
        mode == "web"
        and options.get("enable_exploitation")
        and settings.sandbox_mode == "docker"
        and not sandbox.image_available()
    ):
        raise HTTPException(
            status_code=503,
            detail="当前环境无法启动隔离沙箱：请先准备沙箱镜像，或关闭「利用验证」后重试",
        )

    # 幂等查询、配额检查、项目创建与任务插入放在同一临界区，避免并发提交突破上限或重复入队。
    with _admission_lock:
        if scoped_key:
            existing = (
                session.query(Scan).filter(Scan.idempotency_key == scoped_key).one_or_none()
            )
            if existing is not None:
                if not _scan_matches(existing, mode, target_url, source_version_id, objective):
                    raise HTTPException(
                        status_code=409,
                        detail="同一请求标识对应的提交内容已变化，请使用新的请求标识",
                    )
                return _serialize_scan(session, existing)

        # 内置模型余额为 0 时，在发起新的模型调用前直接拦截，不自动切换模型来源。
        resolved = resolve_model(session, user.id)
        if (
            resolved.configured
            and resolved.source == MODEL_SOURCE_BUILTIN
            and get_balance(session, user.id) <= 0
        ):
            raise HTTPException(
                status_code=402,
                detail="积分不足：请先每日签到获取积分，或在账户菜单切换到个人 API",
            )

        per_user, total = _pending_counts(session, user.id)
        quota = _quota_error(per_user, total)
        if quota is not None:
            raise quota

        project = _ensure_project(
            session,
            user,
            payload.project_id or (source_version.project_id if source_version else None),
            project_name,
        )

        scan = Scan(
            project_id=project.id,
            source_version_id=source_version_id,
            mode=mode,
            target_url=target_url,
            objective=objective,
            status=SCAN_QUEUED,
            stage="排队中",
            progress=0,
            authorization_confirmed=True,
            authorization_note=payload.authorization_note,
            options=options,
            created_by=user.id,
            idempotency_key=scoped_key,
        )
        session.add(scan)
        try:
            session.flush()
            session.add(
                ScanEvent(
                    scan_id=scan.id,
                    seq=1,
                    kind="phase",
                    message="任务已创建，等待 Worker 领取",
                    payload={"mode": mode},
                )
            )
            audit(session, user, "scan.create", scan.id, {"mode": mode, "target": target_url})
            session.commit()
        except IntegrityError:
            # 多进程部署时仍可能同时提交同一幂等键，回滚后返回已有任务。
            session.rollback()
            existing = (
                session.query(Scan).filter(Scan.idempotency_key == scoped_key).one_or_none()
                if scoped_key
                else None
            )
            if existing is None:
                raise
            return _serialize_scan(session, existing)
    return _serialize_scan(session, scan)


@router.get("", response_model=List[ScanOut])
def list_scans(
    project_id: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    limit: int = Query(default=40, ge=1, le=200),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> List[ScanOut]:
    query = session.query(Scan).join(Project, Project.id == Scan.project_id).filter(
        Project.owner_id == user.id
    )
    if project_id:
        query = query.filter(Scan.project_id == project_id)
    if status:
        query = query.filter(Scan.status == status)
    rows = query.order_by(Scan.created_at.desc()).limit(limit).all()
    counts = _finding_counts(session, [row.id for row in rows])
    return [_serialize_scan(session, row, counts.get(row.id, 0)) for row in rows]


@router.get("/{scan_id}", response_model=ScanDetailOut)
def scan_detail(
    scan_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> ScanDetailOut:
    scan = get_scan(session, user, scan_id)
    detail = ScanDetailOut.model_validate(scan)
    detail.finding_count = int(
        session.query(func.count(Finding.id)).filter(Finding.scan_id == scan.id).scalar() or 0
    )
    detail.steps = [
        ScanStepOut.model_validate(row)
        for row in session.query(ScanStep)
        .filter(ScanStep.scan_id == scan.id)
        .order_by(ScanStep.seq)
        .all()
    ]
    detail.events = [
        ScanEventOut.model_validate(row)
        for row in reversed(
            session.query(ScanEvent)
            .filter(ScanEvent.scan_id == scan.id)
            .order_by(ScanEvent.seq.desc())
            .limit(300)
            .all()
        )
    ]
    return detail


@router.post("/{scan_id}/cancel", response_model=ScanOut)
def cancel_scan(
    scan_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> ScanOut:
    scan = get_scan(session, user, scan_id)
    now = utcnow()
    # 条件更新：只有仍处于非终止状态时才写入取消，避免和 Worker 领取/初始化互相覆盖。
    updated = (
        session.query(Scan)
        .filter(Scan.id == scan.id, Scan.status.notin_(list(TERMINAL)))
        .update(
            {Scan.status: SCAN_CANCELLED, Scan.stage: "正在停止", Scan.finished_at: now},
            synchronize_session=False,
        )
    )
    if not updated:
        session.rollback()
        raise HTTPException(status_code=400, detail="任务已经结束")
    session.commit()
    append_event(session, scan.id, "warning", "用户取消了任务", {})
    audit(session, user, "scan.cancel", scan.id, {})
    session.commit()
    session.refresh(scan)
    return _serialize_scan(session, scan)


@router.post("/{scan_id}/retry", response_model=ScanOut)
def retry_scan(
    scan_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> ScanOut:
    scan = get_scan(session, user, scan_id)
    with _admission_lock:
        per_user, total = _pending_counts(session, user.id, exclude_id=scan.id)
        quota = _quota_error(per_user, total)
        if quota is not None:
            raise quota
        updated = (
            session.query(Scan)
            .filter(Scan.id == scan.id, Scan.status != SCAN_RUNNING)
            .update(
                {
                    Scan.status: SCAN_QUEUED,
                    Scan.stage: "排队中",
                    Scan.progress: 0,
                    Scan.error: "",
                    Scan.stopped_reason: "",
                    Scan.attempts: 0,
                    Scan.worker_id: "",
                    Scan.lease_until: None,
                    Scan.finished_at: None,
                    Scan.report_md: None,
                },
                synchronize_session=False,
            )
        )
        if not updated:
            session.rollback()
            raise HTTPException(status_code=400, detail="任务正在运行")
        session.commit()
    append_event(session, scan.id, "phase", "任务已重新排队", {})
    audit(session, user, "scan.retry", scan.id, {})
    session.commit()
    session.refresh(scan)
    return _serialize_scan(session, scan)


@router.delete("/{scan_id}", status_code=204, response_class=Response)
def delete_scan(
    scan_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> Response:
    scan = get_scan(session, user, scan_id)
    if scan.status in (SCAN_RUNNING, SCAN_QUEUED):
        raise HTTPException(status_code=409, detail="任务还在运行，请先取消再删除")

    finding_ids = [
        row[0] for row in session.query(Finding.id).filter(Finding.scan_id == scan.id).all()
    ]
    patch_dirs = []
    if finding_ids:
        patches = session.query(Patch).filter(Patch.finding_id.in_(finding_ids)).all()
        patch_ids = [patch.id for patch in patches]
        if patch_ids:
            session.query(Verification).filter(Verification.patch_id.in_(patch_ids)).delete(
                synchronize_session=False
            )
        for patch in patches:
            if patch.patch_path:
                patch_dirs.append(Path(patch.patch_path).parent)
        if patch_ids:
            session.query(Patch).filter(Patch.id.in_(patch_ids)).delete(synchronize_session=False)
        # 源码匹配记录外键引用问题，必须先在同一事务内删除，否则提交会失败。
        session.query(SourceMatch).filter(SourceMatch.finding_id.in_(finding_ids)).delete(
            synchronize_session=False
        )
        session.query(Finding).filter(Finding.id.in_(finding_ids)).delete(synchronize_session=False)

    session.query(ScanStep).filter(ScanStep.scan_id == scan.id).delete(synchronize_session=False)
    session.query(ScanEvent).filter(ScanEvent.scan_id == scan.id).delete(synchronize_session=False)
    audit(session, user, "scan.delete", scan.id, {"findings": len(finding_ids)})
    artifact_dir = settings.artifact_dir / "scans" / scan.id
    session.delete(scan)
    session.commit()
    # 事务提交成功后再清理文件：若数据库回滚，已有补丁与报告仍可下载。
    for path in patch_dirs:
        shutil.rmtree(path, ignore_errors=True)
    shutil.rmtree(artifact_dir, ignore_errors=True)
    return Response(status_code=204)


@router.get("/{scan_id}/steps", response_model=List[ScanStepOut])
def scan_steps(
    scan_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> List[ScanStepOut]:
    scan = get_scan(session, user, scan_id)
    rows = (
        session.query(ScanStep)
        .filter(ScanStep.scan_id == scan.id)
        .order_by(ScanStep.seq.desc())
        .limit(80)
        .all()
    )
    return [ScanStepOut.model_validate(row) for row in rows]


@router.get("/{scan_id}/events", response_model=List[ScanEventOut])
def scan_events(
    scan_id: str,
    after: int = Query(default=0, ge=0),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> List[ScanEventOut]:
    scan = get_scan(session, user, scan_id)
    rows = (
        session.query(ScanEvent)
        .filter(ScanEvent.scan_id == scan.id, ScanEvent.seq > after)
        .order_by(ScanEvent.seq)
        .limit(300)
        .all()
    )
    return [ScanEventOut.model_validate(row) for row in rows]


def _poll_scan_stream(scan_id: str, cursor: int, include_state: bool):
    """在工作线程里读取增量事件与状态，避免同步数据库等待阻塞 SSE 所在的事件循环。"""
    with session_scope() as db:
        rows = (
            db.query(ScanEvent)
            .filter(ScanEvent.scan_id == scan_id, ScanEvent.seq > cursor)
            .order_by(ScanEvent.seq)
            .limit(200)
            .all()
        )
        events = [
            {
                "id": row.id,
                "seq": row.seq,
                "kind": row.kind,
                "message": row.message,
                "payload": row.payload or {},
                "created_at": row.created_at.isoformat() + "Z",
            }
            for row in rows
        ]
        state = None
        if include_state:
            state_row = db.get(Scan, scan_id)
            state = {
                "status": state_row.status if state_row else "unknown",
                "stage": state_row.stage if state_row else "",
                "progress": state_row.progress if state_row else 0,
            }
    return events, state


@router.get("/{scan_id}/stream")
async def stream_scan(
    scan_id: str,
    request: Request,
    after: int = Query(default=0, ge=0),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> StreamingResponse:
    scan = get_scan(session, user, scan_id)
    if scan is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    # 校验完成后立即归还连接：SSE 连接可能持续数分钟，不能一直占着连接池里的一条连接。
    session.close()

    async def generator() -> AsyncGenerator[str, None]:
        cursor = after
        last_state = ""
        tick = 0
        while True:
            if await request.is_disconnected():
                break
            # 状态查询降到每 3 个轮询周期一次，事件仍每周期增量读取。
            include_state = tick % 3 == 0
            events, state = await run_in_threadpool(
                _poll_scan_stream, scan_id, cursor, include_state
            )
            tick += 1
            saw_done = False
            for event in events:
                cursor = max(cursor, event["seq"])
                saw_done = saw_done or event["kind"] == "done"
                yield "id: {}\ndata: {}\n\n".format(
                    event["seq"], json.dumps({"type": "event", "event": event}, ensure_ascii=False)
                )
            if state is not None:
                encoded_state = json.dumps(state, ensure_ascii=False)
                if encoded_state != last_state:
                    last_state = encoded_state
                    yield "data: {}\n\n".format(
                        json.dumps({"type": "state", "state": state}, ensure_ascii=False)
                    )
            if saw_done or (state is not None and state["status"] in TERMINAL and not events):
                break
            yield ": keep-alive\n\n"
            await asyncio.sleep(settings.sse_poll_seconds)

    return StreamingResponse(
        generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


@router.get("/{scan_id}/snapshot")
def download_snapshot(
    scan_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FileResponse:
    scan = get_scan(session, user, scan_id)
    path = settings.artifact_dir / "scans" / scan.id / "snapshot.json"
    if not path.exists():
        raise HTTPException(status_code=404, detail="本次审查没有网页快照")
    return FileResponse(
        str(path),
        media_type="application/json",
        filename="vulnhunter-snapshot-{}.json".format(scan.id[:8]),
    )


@router.get("/{scan_id}/report")
def scan_report(
    scan_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> dict:
    scan = get_scan(session, user, scan_id)
    return {"markdown": scan.report_md or "", "status": scan.status, "summary": scan.summary}


@router.get("/{scan_id}/report.md")
def download_report(
    scan_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PlainTextResponse:
    scan = get_scan(session, user, scan_id)
    if not scan.report_md:
        raise HTTPException(status_code=404, detail="报告尚未生成")
    return PlainTextResponse(
        scan.report_md,
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="vulnhunter-report-{}.md"'.format(scan.id[:8])
        },
    )
