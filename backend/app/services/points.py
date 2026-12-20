from __future__ import annotations

import calendar
import math
from datetime import date, datetime, timedelta, timezone
from typing import Dict, List, Optional, Tuple
from uuid import uuid4

from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import CheckIn, PointsAccount, PointsGrant, PointsLedger, utcnow

BEIJING_TZ = timezone(timedelta(hours=8))
CHECKIN_REWARD = 50
SIGNUP_BONUS = 75

# 注册赠送与签到积分有效期为一个月，到期未使用自动扣除。
EXPIRING_GRANT_REASONS = {"signup_bonus", "checkin"}


def beijing_today() -> date:
    """签到边界固定按北京时间（UTC+8）自然日计算，不随服务器时区变化。"""
    return datetime.now(BEIJING_TZ).date()


def add_one_month(value: datetime) -> datetime:
    """按自然月增加一个月，月底日期自动收敛到目标月份最后一天。"""
    year = value.year + (1 if value.month == 12 else 0)
    month = 1 if value.month == 12 else value.month + 1
    day = min(value.day, calendar.monthrange(year, month)[1])
    return value.replace(year=year, month=month, day=day)


def normalize_points_rate(value: object, default: float = 1.0) -> float:
    """费率范围 0.01–1000，最多保留两位小数。"""
    try:
        rate = float(value if value is not None else default)
    except (TypeError, ValueError):
        rate = default
    if not math.isfinite(rate) or rate <= 0:
        rate = default
    return round(min(1000.0, max(0.01, rate)), 2)


def points_cost(tokens_in: int, tokens_out: int, points_per_1k: float = 1.0) -> int:
    """内置模型按输入输出 Token 合计乘以模型费率（每 1,000 Token 消耗积分），向上取整。"""
    total = max(0, int(tokens_in or 0)) + max(0, int(tokens_out or 0))
    if total <= 0:
        return 0
    # 费率最多两位小数，按“百分之一积分”整数运算，避免浮点误差导致向上取整多扣 1 分。
    rate_hundredths = int(round(normalize_points_rate(points_per_1k) * 100))
    numerator = total * rate_hundredths
    return (numerator + 100_000 - 1) // 100_000


def ensure_account(session: Session, owner_id: str) -> PointsAccount:
    account = session.query(PointsAccount).filter(PointsAccount.owner_id == owner_id).one_or_none()
    if account is not None:
        return account
    try:
        with session.begin_nested():
            account = PointsAccount(owner_id=owner_id, balance=0)
            session.add(account)
            session.flush()
        return account
    except IntegrityError:
        account = session.query(PointsAccount).filter(PointsAccount.owner_id == owner_id).one()
        return account


def _lock_account(session: Session, owner_id: str) -> PointsAccount:
    """取得账户行写锁并读到最新余额。

    PostgreSQL 使用行锁；SQLite 通过一次空更新提前拿到写锁，从而让并发结算与签到串行化。
    """
    ensure_account(session, owner_id)
    session.query(PointsAccount).filter(PointsAccount.owner_id == owner_id).update(
        {"updated_at": utcnow()}, synchronize_session=False
    )
    session.flush()
    return (
        session.query(PointsAccount)
        .filter(PointsAccount.owner_id == owner_id)
        .populate_existing()
        .with_for_update()
        .one()
    )


def _grant_sort_key(grant: PointsGrant) -> Tuple[int, datetime, datetime, str]:
    """消费顺序：先过期先使用，永久积分最后使用。"""
    return (
        1 if grant.expires_at is None else 0,
        grant.expires_at or datetime.max,
        grant.granted_at or datetime.min,
        grant.id or "",
    )


def _ensure_grant_coverage_locked(session: Session, account: PointsAccount, owner_id: str) -> None:
    """历史余额兜底：若账户余额大于发放批次剩余总额，则补一条永久有效余额批次。"""
    total_remaining = int(
        session.query(func.coalesce(func.sum(PointsGrant.remaining), 0))
        .filter(PointsGrant.owner_id == owner_id, PointsGrant.remaining > 0)
        .scalar()
        or 0
    )
    diff = int(account.balance or 0) - total_remaining
    if diff <= 0:
        return
    now = utcnow()
    session.add(
        PointsGrant(
            owner_id=owner_id,
            reason="legacy_balance",
            amount=diff,
            remaining=diff,
            ref_id=f"legacy:{owner_id}:{uuid4().hex[:8]}",
            note="历史积分余额",
            granted_at=now,
            expires_at=None,
        )
    )
    session.flush()


