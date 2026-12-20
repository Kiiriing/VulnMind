from __future__ import annotations

import time
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.orm import Session

from app.api.deps import audit, get_db, require_admin
from app.core.config import settings
from app.core.security import decrypt_secret, encrypt_secret, mask_secret
from app.models import (
    ANNOUNCEMENT_DRAFT,
    ANNOUNCEMENT_PUBLISHED,
    ANNOUNCEMENT_WITHDRAWN,
    FEEDBACK_STATUSES,
    TIER_FREE,
    Announcement,
    AnnouncementRead,
    Feedback,
    FeedbackReply,
    PlatformModel,
    User,
    UserPreference,
    utcnow,
)
from app.schemas import (
    AnnouncementAdminOut,
    AnnouncementIn,
    FeedbackAdminOut,
    FeedbackReplyIn,
    FeedbackStatusIn,
    PlatformModelAdminOut,
    PlatformModelIn,
)
from app.services.account_center import admin_owner_map, feedback_admin_out
from app.services.llm import LLMClient, LLMConfig, LLMError
from app.services.model_access import tier_label
from app.services.points import normalize_points_rate

router = APIRouter(prefix="/api/admin", tags=["admin"])

_STATUS_RANK = {"pending": 0, "in_progress": 1, "resolved": 2}


def _platform_model_out(row: PlatformModel) -> PlatformModelAdminOut:
    key = decrypt_secret(row.api_key_enc)
    return PlatformModelAdminOut(
        id=row.id,
        display_name=row.display_name,
        model_id=row.model_id,
        base_url=row.base_url,
        api_key_masked=mask_secret(key),
        api_key_set=bool(key),
        min_tier=row.min_tier or TIER_FREE,
        tier_label=tier_label(row.min_tier),
        enabled=bool(row.enabled),
        points_per_1k=normalize_points_rate(row.points_per_1k),
        is_locked=bool(row.is_locked),
        description=row.description or "",
        sort_order=int(row.sort_order or 0),
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _validate_model_payload(payload: PlatformModelIn) -> None:
    if not payload.base_url.strip().startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="服务地址必须以 http:// 或 https:// 开头")
    if not payload.display_name.strip() or not payload.model_id.strip():
        raise HTTPException(status_code=400, detail="显示名称与模型 ID 不能为空")


# ------------------------------------------------------------------ platform models
@router.get("/models", response_model=List[PlatformModelAdminOut])
def list_platform_models(
    session: Session = Depends(get_db), admin: User = Depends(require_admin)
) -> List[PlatformModelAdminOut]:
    rows = (
        session.query(PlatformModel)
        .order_by(PlatformModel.sort_order.asc(), PlatformModel.created_at.asc())
        .all()
    )
    return [_platform_model_out(row) for row in rows]


