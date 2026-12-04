from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from typing import Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.api.deps import current_user, get_db
from app.models import (
    Finding,
    Patch,
    Project,
    Scan,
    TokenUsage,
    User,
)
from app.schemas import (
    UsageActivityOut,
    UsageCallDayOut,
    UsageDayOut,
    UsageRecordOut,
    UsageRecordsOut,
    UsageSummaryOut,
)

router = APIRouter(prefix="/api/usage", tags=["usage"])

KIND_LABELS = {"scan": "审查", "patch": "补丁"}
LOCAL_TZ = datetime.now().astimezone().tzinfo


def _local_today() -> date:
    return datetime.now(LOCAL_TZ).date()


def _local_date(value: datetime) -> date:
    return value.replace(tzinfo=timezone.utc).astimezone(LOCAL_TZ).date()


def _utc_floor(day: date) -> datetime:
    return (
        datetime.combine(day, time.min, tzinfo=LOCAL_TZ)
        .astimezone(timezone.utc)
        .replace(tzinfo=None)
    )


def _ensure_backfill(session: Session, user: User) -> None:
    """为尚未执行迁移回填的环境补齐历史 scans / patches 汇总数据。"""
    has_record = (
        session.query(TokenUsage.id).filter(TokenUsage.owner_id == user.id).first()
    )
    if has_record is not None:
        return

    scans = (
        session.query(Scan)
        .join(Project, Project.id == Scan.project_id)
        .filter(
            Project.owner_id == user.id,
            (Scan.tokens_in + Scan.tokens_out) > 0,
        )
        .all()
    )
    patches = (
        session.query(Patch)
        .join(Finding, Finding.id == Patch.finding_id)
        .join(Project, Project.id == Finding.project_id)
        .filter(
            Project.owner_id == user.id,
            (Patch.tokens_in + Patch.tokens_out) > 0,
        )
        .all()
    )
    if not scans and not patches:
        return

    for scan in scans:
        target = (scan.target_url or "源码审查").strip()
        session.add(
            TokenUsage(
                owner_id=user.id,
                scan_id=scan.id,
                kind="scan",
                model=scan.model or "",
                note=("自主安全审查 · {}".format(target))[:300],
                tokens_in=int(scan.tokens_in or 0),
                tokens_out=int(scan.tokens_out or 0),
                created_at=scan.finished_at or scan.started_at or scan.created_at,
            )
        )
    for patch in patches:
        finding = session.get(Finding, patch.finding_id)
        session.add(
            TokenUsage(
                owner_id=user.id,
                scan_id=finding.scan_id if finding is not None else None,
                kind="patch",
                model=patch.model or "",
                note=("补丁生成 · {}".format(finding.title if finding is not None else ""))[:300],
                tokens_in=int(patch.tokens_in or 0),
                tokens_out=int(patch.tokens_out or 0),
                created_at=patch.created_at,
            )
        )
    session.commit()


def _parse_date(value: Optional[str], label: str) -> Optional[date]:
    if not value:
        return None
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(status_code=400, detail="{}格式应为 YYYY-MM-DD".format(label))


def _range_bounds(
    range_key: str, start: Optional[str], end: Optional[str]
) -> Tuple[Optional[date], Optional[date]]:
    today = _local_today()
    if range_key == "today":
        return today, today
    if range_key == "7d":
        return today - timedelta(days=6), today
    if range_key == "30d":
        return today - timedelta(days=29), today
    if range_key == "custom":
        start_date = _parse_date(start, "开始日期") or today - timedelta(days=29)
        end_date = _parse_date(end, "结束日期") or today
        if start_date > end_date:
            raise HTTPException(status_code=400, detail="开始日期不能晚于结束日期")
        return start_date, end_date
    return None, None