def sync_grants(session: Session, owner_id: str, commit: bool = False) -> None:
    """保证历史账户余额有对应的发放批次可展示与扣减。"""
    account = ensure_account(session, owner_id)
    total_remaining = int(
        session.query(func.coalesce(func.sum(PointsGrant.remaining), 0))
        .filter(PointsGrant.owner_id == owner_id, PointsGrant.remaining > 0)
        .scalar()
        or 0
    )
    if int(account.balance or 0) <= total_remaining:
        return
    account = _lock_account(session, owner_id)
    _ensure_grant_coverage_locked(session, account, owner_id)
    if commit:
        session.commit()
    else:
        session.flush()


def _expire_due_locked(
    session: Session,
    account: PointsAccount,
    owner_id: str,
    now: Optional[datetime] = None,
) -> int:
    """在已持有账户行锁的情况下，把到期未使用的积分批次清零并写扣减流水。"""
    now = now or utcnow()
    grants = (
        session.query(PointsGrant)
        .filter(
            PointsGrant.owner_id == owner_id,
            PointsGrant.remaining > 0,
            PointsGrant.expires_at.isnot(None),
            PointsGrant.expires_at <= now,
        )
        .order_by(PointsGrant.expires_at.asc(), PointsGrant.granted_at.asc(), PointsGrant.id.asc())
        .all()
    )
    if not grants:
        return 0
    total_expired = 0
    offset = 0
    for grant in grants:
        amount = int(grant.remaining or 0)
        if amount <= 0:
            continue
        balance = max(0, int(account.balance or 0))
        deduct = min(amount, balance)
        grant.remaining = 0
        grant.expired_at = now
        if deduct > 0:
            new_balance = balance - deduct
            account.balance = new_balance
            account.updated_at = now
            session.add(
                PointsLedger(
                    owner_id=owner_id,
                    delta=-deduct,
                    balance_after=new_balance,
                    reason="expired",
                    ref_id=f"expire:{grant.id}",
                    note="积分过期自动扣除",
                    created_at=now + timedelta(microseconds=offset),
                )
            )
            total_expired += deduct
            offset += 1
        session.add(grant)
    session.flush()
    return total_expired


def expire_due_grants(session: Session, owner_id: str, commit: bool = False) -> int:
    """惰性自动过期：在读取账户、查询明细、签到、登录或消耗积分前扣除到期未用积分。"""
    now = utcnow()
    has_due = (
        session.query(PointsGrant.id)
        .filter(
            PointsGrant.owner_id == owner_id,
            PointsGrant.remaining > 0,
            PointsGrant.expires_at.isnot(None),
            PointsGrant.expires_at <= now,
        )
        .first()
        is not None
    )
    if not has_due:
        return 0
    account = _lock_account(session, owner_id)
    expired = _expire_due_locked(session, account, owner_id, now)
    if commit:
        session.commit()
    else:
        session.flush()
    return expired


def _consume_grants(session: Session, owner_id: str, amount: int) -> None:
    """按先到期先消耗顺序扣减发放批次的剩余额度。"""
    if amount <= 0:
        return
    grants = (
        session.query(PointsGrant)
        .filter(PointsGrant.owner_id == owner_id, PointsGrant.remaining > 0)
        .all()
    )
    left = int(amount)
    for grant in sorted(grants, key=_grant_sort_key):
        if left <= 0:
            break
        take = min(int(grant.remaining or 0), left)
        if take <= 0:
            continue
        grant.remaining = int(grant.remaining or 0) - take
        session.add(grant)
        left -= take
    session.flush()


def get_balance(session: Session, owner_id: str) -> int:
    expire_due_grants(session, owner_id, commit=False)
    account = ensure_account(session, owner_id)
    return int(account.balance or 0)


