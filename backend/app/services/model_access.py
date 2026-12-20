from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import List, Optional, Tuple

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.security import decrypt_secret
from app.models import (
    MODEL_SOURCE_BUILTIN,
    MODEL_SOURCE_PERSONAL,
    TIER_FREE,
    TIER_LABELS,
    TIER_ORDER,
    PointsLedger,
    PlatformModel,
    ProviderSetting,
    TokenUsage,
    User,
    UserPreference,
)
from app.services.llm import LLMConfig, LLMResult, config_from_row
from app.services import points as points_service


class ModelAccessError(RuntimeError):
    def __init__(self, message: str, code: str = "model_unavailable") -> None:
        super().__init__(message)
        self.code = code


@dataclass
class ResolvedModel:
    config: LLMConfig
    source: str = ""
    configured: bool = False
    label: str = ""
    builtin_model_id: Optional[str] = None
    builtin_model_name: str = ""
    builtin_points_per_1k: float = 1.0
    personal_configured: bool = False
    personal_model: str = ""
    reason: str = ""

    @property
    def effective_source(self) -> str:
        if self.source == MODEL_SOURCE_PERSONAL:
            return MODEL_SOURCE_PERSONAL if self.configured else "none"
        if self.source == MODEL_SOURCE_BUILTIN:
            return MODEL_SOURCE_BUILTIN if self.builtin_model_id else "none"
        return "none"


def ensure_preference(session: Session, owner_id: str) -> UserPreference:
    pref = (
        session.query(UserPreference)
        .filter(UserPreference.owner_id == owner_id)
        .one_or_none()
    )
    if pref is not None:
        return pref
    try:
        with session.begin_nested():
            pref = UserPreference(owner_id=owner_id)
            session.add(pref)
            session.flush()
        return pref
    except IntegrityError:
        return (
            session.query(UserPreference)
            .filter(UserPreference.owner_id == owner_id)
            .one()
        )


def is_admin_user(user: Optional[User]) -> bool:
    """管理员身份只由服务端可信配置决定，与会员等级完全独立。"""
    if user is None:
        return False
    admin_email = (settings.admin_email or "").strip().lower()
    return bool(admin_email) and (user.email or "").strip().lower() == admin_email


def tier_label(tier: str) -> str:
    return TIER_LABELS.get(tier or TIER_FREE, TIER_LABELS[TIER_FREE])


def _tier_rank(tier: str) -> int:
    return TIER_ORDER.get(tier or TIER_FREE, 0)


def model_lock_state(model: PlatformModel, tier: str) -> bool:
    return _tier_rank(model.min_tier) > _tier_rank(tier)


def all_enabled_platform_models(session: Session) -> List[PlatformModel]:
    return (
        session.query(PlatformModel)
        .filter(PlatformModel.enabled.is_(True))
        .order_by(PlatformModel.sort_order.asc(), PlatformModel.created_at.asc())
        .all()
    )


def accessible_platform_models(session: Session, tier: str) -> List[PlatformModel]:
    """返回当前会员等级可用的已启用内置模型，免费档优先排序。"""
    rows = [
        row for row in all_enabled_platform_models(session) if not model_lock_state(row, tier)
    ]
    rows.sort(key=lambda row: (_tier_rank(row.min_tier), int(row.sort_order or 0), row.created_at))
    return rows


def _personal_row(session: Session, owner_id: str) -> Optional[ProviderSetting]:
    return (
        session.query(ProviderSetting)
        .filter(ProviderSetting.owner_id == owner_id)
        .one_or_none()
    )


def _personal_ready(row: Optional[ProviderSetting]) -> bool:
    return bool(row and decrypt_secret(row.api_key_enc) and row.base_url and row.model)


_UNSET = object()