def _filtered_query(
    session: Session,
    user: User,
    range_key: str,
    start: Optional[str],
    end: Optional[str],
):
    start_date, end_date = _range_bounds(range_key, start, end)
    query = session.query(TokenUsage).filter(TokenUsage.owner_id == user.id)
    if start_date is not None:
        query = query.filter(TokenUsage.created_at >= _utc_floor(start_date))
    if end_date is not None:
        query = query.filter(
            TokenUsage.created_at < _utc_floor(end_date + timedelta(days=1))
        )
    return query, start_date, end_date


def _kind_label(kind: str) -> str:
    return KIND_LABELS.get(kind, "其他")


def _record_out(row: TokenUsage) -> UsageRecordOut:
    return UsageRecordOut(
        id=row.id,
        created_at=row.created_at,
        kind=row.kind,
        kind_label=_kind_label(row.kind),
        note=row.note,
        model=row.model,
        tokens_in=int(row.tokens_in or 0),
        tokens_out=int(row.tokens_out or 0),
        tokens_total=int(row.tokens_in or 0) + int(row.tokens_out or 0),
    )


def _streaks(active_dates: List[date]) -> Tuple[int, int]:
    """返回（历史最长连续天数，截至今天的当前连续天数）。"""
    if not active_dates:
        return 0, 0
    ordered = sorted(set(active_dates))
    longest = 1
    running = 1
    for index in range(1, len(ordered)):
        if (ordered[index] - ordered[index - 1]).days == 1:
            running += 1
        else:
            running = 1
        longest = max(longest, running)

    today = _local_today()
    cursor = today if today in ordered else today - timedelta(days=1)
    active = set(ordered)
    current = 0
    while cursor in active:
        current += 1
        cursor -= timedelta(days=1)
    return longest, current


@router.get("/summary", response_model=UsageSummaryOut)
def usage_summary(
    session: Session = Depends(get_db), user: User = Depends(current_user)
) -> UsageSummaryOut:
    _ensure_backfill(session, user)
    rows = (
        session.query(
            TokenUsage.created_at,
            TokenUsage.tokens_in,
            TokenUsage.tokens_out,
            TokenUsage.kind,
        )
        .filter(TokenUsage.owner_id == user.id)
        .all()
    )

    tokens_in = 0
    tokens_out = 0
    scan_calls = 0
    patch_calls = 0
    daily: Dict[date, int] = {}
    recent_calls: Dict[date, int] = {}
    calls_7d = 0
    recent_start = _local_today() - timedelta(days=6)
    for created_at, item_in, item_out, kind in rows:
        amount = int(item_in or 0) + int(item_out or 0)
        tokens_in += int(item_in or 0)
        tokens_out += int(item_out or 0)
        if kind == "scan":
            scan_calls += 1
        elif kind == "patch":
            patch_calls += 1
        if created_at is None:
            continue
        local_day = _local_date(created_at)
        daily[local_day] = daily.get(local_day, 0) + amount
        if local_day >= recent_start:
            recent_calls[local_day] = recent_calls.get(local_day, 0) + 1
            calls_7d += 1

    call_days = []
    cursor = recent_start
    while cursor <= _local_today():
        call_days.append(UsageCallDayOut(date=cursor.isoformat(), calls=recent_calls.get(cursor, 0)))
        cursor += timedelta(days=1)

    peak_day: Optional[date] = None
    peak_tokens = 0
    for day, amount in daily.items():
        if amount > peak_tokens:
            peak_day = day
            peak_tokens = amount

    task_rows = (
        session.query(Scan.started_at, Scan.finished_at)
        .join(Project, Project.id == Scan.project_id)
        .filter(
            Project.owner_id == user.id,
            Scan.started_at.isnot(None),
            Scan.finished_at.isnot(None),
        )
        .all()
    )
    longest_task = 0
    for started_at, finished_at in task_rows:
        seconds = (finished_at - started_at).total_seconds()
        if seconds > longest_task:
            longest_task = seconds

    longest_streak, current_streak = _streaks(
        [day for day, amount in daily.items() if amount > 0]
    )
    return UsageSummaryOut(
        total_tokens=tokens_in + tokens_out,
        tokens_in=tokens_in,
        tokens_out=tokens_out,
        calls=len(rows),
        scan_calls=scan_calls,
        patch_calls=patch_calls,
        calls_7d=calls_7d,
        call_days=call_days,
        peak_day_tokens=peak_tokens,
        peak_day=peak_day.isoformat() if peak_day else None,
        longest_task_seconds=int(longest_task),
        longest_streak_days=longest_streak,
        current_streak_days=current_streak,
    )


