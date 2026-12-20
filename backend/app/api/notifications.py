from __future__ import annotations

from typing import List

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.api.deps import current_user, get_db, is_admin_user
from app.models import (
    ANNOUNCEMENT_PUBLISHED,
    Announcement,
    AnnouncementRead,
    Feedback,
    User,
    utcnow,
)
from app.schemas import AnnouncementUserOut, NotificationSummaryOut
from app.services.account_center import (
    published_announcements,
    read_announcement_ids,
    unread_summary,
)

router = APIRouter(prefix="/api/notifications", tags=["notifications"])


def _announcement_user_out(item: Announcement, read: bool) -> AnnouncementUserOut:
    return AnnouncementUserOut(
        id=item.id,
        title=item.title,
        body=item.body or "",
        published_at=item.published_at,
        created_at=item.created_at,
        read=read,
    )


def _summary(session: Session, user: User) -> NotificationSummaryOut:
    return unread_summary(session, user, is_admin_user(user))


@router.get("/summary", response_model=NotificationSummaryOut)
def notification_summary(
    session: Session = Depends(get_db), user: User = Depends(current_user)
) -> NotificationSummaryOut:
    return _summary(session, user)


@router.get("/announcements", response_model=List[AnnouncementUserOut])
def list_announcements(
    session: Session = Depends(get_db), user: User = Depends(current_user)
) -> List[AnnouncementUserOut]:
    read_ids = read_announcement_ids(session, user.id)
    return [
        _announcement_user_out(item, item.id in read_ids)
        for item in published_announcements(session)
    ]


@router.post("/announcements/{announcement_id}/read", response_model=NotificationSummaryOut)
def mark_announcement_read(
    announcement_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> NotificationSummaryOut:
    item = session.get(Announcement, announcement_id)
    if item is None or item.status != ANNOUNCEMENT_PUBLISHED:
        raise HTTPException(status_code=404, detail="公告不存在或已撤回")
    existing = (
        session.query(AnnouncementRead)
        .filter(
            AnnouncementRead.announcement_id == announcement_id,
            AnnouncementRead.owner_id == user.id,
        )
        .one_or_none()
    )
    if existing is None:
        session.add(
            AnnouncementRead(
                announcement_id=announcement_id,
                owner_id=user.id,
                read_at=utcnow(),
            )
        )
        session.commit()
    return _summary(session, user)


@router.post("/read-all", response_model=NotificationSummaryOut)
def mark_all_read(
    session: Session = Depends(get_db), user: User = Depends(current_user)
) -> NotificationSummaryOut:
    read_ids = read_announcement_ids(session, user.id)
    for item in published_announcements(session):
        if item.id not in read_ids:
            session.add(
                AnnouncementRead(
                    announcement_id=item.id,
                    owner_id=user.id,
                    read_at=utcnow(),
                )
            )
    session.query(Feedback).filter(
        Feedback.owner_id == user.id, Feedback.owner_unread.is_(True)
    ).update({"owner_unread": False}, synchronize_session=False)
    session.commit()
    return _summary(session, user)
