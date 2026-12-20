from __future__ import annotations

import threading
import time
from typing import Dict, List, Tuple

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.api.deps import audit, current_user, get_db
from app.core.config import settings
from app.core.security import decrypt_secret, encrypt_secret, mask_secret
from app.models import Finding, Patch, Project, ProviderSetting, Scan, SourceVersion, User, utcnow
from app.schemas import OverviewOut, ProviderSettingsIn, ProviderSettingsOut, ToolOut
from app.services.llm import LLMClient, LLMError, config_from_row
from app.services.model_access import ensure_preference, resolve_model
from app.services.sandbox import sandbox
from app.services.tools_registry import tools_for_mode

router = APIRouter(prefix="/api", tags=["settings"])

# 概览是导航角标，短时间重复查询没有意义；按用户缓存数秒可显著减少高频轮询的查询量。
_overview_cache: Dict[str, Tuple[float, OverviewOut]] = {}
_overview_lock = threading.Lock()
_OVERVIEW_TTL_SECONDS = 5.0


def _row_for(session: Session, user: User) -> ProviderSetting:
    row = session.query(ProviderSetting).filter(ProviderSetting.owner_id == user.id).one_or_none()
    if row is None:
        row = ProviderSetting(
            owner_id=user.id,
            provider="openai",
            base_url="https://api.openai.com/v1",
            model="gpt-4o-mini",
            enable_exploitation=settings.enable_exploitation_default,
        )
        session.add(row)
        session.commit()
    return row


def _serialize(row: ProviderSetting) -> ProviderSettingsOut:
    key = decrypt_secret(row.api_key_enc)
    return ProviderSettingsOut(
        provider=row.provider,
        base_url=row.base_url,
        model=row.model,
        api_key_masked=mask_secret(key),
        api_key_set=bool(key),
        temperature=row.temperature,
        max_tokens=row.max_tokens,
        timeout_seconds=row.timeout_seconds,
        enable_exploitation=row.enable_exploitation,
        updated_at=row.updated_at,
    )


@router.get("/settings/provider", response_model=ProviderSettingsOut)
def get_provider(
    session: Session = Depends(get_db), user: User = Depends(current_user)
) -> ProviderSettingsOut:
    return _serialize(_row_for(session, user))


@router.put("/settings/provider", response_model=ProviderSettingsOut)
def update_provider(
    payload: ProviderSettingsIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> ProviderSettingsOut:
    if not payload.base_url.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="服务地址必须以 http:// 或 https:// 开头")
    row = _row_for(session, user)
    row.provider = payload.provider or "openai"
    row.base_url = payload.base_url.strip()
    row.model = payload.model.strip()
    row.temperature = max(0.0, min(float(payload.temperature), 1.5))
    row.max_tokens = max(256, min(int(payload.max_tokens), 32000))
    row.timeout_seconds = max(10, min(int(payload.timeout_seconds), 600))
    row.enable_exploitation = bool(payload.enable_exploitation)
    if payload.api_key is not None and payload.api_key.strip():
        row.api_key_enc = encrypt_secret(payload.api_key.strip())
    audit(session, user, "settings.provider", row.id, {"model": row.model, "base_url": row.base_url})
    session.add(row)
    session.flush()
    pref = ensure_preference(session, user.id)
    if row.api_key_enc and row.model and row.base_url:
        # 保存有效的个人配置后默认切到个人 API，保持原有老用户使用习惯。
        pref.model_source = "personal"
        pref.updated_at = utcnow()
        session.add(pref)
    session.commit()
    return _serialize(row)


@router.delete("/settings/provider", status_code=204)
def delete_provider(
    session: Session = Depends(get_db), user: User = Depends(current_user)
) -> Response:
    row = (
        session.query(ProviderSetting)
        .filter(ProviderSetting.owner_id == user.id)
        .one_or_none()
    )
    if row is not None:
        audit(session, user, "settings.provider.delete", row.id, {"model": row.model})
        session.delete(row)
        pref = ensure_preference(session, user.id)
        if pref.model_source == "personal":
            # 删除个人配置后回退到内置模型来源，避免来源悬空。
            pref.model_source = "builtin"
            pref.updated_at = utcnow()
            session.add(pref)
        session.commit()
    return Response(status_code=204)


