from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.deps import current_user, get_db
from app.models import User
from app.schemas import (
    CheckinOut,
    PointsGrantPageOut,
    PointsLedgerPageOut,
    PointsOverviewOut,
    PointsStatusOut,
)
from app.services.account_center import grant_out, ledger_out
from app.services.points import (
    award_checkin,
    count_grants,
    count_ledger,
    expire_due_grants,
    get_balance,
    list_grants,
    list_ledger,
    points_status,
    sync_grants,
)

router = APIRouter(prefix="/api/points", tags=["points"])


@router.get("", response_model=PointsOverviewOut)
def points_overview(
    limit: int = Query(default=50, ge=1, le=200),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PointsOverviewOut:
    status = points_status(session, user.id)
    rows = list_ledger(session, user.id, limit=limit)
    session.commit()
    return PointsOverviewOut(
        **status,
        ledger=[ledger_out(row) for row in rows],
    )


@router.get("/ledger", response_model=PointsLedgerPageOut)
def points_ledger(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PointsLedgerPageOut:
    # 先触发到期积分自动扣除，确保过期流水与余额在同一次响应中可见。
    balance = get_balance(session, user.id)
    rows = list_ledger(session, user.id, limit=limit, offset=offset)
    total = count_ledger(session, user.id)
    session.commit()
    return PointsLedgerPageOut(
        total=total,
        balance=balance,
        items=[ledger_out(row) for row in rows],
    )


@router.get("/grants", response_model=PointsGrantPageOut)
def points_grants(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PointsGrantPageOut:
    sync_grants(session, user.id, commit=False)
    expire_due_grants(session, user.id, commit=False)
    rows = list_grants(session, user.id, limit=limit, offset=offset)
    total = count_grants(session, user.id)
    items = [grant_out(row) for row in rows]
    session.commit()
    return PointsGrantPageOut(total=total, items=items)


@router.post("/checkin", response_model=CheckinOut)
def checkin(
    session: Session = Depends(get_db), user: User = Depends(current_user)
) -> CheckinOut:
    result = award_checkin(session, user.id)
    ledger = result.pop("ledger_item", None)
    return CheckinOut(
        **PointsStatusOut(**result).model_dump(),
        already_checked_in=bool(result.get("already_checked_in")),
        ledger_item=ledger_out(ledger) if ledger is not None else None,
    )