@router.post("/models", response_model=PlatformModelAdminOut)
def create_platform_model(
    payload: PlatformModelIn,
    session: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> PlatformModelAdminOut:
    _validate_model_payload(payload)
    now = utcnow()
    row = PlatformModel(
        display_name=payload.display_name.strip(),
        model_id=payload.model_id.strip(),
        base_url=payload.base_url.strip(),
        api_key_enc=encrypt_secret(payload.api_key.strip()) if payload.api_key and payload.api_key.strip() else None,
        min_tier=payload.min_tier,
        enabled=bool(payload.enabled),
        points_per_1k=normalize_points_rate(payload.points_per_1k),
        is_locked=False,
        description=(payload.description or "").strip(),
        sort_order=int(payload.sort_order or 0),
        created_at=now,
        updated_at=now,
    )
    session.add(row)
    session.flush()
    audit(session, admin, "admin.model.create", row.id, {"model_id": row.model_id})
    session.commit()
    session.refresh(row)
    return _platform_model_out(row)


@router.put("/models/{model_id}", response_model=PlatformModelAdminOut)
def update_platform_model(
    model_id: str,
    payload: PlatformModelIn,
    session: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> PlatformModelAdminOut:
    row = session.get(PlatformModel, model_id)
    if row is None:
        raise HTTPException(status_code=404, detail="内置模型不存在")
    if row.is_locked:
        raise HTTPException(status_code=403, detail="该内置模型已锁定，无法修改或删除")
    _validate_model_payload(payload)
    row.display_name = payload.display_name.strip()
    row.model_id = payload.model_id.strip()
    row.base_url = payload.base_url.strip()
    row.min_tier = payload.min_tier
    row.enabled = bool(payload.enabled)
    row.points_per_1k = normalize_points_rate(payload.points_per_1k)
    row.description = (payload.description or "").strip()
    row.sort_order = int(payload.sort_order or 0)
    if payload.api_key is not None and payload.api_key.strip():
        row.api_key_enc = encrypt_secret(payload.api_key.strip())
    row.updated_at = utcnow()
    session.add(row)
    audit(session, admin, "admin.model.update", row.id, {"model_id": row.model_id})
    session.commit()
    session.refresh(row)
    return _platform_model_out(row)


@router.delete("/models/{model_id}", status_code=204)
def delete_platform_model(
    model_id: str,
    session: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> Response:
    row = session.get(PlatformModel, model_id)
    if row is None:
        raise HTTPException(status_code=404, detail="内置模型不存在")
    if row.is_locked:
        raise HTTPException(status_code=403, detail="该内置模型已锁定，无法修改或删除")
    session.query(UserPreference).filter(
        UserPreference.builtin_model_id == model_id
    ).update({"builtin_model_id": None}, synchronize_session=False)
    audit(session, admin, "admin.model.delete", model_id, {"model_id": row.model_id})
    session.delete(row)
    session.commit()
    return Response(status_code=204)


@router.post("/models/{model_id}/test")
def test_platform_model(
    model_id: str,
    session: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> dict:
    row = session.get(PlatformModel, model_id)
    if row is None:
        raise HTTPException(status_code=404, detail="内置模型不存在")
    if row.is_locked:
        raise HTTPException(status_code=403, detail="该内置模型已锁定，无法修改或删除")
    key = decrypt_secret(row.api_key_enc)
    if not key:
        raise HTTPException(status_code=400, detail="请先为该内置模型保存 API Key")
    client = LLMClient(
        LLMConfig(
            provider="openai",
            base_url=row.base_url,
            model=row.model_id,
            api_key=key,
            temperature=0.2,
            max_tokens=4096,
            timeout_seconds=settings.llm_timeout_seconds,
        )
    )
    started = time.monotonic()
    try:
        result = client.test_connection()
    except LLMError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    result["latency_ms"] = int((time.monotonic() - started) * 1000)
    return result


# ------------------------------------------------------------------ announcements
@router.get("/announcements", response_model=List[AnnouncementAdminOut])
def list_all_announcements(
    session: Session = Depends(get_db), admin: User = Depends(require_admin)
) -> List[AnnouncementAdminOut]:
    rows = (
        session.query(Announcement)
        .order_by(Announcement.updated_at.desc(), Announcement.created_at.desc())
        .all()
    )
    return [AnnouncementAdminOut.model_validate(row) for row in rows]


@router.post("/announcements", response_model=AnnouncementAdminOut)
def create_announcement(
    payload: AnnouncementIn,
    session: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> AnnouncementAdminOut:
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="公告标题不能为空")
    now = utcnow()
    row = Announcement(
        title=title[:200],
        body=(payload.body or "").strip(),
        status=ANNOUNCEMENT_DRAFT,
        created_by=admin.id,
        created_at=now,
        updated_at=now,
    )
    session.add(row)
    session.flush()
    audit(session, admin, "admin.announcement.create", row.id, {"title": row.title})
    session.commit()
    session.refresh(row)
    return AnnouncementAdminOut.model_validate(row)


@router.put("/announcements/{announcement_id}", response_model=AnnouncementAdminOut)
def update_announcement(
    announcement_id: str,
    payload: AnnouncementIn,
    session: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> AnnouncementAdminOut:
    row = session.get(Announcement, announcement_id)
    if row is None:
        raise HTTPException(status_code=404, detail="公告不存在")
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="公告标题不能为空")
    row.title = title[:200]
    row.body = (payload.body or "").strip()
    row.updated_at = utcnow()
    session.add(row)
    audit(session, admin, "admin.announcement.update", row.id, {"title": row.title})
    session.commit()
    session.refresh(row)
    return AnnouncementAdminOut.model_validate(row)


@router.post("/announcements/{announcement_id}/publish", response_model=AnnouncementAdminOut)
def publish_announcement(
    announcement_id: str,
    session: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> AnnouncementAdminOut:
    row = session.get(Announcement, announcement_id)
    if row is None:
        raise HTTPException(status_code=404, detail="公告不存在")
    now = utcnow()
    row.status = ANNOUNCEMENT_PUBLISHED
    row.published_at = now
    row.updated_at = now
    session.add(row)
    audit(session, admin, "admin.announcement.publish", row.id, {"title": row.title})
    session.commit()
    session.refresh(row)
    return AnnouncementAdminOut.model_validate(row)


@router.post("/announcements/{announcement_id}/withdraw", response_model=AnnouncementAdminOut)
def withdraw_announcement(
    announcement_id: str,
    session: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> AnnouncementAdminOut:
    row = session.get(Announcement, announcement_id)
    if row is None:
        raise HTTPException(status_code=404, detail="公告不存在")
    row.status = ANNOUNCEMENT_WITHDRAWN
    row.updated_at = utcnow()
    session.add(row)
    audit(session, admin, "admin.announcement.withdraw", row.id, {"title": row.title})
    session.commit()
    session.refresh(row)
    return AnnouncementAdminOut.model_validate(row)


@router.delete("/announcements/{announcement_id}", status_code=204)
def delete_announcement(
    announcement_id: str,
    session: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> Response:
    row = session.get(Announcement, announcement_id)
    if row is None:
        raise HTTPException(status_code=404, detail="公告不存在")
    session.query(AnnouncementRead).filter(
        AnnouncementRead.announcement_id == announcement_id
    ).delete(synchronize_session=False)
    audit(session, admin, "admin.announcement.delete", announcement_id, {"title": row.title})
    session.delete(row)
    session.commit()
    return Response(status_code=204)


# ------------------------------------------------------------------ feedback
@router.get("/feedback", response_model=List[FeedbackAdminOut])
def admin_feedback_list(
    status: Optional[str] = Query(default=None),
    session: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> List[FeedbackAdminOut]:
    if status and status not in FEEDBACK_STATUSES:
        raise HTTPException(status_code=400, detail="无效的反馈状态")
    query = session.query(Feedback)
    if status:
        query = query.filter(Feedback.status == status)
    rows = query.order_by(Feedback.updated_at.desc(), Feedback.created_at.desc()).all()
    owners = admin_owner_map(session, rows)
    return [feedback_admin_out(session, row, owners.get(row.owner_id)) for row in rows]


@router.get("/feedback/{feedback_id}", response_model=FeedbackAdminOut)
def admin_feedback_detail(
    feedback_id: str,
    session: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> FeedbackAdminOut:
    row = session.get(Feedback, feedback_id)
    if row is None:
        raise HTTPException(status_code=404, detail="反馈不存在")
    owners = admin_owner_map(session, [row])
    return feedback_admin_out(session, row, owners.get(row.owner_id))


@router.patch("/feedback/{feedback_id}", response_model=FeedbackAdminOut)
def admin_feedback_status(
    feedback_id: str,
    payload: FeedbackStatusIn,
    session: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> FeedbackAdminOut:
    row = session.get(Feedback, feedback_id)
    if row is None:
        raise HTTPException(status_code=404, detail="反馈不存在")
    if _STATUS_RANK.get(payload.status, -1) < _STATUS_RANK.get(row.status, 0):
        raise HTTPException(status_code=400, detail="反馈状态只能按 待处理 → 处理中 → 已解决 推进")
    if payload.status != row.status:
        row.status = payload.status
        row.owner_unread = True
        row.updated_at = utcnow()
        session.add(row)
        audit(session, admin, "admin.feedback.status", row.id, {"status": payload.status})
        session.commit()
        session.refresh(row)
    owners = admin_owner_map(session, [row])
    return feedback_admin_out(session, row, owners.get(row.owner_id))


@router.post("/feedback/{feedback_id}/replies", response_model=FeedbackAdminOut)
def admin_feedback_reply(
    feedback_id: str,
    payload: FeedbackReplyIn,
    session: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> FeedbackAdminOut:
    row = session.get(Feedback, feedback_id)
    if row is None:
        raise HTTPException(status_code=404, detail="反馈不存在")
    body = payload.body.strip()
    if not body:
        raise HTTPException(status_code=400, detail="回复内容不能为空")
    now = utcnow()
    reply = FeedbackReply(
        feedback_id=row.id,
        author_id=admin.id,
        author_role="admin",
        body=body[:4000],
        created_at=now,
    )
    session.add(reply)
    row.owner_unread = True
    row.updated_at = now
    if row.status == "pending":
        # 管理员首次回复时自动进入处理中，仍可继续推进到已解决。
        row.status = "in_progress"
    session.add(row)
    audit(session, admin, "admin.feedback.reply", row.id, {"length": len(body)})
    session.commit()
    session.refresh(row)
    owners = admin_owner_map(session, [row])
    return feedback_admin_out(session, row, owners.get(row.owner_id))
