from __future__ import annotations

from typing import List

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.api.deps import current_user, get_db
from app.models import FEEDBACK_PENDING, Feedback, User, utcnow
from app.schemas import FeedbackCreateIn, FeedbackOut
from app.services.account_center import feedback_out

router = APIRouter(prefix="/api/feedback", tags=["feedback"])


def _clean_page_path(value: str) -> str:
    path = (value or "").strip().split("?", 1)[0].split("#", 1)[0]
    if not path.startswith("/"):
        path = "/" + path if path else "/"
    return path[:300]


@router.post("", response_model=FeedbackOut)
def create_feedback(
    payload: FeedbackCreateIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FeedbackOut:
    title = payload.title.strip()
    body = payload.body.strip()
    if not title or not body:
        raise HTTPException(status_code=400, detail="请填写标题和详细描述")
    now = utcnow()
    row = Feedback(
        owner_id=user.id,
        kind=payload.kind,
        title=title[:200],
        body=body[:4000],
        page_path=_clean_page_path(payload.page_path),
        status=FEEDBACK_PENDING,
        owner_unread=False,
        created_at=now,
        updated_at=now,
    )
    session.add(row)
    session.commit()
    session.refresh(row)
    return feedback_out(session, row)


@router.get("/mine", response_model=List[FeedbackOut])
def my_feedback(
    session: Session = Depends(get_db), user: User = Depends(current_user)
) -> List[FeedbackOut]:
    rows = (
        session.query(Feedback)
        .filter(Feedback.owner_id == user.id)
        .order_by(Feedback.updated_at.desc(), Feedback.created_at.desc())
        .all()
    )
    return [feedback_out(session, row) for row in rows]


@router.get("/{feedback_id}", response_model=FeedbackOut)
def feedback_detail(
    feedback_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FeedbackOut:
    row = session.get(Feedback, feedback_id)
    if row is None or row.owner_id != user.id:
        raise HTTPException(status_code=404, detail="反馈不存在")
    return feedback_out(session, row)


@router.post("/{feedback_id}/read", response_model=FeedbackOut)
def mark_feedback_read(
    feedback_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FeedbackOut:
    row = session.get(Feedback, feedback_id)
    if row is None or row.owner_id != user.id:
        raise HTTPException(status_code=404, detail="反馈不存在")
    if row.owner_unread:
        row.owner_unread = False
        session.add(row)
        session.commit()
        session.refresh(row)
    return feedback_out(session, row)
