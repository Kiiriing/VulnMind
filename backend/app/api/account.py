from __future__ import annotations

from typing import List

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.api.deps import current_user, get_db, is_admin_user
from app.core.security import decrypt_secret
from app.models import (
    MODEL_SOURCE_BUILTIN,
    MODEL_SOURCE_PERSONAL,
    TIER_FREE,
    TIER_LABELS,
    TIER_ORDER,
    PlatformModel,
    ProviderSetting,
    User,
    UserPreference,
    utcnow,
)
from app.schemas import (
    AccountModelSourceIn,
    AccountOverviewOut,
    AccountPreferencesIn,
    AccountPreferencesOut,
    ModelStatusOut,
    PlatformModelUserOut,
    PointsStatusOut,
    TierOut,
)
from app.services.account_center import pref_out_fields, user_out
from app.services.points import normalize_points_rate
from app.services.model_access import (
    all_enabled_platform_models,
    accessible_platform_models,
    ensure_preference,
    model_lock_state,
    resolve_model,
    tier_label,
)
from app.services.points import points_status

router = APIRouter(prefix="/api/account", tags=["account"])


def preferences_out(pref: UserPreference) -> AccountPreferencesOut:
    return AccountPreferencesOut(**pref_out_fields(pref))


def _models_for_user(
    models: List[PlatformModel], tier: str
) -> List[PlatformModelUserOut]:
    result: List[PlatformModelUserOut] = []
    for row in models:
        locked = model_lock_state(row, tier)
        result.append(
            PlatformModelUserOut(
                id=row.id,
                display_name=row.display_name,
                model_id=row.model_id,
                min_tier=row.min_tier or TIER_FREE,
                tier_label=tier_label(row.min_tier),
                locked=locked,
                description=row.description or "",
                points_per_1k=normalize_points_rate(row.points_per_1k),
            )
        )
    return result


def _tiers(models: List[PlatformModel], current_tier: str) -> List[TierOut]:
    result: List[TierOut] = []
    for key in sorted(TIER_ORDER, key=lambda item: TIER_ORDER[item]):
        names = [item.display_name for item in models if not model_lock_state(item, key)]
        result.append(
            TierOut(
                key=key,
                label=TIER_LABELS.get(key, key),
                current=(key == current_tier),
                open=(key == TIER_FREE),
                models=names,
            )
        )
    return result


def build_overview(session: Session, user: User) -> AccountOverviewOut:
    pref = ensure_preference(session, user.id)
    tier = pref.member_tier or TIER_FREE
    personal = (
        session.query(ProviderSetting)
        .filter(ProviderSetting.owner_id == user.id)
        .one_or_none()
    )
    models = all_enabled_platform_models(session)
    resolved = resolve_model(
        session,
        user.id,
        pref=pref,
        personal_row=personal,
        platform_models=models,
    )
    points = points_status(session, user.id)
    if resolved.effective_source == MODEL_SOURCE_PERSONAL:
        model_label = "个人 API"
    elif resolved.effective_source == MODEL_SOURCE_BUILTIN:
        model_label = resolved.builtin_model_name or "内置模型"
    else:
        model_label = "未配置"
    model_status = ModelStatusOut(
        effective_source=resolved.effective_source,
        configured=bool(resolved.configured),
        label=model_label,
        reason=resolved.reason or "",
        builtin_model_id=resolved.builtin_model_id,
        builtin_model_name=resolved.builtin_model_name or "",
        personal_configured=bool(getattr(resolved, "personal_configured", False)),
        personal_model=getattr(resolved, "personal_model", "") or "",
    )
    return AccountOverviewOut(
        user=user_out(session, user, tier),
        tier=tier,
        tier_label=tier_label(tier),
        is_admin=is_admin_user(user),
        points=PointsStatusOut(**points),
        preferences=preferences_out(pref),
        model=model_status,
        models=_models_for_user(models, tier),
        tiers=_tiers(models, tier),
    )


@router.get("", response_model=AccountOverviewOut)
def account_overview(
    session: Session = Depends(get_db), user: User = Depends(current_user)
) -> AccountOverviewOut:
    overview = build_overview(session, user)
    session.commit()
    return overview


@router.patch("/preferences", response_model=AccountPreferencesOut)
def update_preferences(
    payload: AccountPreferencesIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> AccountPreferencesOut:
    pref = ensure_preference(session, user.id)
    changed = False
    for key, value in payload.model_dump(exclude_unset=True).items():
        if value is None:
            continue
        if getattr(pref, key, None) == value:
            continue
        setattr(pref, key, value)
        changed = True
    if changed:
        pref.updated_at = utcnow()
        session.add(pref)
        session.commit()
        session.refresh(pref)
    return preferences_out(pref)


@router.put("/model-source", response_model=AccountOverviewOut)
def update_model_source(
    payload: AccountModelSourceIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> AccountOverviewOut:
    pref = ensure_preference(session, user.id)
    tier = pref.member_tier or TIER_FREE
    if payload.source == MODEL_SOURCE_PERSONAL:
        personal = (
            session.query(ProviderSetting)
            .filter(ProviderSetting.owner_id == user.id)
            .one_or_none()
        )
        if personal is None or not decrypt_secret(personal.api_key_enc):
            raise HTTPException(status_code=400, detail="请先在模型设置中配置个人 API")
        pref.model_source = MODEL_SOURCE_PERSONAL
        pref.updated_at = utcnow()
        session.add(pref)
        session.commit()
        return build_overview(session, user)

    target_id = payload.builtin_model_id or payload.model_id
    chosen: PlatformModel | None = None
    if target_id:
        candidate = session.get(PlatformModel, target_id)
        if candidate is None or not candidate.enabled:
            raise HTTPException(status_code=404, detail="内置模型不存在或已停用")
        if model_lock_state(candidate, tier):
            raise HTTPException(
                status_code=403,
                detail="该模型需要 {} 会员，当前等级为 {}".format(
                    tier_label(candidate.min_tier), tier_label(tier)
                ),
            )
        chosen = candidate
    else:
        accessible = accessible_platform_models(session, tier)
        if not accessible:
            raise HTTPException(status_code=400, detail="当前没有可用的内置模型，请先配置个人 API")
        chosen = accessible[0]
    pref.model_source = MODEL_SOURCE_BUILTIN
    pref.builtin_model_id = chosen.id
    pref.updated_at = utcnow()
    session.add(pref)
    session.commit()
    return build_overview(session, user)