def resolve_model(
    session: Session,
    owner_id: str,
    pref: Optional[UserPreference] = None,
    personal_row: object = _UNSET,
    platform_models: Optional[List[PlatformModel]] = None,
) -> ResolvedModel:
    pref = pref or ensure_preference(session, owner_id)
    tier = pref.member_tier or TIER_FREE
    personal = (
        _personal_row(session, owner_id)
        if personal_row is _UNSET
        else personal_row
    )
    personal_ready = _personal_ready(personal)  # type: ignore[arg-type]
    personal_model = personal.model if personal is not None else ""  # type: ignore[attr-defined]

    source = pref.model_source
    if source not in (MODEL_SOURCE_PERSONAL, MODEL_SOURCE_BUILTIN):
        # 老用户：已配置个人密钥的继续使用个人 API；其余账户默认走免费内置模型。
        source = MODEL_SOURCE_PERSONAL if personal_ready else MODEL_SOURCE_BUILTIN

    if source == MODEL_SOURCE_PERSONAL:
        if not personal_ready or personal is None:
            return ResolvedModel(
                config=LLMConfig(api_key=""),
                source=MODEL_SOURCE_PERSONAL,
                configured=False,
                label="个人 API",
                personal_configured=personal_ready,
                personal_model=personal_model,
                reason="personal_not_configured",
            )
        return ResolvedModel(
            config=config_from_row(personal),
            source=MODEL_SOURCE_PERSONAL,
            configured=True,
            label="个人 API",
            personal_configured=True,
            personal_model=personal.model,
        )

    if platform_models is not None:
        accessible = [
            item
            for item in platform_models
            if item.enabled and not model_lock_state(item, tier)
        ]
    else:
        accessible = accessible_platform_models(session, tier)
    chosen: Optional[PlatformModel] = None
    if pref.builtin_model_id:
        candidate = session.get(PlatformModel, pref.builtin_model_id)
        if (
            candidate is not None
            and candidate.enabled
            and not model_lock_state(candidate, tier)
        ):
            chosen = candidate
    if chosen is None and accessible:
        chosen = accessible[0]
    if chosen is None:
        return ResolvedModel(
            config=LLMConfig(api_key=""),
            source=MODEL_SOURCE_BUILTIN,
            configured=False,
            label="未配置",
            personal_configured=personal_ready,
            personal_model=personal_model,
            reason="no_builtin_model",
        )
    key = decrypt_secret(chosen.api_key_enc) or ""
    config = LLMConfig(
        provider="openai",
        base_url=chosen.base_url or "https://api.openai.com/v1",
        model=chosen.model_id,
        api_key=key,
        temperature=0.2,
        max_tokens=4096,
        timeout_seconds=settings.llm_timeout_seconds,
    )
    return ResolvedModel(
        config=config,
        source=MODEL_SOURCE_BUILTIN,
        configured=bool(key),
        label=chosen.display_name,
        builtin_model_id=chosen.id,
        builtin_model_name=chosen.display_name,
        builtin_points_per_1k=points_service.normalize_points_rate(chosen.points_per_1k),
        personal_configured=personal_ready,
        personal_model=personal_model,
        reason="" if key else "builtin_unconfigured",
    )


def llm_for_user(session: Session, owner_id: str) -> ResolvedModel:
    """解析当前用户的模型来源，并在内置模型场景校验积分余额。"""
    resolved = resolve_model(session, owner_id)
    if not resolved.configured:
        if resolved.reason == "no_builtin_model":
            raise ModelAccessError(
                "当前没有可用的内置模型，请在设置中配置个人 API 或联系管理员启用内置模型",
                "no_builtin_model",
            )
        if resolved.reason == "builtin_unconfigured":
            raise ModelAccessError(
                "内置模型尚未配置服务密钥，请切换个人 API 或联系管理员",
                "builtin_unconfigured",
            )
        raise ModelAccessError(
            "尚未配置模型 API，请先在设置中心配置个人 API 或选择可用的内置模型",
            "personal_not_configured",
        )
    if resolved.source == MODEL_SOURCE_BUILTIN:
        if points_service.get_balance(session, owner_id) <= 0:
            raise ModelAccessError(
                "积分不足：请每日签到获取积分，或在账户菜单切换到个人 API",
                "insufficient_points",
            )
    return resolved


def record_llm_usage(
    session: Session,
    owner_id: str,
    resolved: ResolvedModel,
    result: LLMResult,
    *,
    kind: str = "scan",
    note: str = "",
    scan_id: Optional[str] = None,
    ref_id: Optional[str] = None,
    commit: bool = True,
) -> Tuple[TokenUsage, Optional[PointsLedger]]:
    """记录 Token 用量；内置模型同时完成积分结算并保证重复回执幂等。"""
    usage_source = (
        resolved.source
        if resolved.source in (MODEL_SOURCE_PERSONAL, MODEL_SOURCE_BUILTIN)
        else MODEL_SOURCE_PERSONAL
    )
    usage = TokenUsage(
        owner_id=owner_id,
        scan_id=scan_id,
        kind=kind,
        model=result.model or "",
        note=(note or "")[:300],
        tokens_in=max(0, int(result.tokens_in or 0)),
        tokens_out=max(0, int(result.tokens_out or 0)),
        source=usage_source,
        points_cost=0,
    )
    session.add(usage)
    ledger: Optional[PointsLedger] = None
    if resolved.source == MODEL_SOURCE_BUILTIN:
        call_ref = ref_id or result.call_id or uuid.uuid4().hex
        _, ledger = points_service.settle_usage(
            session,
            owner_id,
            result.tokens_in,
            result.tokens_out,
            result.model or resolved.builtin_model_name,
            "llm:{}".format(call_ref),
            note or "内置模型调用",
            points_per_1k=resolved.builtin_points_per_1k,
        )
        usage.points_cost = max(0, -int(ledger.delta or 0)) if ledger is not None else 0
        if commit:
            session.commit()
    elif commit:
        session.commit()
    return usage, ledger