def points_status(session: Session, owner_id: str) -> Dict[str, object]:
    sync_grants(session, owner_id, commit=False)
    expire_due_grants(session, owner_id, commit=False)
    account = ensure_account(session, owner_id)
    today = beijing_today()
    checked = (
        session.query(CheckIn.id)
        .filter(CheckIn.owner_id == owner_id, CheckIn.checkin_date == today.isoformat())
        .first()
        is not None
    )
    return {
        "balance": int(account.balance or 0),
        "checked_in_today": checked,
        "reward": CHECKIN_REWARD,
        "today": today.isoformat(),
    }


def award_checkin(session: Session, owner_id: str) -> Dict[str, object]:
    """每天（北京时间）只奖励一次；唯一约束与行锁共同防止并发重复发放。"""
    today = beijing_today()
    day = today.isoformat()
    try:
        account = _lock_account(session, owner_id)
        existing = (
            session.query(CheckIn)
            .filter(CheckIn.owner_id == owner_id, CheckIn.checkin_date == day)
            .one_or_none()
        )
        now = utcnow()
        if existing is not None:
            _expire_due_locked(session, account, owner_id, now)
            session.commit()
            return {
                **points_status(session, owner_id),
                "already_checked_in": True,
                "ledger_item": None,
            }
        _ensure_grant_coverage_locked(session, account, owner_id)
        _expire_due_locked(session, account, owner_id, now)
        new_balance = int(account.balance or 0) + CHECKIN_REWARD
        account.balance = new_balance
        account.updated_at = now
        session.add(CheckIn(owner_id=owner_id, checkin_date=day, points=CHECKIN_REWARD))
        session.add(
            PointsGrant(
                owner_id=owner_id,
                reason="checkin",
                amount=CHECKIN_REWARD,
                remaining=CHECKIN_REWARD,
                ref_id=f"checkin:{day}",
                note="每日签到",
                granted_at=now,
                expires_at=add_one_month(now),
            )
        )
        ledger = PointsLedger(
            owner_id=owner_id,
            delta=CHECKIN_REWARD,
            balance_after=new_balance,
            reason="checkin",
            ref_id="checkin:{}".format(day),
            note="每日签到",
        )
        session.add(ledger)
        session.commit()
        return {
            "balance": new_balance,
            "checked_in_today": True,
            "reward": CHECKIN_REWARD,
            "today": day,
            "already_checked_in": False,
            "ledger_item": ledger,
        }
    except IntegrityError:
        # 多标签页/多进程同时提交时，唯一约束兜底：回滚后返回已签到状态，不重复加分。
        session.rollback()
        return {
            **points_status(session, owner_id),
            "already_checked_in": True,
            "ledger_item": None,
        }


def settle_usage(
    session: Session,
    owner_id: str,
    tokens_in: int,
    tokens_out: int,
    model: str,
    ref_id: str,
    note: str = "",
    points_per_1k: float = 1.0,
) -> Tuple[int, Optional[PointsLedger]]:
    """结算一次内置模型成功调用：去重、按模型费率扣减且余额永不为负。"""
    if ref_id:
        existing = (
            session.query(PointsLedger)
            .filter(PointsLedger.owner_id == owner_id, PointsLedger.ref_id == ref_id)
            .one_or_none()
        )
        if existing is not None:
            return int(existing.delta or 0), existing

    due = points_cost(tokens_in, tokens_out, points_per_1k)
    try:
        account = _lock_account(session, owner_id)
        if ref_id:
            existing = (
                session.query(PointsLedger)
                .filter(PointsLedger.owner_id == owner_id, PointsLedger.ref_id == ref_id)
                .one_or_none()
            )
            if existing is not None:
                session.commit()
                return int(existing.delta or 0), existing
        now = utcnow()
        _ensure_grant_coverage_locked(session, account, owner_id)
        _expire_due_locked(session, account, owner_id, now)
        balance = max(0, int(account.balance or 0))
        actual = min(balance, due)
        new_balance = balance - actual
        account.balance = new_balance
        account.updated_at = now
        _consume_grants(session, owner_id, actual)
        ledger = PointsLedger(
            owner_id=owner_id,
            delta=-actual,
            balance_after=new_balance,
            reason="builtin_usage",
            ref_id=(ref_id or None),
            model=(model or "")[:200],
            note=(note or "内置模型调用")[:300],
            tokens_in=max(0, int(tokens_in or 0)),
            tokens_out=max(0, int(tokens_out or 0)),
        )
        session.add(ledger)
        session.commit()
        return -actual, ledger
    except IntegrityError:
        session.rollback()
        existing = (
            session.query(PointsLedger)
            .filter(PointsLedger.owner_id == owner_id, PointsLedger.ref_id == ref_id)
            .one_or_none()
        )
        if existing is not None:
            return int(existing.delta or 0), existing
        raise


