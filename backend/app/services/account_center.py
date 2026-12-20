from __future__ import annotations

from typing import Dict, List, Optional, Set

from sqlalchemy import and_, func
from sqlalchemy.orm import Session, aliased

from app.models import (
    ANNOUNCEMENT_PUBLISHED,
    FEEDBACK_PENDING,
    Announcement,
    AnnouncementRead,
    Feedback,
    FeedbackReply,
    PointsGrant,
    PointsLedger,
    User,
    UserPreference,
)
from app.schemas import (
    FeedbackAdminOut,
    FeedbackOut,
    FeedbackReplyOut,
    NotificationEventOut,
    NotificationSummaryOut,
    PointsGrantOut,
    PointsLedgerOut,
    UserOut,
)
from app.services.model_access import is_admin_user, tier_label
from app.services.points import grant_status


def ledger_out(row: PointsLedger) -> PointsLedgerOut:
    return PointsLedgerOut(
        id=row.id,
        delta=int(row.delta or 0),
        balance_after=int(row.balance_after or 0),
        reason=row.reason or "builtin_usage",
        ref_id=row.ref_id,
        model=row.model or "",
        note=row.note or "",
        tokens_in=int(row.tokens_in or 0),
        tokens_out=int(row.tokens_out or 0),
        created_at=row.created_at,
    )


def grant_out(row: PointsGrant) -> PointsGrantOut:
    return PointsGrantOut(
        id=row.id,
        reason=row.reason or "checkin",
        amount=int(row.amount or 0),
        remaining=int(row.remaining or 0),
        status=grant_status(row),
        ref_id=row.ref_id,
        note=row.note or "",
        granted_at=row.granted_at,
        expires_at=row.expires_at,
        expired_at=row.expired_at,
    )


def user_out(
    session: Optional[Session], user: User, tier: Optional[str] = None
) -> UserOut:
    resolved_tier = tier or "free"
    if tier is None and session is not None:
        pref = session.query(UserPreference).filter(UserPreference.owner_id == user.id).one_or_none()
        if pref is not None:
            resolved_tier = pref.member_tier or "free"
    tier = resolved_tier
    return UserOut(
        id=user.id,
        email=user.email,
        name=user.name or "",
        avatar=user.avatar or "",
        tier=tier,
        is_admin=is_admin_user(user),
    )


def published_announcements(session: Session) -> List[Announcement]:
    return (
        session.query(Announcement)
        .filter(Announcement.status == ANNOUNCEMENT_PUBLISHED)
        .order_by(Announcement.published_at.desc(), Announcement.created_at.desc())
        .all()
    )


def read_announcement_ids(session: Session, owner_id: str) -> Set[str]:
    rows = (
        session.query(AnnouncementRead.announcement_id)
        .filter(AnnouncementRead.owner_id == owner_id)
        .all()
    )
    return {row[0] for row in rows if row[0]}