@router.get("/activity", response_model=UsageActivityOut)
def usage_activity(
    days: int = Query(default=371, ge=30, le=730),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> UsageActivityOut:
    _ensure_backfill(session, user)
    today = _local_today()
    start_date = today - timedelta(days=days - 1)
    rows = (
        session.query(TokenUsage.created_at, TokenUsage.tokens_in, TokenUsage.tokens_out)
        .filter(
            TokenUsage.owner_id == user.id,
            TokenUsage.created_at >= _utc_floor(start_date),
        )
        .all()
    )
    totals: Dict[date, int] = {}
    for created_at, item_in, item_out in rows:
        if created_at is None:
            continue
        day = _local_date(created_at)
        totals[day] = totals.get(day, 0) + int(item_in or 0) + int(item_out or 0)

    points: List[UsageDayOut] = []
    cursor = start_date
    while cursor <= today:
        points.append(UsageDayOut(date=cursor.isoformat(), tokens=totals.get(cursor, 0)))
        cursor += timedelta(days=1)
    return UsageActivityOut(start=start_date.isoformat(), end=today.isoformat(), days=points)


@router.get("/records", response_model=UsageRecordsOut)
def usage_records(
    range_key: str = Query(default="7d", alias="range", pattern="^(today|7d|30d|all|custom)$"),
    start: Optional[str] = Query(default=None),
    end: Optional[str] = Query(default=None),
    limit: int = Query(default=200, ge=1, le=1000),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> UsageRecordsOut:
    _ensure_backfill(session, user)
    query, _, _ = _filtered_query(session, user, range_key, start, end)
    total = query.count()
    total_tokens = (
        query.with_entities(
            func.coalesce(func.sum(TokenUsage.tokens_in + TokenUsage.tokens_out), 0)
        ).scalar()
        or 0
    )
    rows = query.order_by(TokenUsage.created_at.desc()).limit(limit).all()
    return UsageRecordsOut(
        total=int(total),
        total_tokens=int(total_tokens),
        items=[_record_out(row) for row in rows],
    )


def _csv_cell(value: str) -> str:
    text = value.replace('"', '""')
    return '"{}"'.format(text)


@router.get("/export")
def export_usage(
    range_key: str = Query(default="7d", alias="range", pattern="^(today|7d|30d|all|custom)$"),
    start: Optional[str] = Query(default=None),
    end: Optional[str] = Query(default=None),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> Response:
    _ensure_backfill(session, user)
    query, _, _ = _filtered_query(session, user, range_key, start, end)
    rows = query.order_by(TokenUsage.created_at.desc()).limit(5000).all()
    lines = ["时间,使用记录,模型名称,Token 消耗"]
    for row in rows:
        lines.append(
            ",".join(
                [
                    _csv_cell(
                        row.created_at.replace(tzinfo=timezone.utc)
                        .astimezone(LOCAL_TZ)
                        .strftime("%Y-%m-%d %H:%M")
                    ),
                    _csv_cell("{} - {}".format(_kind_label(row.kind), row.note or "")),
                    _csv_cell(row.model or ""),
                    str(int(row.tokens_in or 0) + int(row.tokens_out or 0)),
                ]
            )
        )
    content = "\ufeff" + "\r\n".join(lines)
    return Response(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="token-usage.csv"'},
    )