@router.post("/settings/provider/test")
def test_provider(
    session: Session = Depends(get_db), user: User = Depends(current_user)
) -> dict:
    row = _row_for(session, user)
    client = LLMClient(config_from_row(row))
    if not client.ready:
        raise HTTPException(status_code=400, detail="请先保存 API Key")
    started = time.monotonic()
    try:
        result = client.test_connection()
    except LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    result["latency_ms"] = int((time.monotonic() - started) * 1000)
    return result


@router.get("/tools", response_model=List[ToolOut])
def list_tools(user: User = Depends(current_user)) -> List[ToolOut]:
    exploitation = True
    result: List[ToolOut] = []
    for tool in tools_for_mode("source", exploitation) + tools_for_mode("web", exploitation):
        if any(item.name == tool.name for item in result):
            continue
        result.append(
            ToolOut(
                name=tool.name,
                display_name=tool.display_name,
                category=tool.category,
                description=tool.description,
                binary=tool.binary,
                risk=tool.risk,
                args_schema=[arg.to_dict() for arg in tool.args],
                available=True if tool.builtin else sandbox.tool_available(tool.binary),
            )
        )
    return sorted(result, key=lambda item: (item.category, item.name))


@router.get("/overview", response_model=OverviewOut)
def overview(
    session: Session = Depends(get_db), user: User = Depends(current_user)
) -> OverviewOut:
    now = time.monotonic()
    with _overview_lock:
        cached = _overview_cache.get(user.id)
        if cached is not None and now - cached[0] < _OVERVIEW_TTL_SECONDS:
            return cached[1]
    project_ids = [
        row[0]
        for row in session.query(Project.id).filter(Project.owner_id == user.id).all()
    ]
    if not project_ids:
        scans = findings = findings_open = patches_pending = patches_accepted = sources = critical_high = 0
    else:
        scans = session.query(func.count(Scan.id)).filter(Scan.project_id.in_(project_ids)).scalar() or 0
        findings = (
            session.query(func.count(Finding.id)).filter(Finding.project_id.in_(project_ids)).scalar() or 0
        )
        findings_open = (
            session.query(func.count(Finding.id))
            .filter(Finding.project_id.in_(project_ids), Finding.status == "open")
            .scalar()
            or 0
        )
        critical_high = (
            session.query(func.count(Finding.id))
            .filter(
                Finding.project_id.in_(project_ids),
                Finding.severity.in_(("critical", "high")),
                Finding.status == "open",
            )
            .scalar()
            or 0
        )
        patches_pending = (
            session.query(func.count(Patch.id))
            .join(Finding, Finding.id == Patch.finding_id)
            .filter(Finding.project_id.in_(project_ids), Patch.status == "draft")
            .scalar()
            or 0
        )
        patches_accepted = (
            session.query(func.count(Patch.id))
            .join(Finding, Finding.id == Patch.finding_id)
            .filter(Finding.project_id.in_(project_ids), Patch.status == "accepted")
            .scalar()
            or 0
        )
        sources = (
            session.query(func.count(SourceVersion.id))
            .filter(SourceVersion.project_id.in_(project_ids))
            .scalar()
            or 0
        )
    resolved = resolve_model(session, user.id)
    result = OverviewOut(
        scans=int(scans),
        findings_open=int(findings_open),
        findings_total=int(findings),
        patches_pending=int(patches_pending),
        patches_accepted=int(patches_accepted),
        sources=int(sources),
        critical_high=int(critical_high),
        sandbox_mode=sandbox.active_mode(),
        sandbox_ready=bool(sandbox.status().get("ready")),
        model_configured=bool(resolved.configured),
    )
    with _overview_lock:
        _overview_cache[user.id] = (time.monotonic(), result)
    return result