def unread_summary(session: Session, user: User, is_admin: bool) -> NotificationSummaryOut:
    read_alias = aliased(AnnouncementRead)
    latest_alias = aliased(AnnouncementRead)
    system_unread = int(
        session.query(func.count(Announcement.id))
        .outerjoin(
            read_alias,
            and_(
                read_alias.announcement_id == Announcement.id,
                read_alias.owner_id == user.id,
            ),
        )
        .filter(
            Announcement.status == ANNOUNCEMENT_PUBLISHED,
            read_alias.id.is_(None),
        )
        .scalar()
        or 0
    )
    latest_row = (
        session.query(
            Announcement.id,
            func.coalesce(Announcement.published_at, Announcement.created_at),
            latest_alias.id,
        )
        .outerjoin(
            latest_alias,
            and_(
                latest_alias.announcement_id == Announcement.id,
                latest_alias.owner_id == user.id,
            ),
        )
        .filter(Announcement.status == ANNOUNCEMENT_PUBLISHED)
        .order_by(
            func.coalesce(Announcement.published_at, Announcement.created_at).desc(),
            Announcement.id.desc(),
        )
        .first()
    )
    latest_announcement = None
    if latest_row is not None:
        latest_announcement = NotificationEventOut(
            id=latest_row[0],
            occurred_at=latest_row[1],
            unread=latest_row[2] is None,
        )
    own_feedback_unread = int(
        session.query(func.count(Feedback.id))
        .filter(Feedback.owner_id == user.id, Feedback.owner_unread.is_(True))
        .scalar()
        or 0
    )
    admin_pending = 0
    if is_admin:
        admin_pending = int(
            session.query(func.count(Feedback.id))
            .filter(Feedback.status == FEEDBACK_PENDING)
            .scalar()
            or 0
        )
    feedback_unread = own_feedback_unread + admin_pending
    latest_owner_reply = None
    reply_row = (
        session.query(FeedbackReply.id, FeedbackReply.created_at, Feedback.owner_unread)
        .join(Feedback, Feedback.id == FeedbackReply.feedback_id)
        .filter(Feedback.owner_id == user.id, FeedbackReply.author_role == "admin")
        .order_by(FeedbackReply.created_at.desc(), FeedbackReply.id.desc())
        .first()
    )
    if reply_row is not None:
        latest_owner_reply = NotificationEventOut(
            id=reply_row[0],
            occurred_at=reply_row[1],
            unread=bool(reply_row[2]),
        )
    return NotificationSummaryOut(
        system_unread=int(system_unread),
        feedback_unread=int(feedback_unread),
        unread_total=int(system_unread + feedback_unread),
        admin_pending_feedback=int(admin_pending),
        latest_announcement=latest_announcement,
        latest_owner_reply=latest_owner_reply,
    )


def feedback_replies(session: Session, feedback_id: str) -> List[FeedbackReplyOut]:
    rows = (
        session.query(FeedbackReply)
        .filter(FeedbackReply.feedback_id == feedback_id)
        .order_by(FeedbackReply.created_at.asc())
        .all()
    )
    return [FeedbackReplyOut.model_validate(row) for row in rows]


def feedback_out(session: Session, feedback: Feedback) -> FeedbackOut:
    return FeedbackOut(
        id=feedback.id,
        owner_id=feedback.owner_id,
        kind=feedback.kind,
        title=feedback.title,
        body=feedback.body,
        page_path=feedback.page_path or "",
        status=feedback.status,
        created_at=feedback.created_at,
        updated_at=feedback.updated_at,
        unread=bool(feedback.owner_unread),
        replies=feedback_replies(session, feedback.id),
    )


def admin_owner_map(session: Session, feedbacks: List[Feedback]) -> Dict[str, User]:
    owner_ids = {item.owner_id for item in feedbacks if item.owner_id}
    if not owner_ids:
        return {}
    rows = session.query(User).filter(User.id.in_(owner_ids)).all()
    return {user.id: user for user in rows}


def feedback_admin_out(session: Session, feedback: Feedback, owner: Optional[User]) -> FeedbackAdminOut:
    base = feedback_out(session, feedback)
    return FeedbackAdminOut(
        **base.model_dump(),
        owner_email=owner.email if owner is not None else "",
        owner_name=(owner.name if owner is not None else "") or "",
    )


def pref_out_fields(pref: UserPreference) -> dict:
    return {
        "language": pref.language or "zh",
        "theme": pref.theme or "",
        "pet_visible": bool(pref.pet_visible),
        "pet_interactive": bool(pref.pet_interactive),
        "reduce_motion": bool(pref.reduce_motion),
        "restore_last_page": bool(pref.restore_last_page),
        "notify_system": bool(pref.notify_system),
        "notify_feedback": bool(pref.notify_feedback),
    }


__all__ = [
    "admin_owner_map",
    "feedback_admin_out",
    "feedback_out",
    "feedback_replies",
    "grant_out",
    "ledger_out",
    "pref_out_fields",
    "published_announcements",
    "read_announcement_ids",
    "tier_label",
    "unread_summary",
    "user_out",
]