def _award_bonus(
    session: Session,
    owner_id: str,
    amount: int,
    reason: str,
    note: str,
    ref_id: Optional[str],
    commit: bool = True,
) -> PointsLedger:
    """发放一次性奖励并写入积分流水与发放批次；与签到/结算共用行锁，保证余额与流水一致。"""
    account = _lock_account(session, owner_id)
    if ref_id:
        # 同一 ref_id 只发放一次，既保证幂等也避免并发重复加分。
        existing = (
            session.query(PointsLedger)
            .filter(PointsLedger.owner_id == owner_id, PointsLedger.ref_id == ref_id)
            .one_or_none()
        )
        if existing is not None:
            if commit:
                session.commit()
            else:
                session.flush()
            return existing
    now = utcnow()
    _ensure_grant_coverage_locked(session, account, owner_id)
    _expire_due_locked(session, account, owner_id, now)
    new_balance = int(account.balance or 0) + int(amount)
    account.balance = new_balance
    account.updated_at = now
    session.add(
        PointsGrant(
            owner_id=owner_id,
            reason=reason,
            amount=int(amount),
            remaining=int(amount),
            ref_id=ref_id,
            note=note,
            granted_at=now,
            expires_at=add_one_month(now) if reason in EXPIRING_GRANT_REASONS else None,
        )
    )
    ledger = PointsLedger(
        owner_id=owner_id,
        delta=int(amount),
        balance_after=new_balance,
        reason=reason,
        ref_id=ref_id,
        note=note,
    )
    session.add(ledger)
    if commit:
        session.commit()
    else:
        session.flush()
    return ledger


def award_signup_bonus(session: Session, owner_id: str, commit: bool = True) -> PointsLedger:
    """新用户注册默认赠送 75 积分，有效期一个月。"""
    return _award_bonus(
        session,
        owner_id,
        SIGNUP_BONUS,
        reason="signup_bonus",
        note="新用户注册赠送",
        ref_id=f"signup:{owner_id}",
        commit=commit,
    )


def list_ledger(session: Session, owner_id: str, limit: int = 50, offset: int = 0) -> List[PointsLedger]:
    limit = max(1, min(int(limit or 50), 200))
    offset = max(0, int(offset or 0))
    return (
        session.query(PointsLedger)
        .filter(PointsLedger.owner_id == owner_id)
        .order_by(PointsLedger.created_at.desc(), PointsLedger.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )


def count_ledger(session: Session, owner_id: str) -> int:
    return int(
        session.query(func.count(PointsLedger.id))
        .filter(PointsLedger.owner_id == owner_id)
        .scalar()
        or 0
    )


def list_grants(session: Session, owner_id: str, limit: int = 100, offset: int = 0) -> List[PointsGrant]:
    limit = max(1, min(int(limit or 100), 200))
    offset = max(0, int(offset or 0))
    return (
        session.query(PointsGrant)
        .filter(PointsGrant.owner_id == owner_id)
        .order_by(PointsGrant.granted_at.desc(), PointsGrant.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )


def count_grants(session: Session, owner_id: str) -> int:
    return int(
        session.query(func.count(PointsGrant.id))
        .filter(PointsGrant.owner_id == owner_id)
        .scalar()
        or 0
    )


def grant_status(grant: PointsGrant, now: Optional[datetime] = None) -> str:
    now = now or utcnow()
    if int(grant.remaining or 0) <= 0:
        return "expired" if grant.expired_at is not None else "used"
    if grant.expires_at is not None and grant.expires_at <= now:
        return "expired"
    return "active"
