from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
import threading
from typing import Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.api.deps import current_user, get_db
from app.models import (
    Finding,
    MODEL_SOURCE_BUILTIN,
    MODEL_SOURCE_PERSONAL,
    Patch,
    PointsLedger,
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

_SUMMARY_CACHE: Dict[str, Tuple[tuple, dict]] = {}
_ACTIVITY_CACHE: Dict[str, Tuple[tuple, dict]] = {}
_CACHE_LOCK = threading.Lock()
_CACHE_LIMIT = 512


def _usage_signature(session: Session, user: User) -> tuple:
    """包含条数、时间边界与 Token 总量，历史记录原地修正也能触发失效。"""
    row = (
        session.query(
            func.count(TokenUsage.id),
            func.max(TokenUsage.created_at),
            func.coalesce(func.sum(TokenUsage.tokens_in), 0),
            func.coalesce(func.sum(TokenUsage.tokens_out), 0),
            func.max(TokenUsage.id),
        )
        .filter(TokenUsage.owner_id == user.id)
        .one()
    )
    return (
        int(row[0] or 0),
        row[1],
        int(row[2] or 0),
        int(row[3] or 0),
        row[4],
    )


def _task_signature(session: Session, user: User) -> tuple:
    row = (
        session.query(func.count(Scan.id), func.max(Scan.finished_at))
        .join(Project, Project.id == Scan.project_id)
        .filter(
            Project.owner_id == user.id,
            Scan.started_at.isnot(None),
            Scan.finished_at.isnot(None),
        )
        .one()
    )
    return (int(row[0] or 0), row[1])


def _cache_get(cache: Dict[str, Tuple[tuple, dict]], key: str, signature: tuple) -> Optional[dict]:
    with _CACHE_LOCK:
        entry = cache.get(key)
        if entry is None or entry[0] != signature:
            return None
        return entry[1]


def _cache_set(cache: Dict[str, Tuple[tuple, dict]], key: str, signature: tuple, payload: dict) -> None:
    with _CACHE_LOCK:
        if key not in cache and len(cache) >= _CACHE_LIMIT:
            cache.pop(next(iter(cache)), None)
        cache[key] = (signature, payload)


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


def _resolve_usage_sources(
    session: Session, owner_id: str, rows: List[TokenUsage]
) -> Dict[str, Tuple[str, int, str]]:
    """确定每条用量来自个人 API/内置模型，并记录来源是原始登记、历史推断还是未确认。"""
    resolved: Dict[str, Tuple[str, int, str]] = {}
    pending: List[TokenUsage] = []
    for row in rows:
        if row.source in (MODEL_SOURCE_PERSONAL, MODEL_SOURCE_BUILTIN):
            resolved[row.id] = (row.source, max(0, int(row.points_cost or 0)), "recorded")
        else:
            pending.append(row)
    if not pending:
        return resolved
    ledgers = (
        session.query(PointsLedger)
        .filter(
            PointsLedger.owner_id == owner_id,
            PointsLedger.reason == "builtin_usage",
        )
        .order_by(PointsLedger.created_at.asc())
        .all()
    )
    used: set[int] = set()
    pending.sort(key=lambda item: item.created_at or datetime.min)
    for row in pending:
        best_index: Optional[int] = None
        best_diff: Optional[float] = None
        for index, ledger in enumerate(ledgers):
            if index in used:
                continue
            if (
                (ledger.model or "") != (row.model or "")
                or int(ledger.tokens_in or 0) != int(row.tokens_in or 0)
                or int(ledger.tokens_out or 0) != int(row.tokens_out or 0)
            ):
                continue
            diff = 0.0
            if ledger.created_at and row.created_at:
                diff = abs((ledger.created_at - row.created_at).total_seconds())
            if best_diff is None or diff < best_diff:
                best_diff = diff
                best_index = index
        if best_index is not None:
            used.add(best_index)
            ledger = ledgers[best_index]
            source = MODEL_SOURCE_BUILTIN
            points = abs(int(ledger.delta or 0))
            origin = "inferred"
        else:
            source = MODEL_SOURCE_PERSONAL
            points = 0
            origin = "unknown"
        resolved[row.id] = (source, points, origin)
    return resolved


def _project_map(
    session: Session, user: User, rows: List[TokenUsage]
) -> Dict[str, Tuple[str, str, str]]:
    scan_ids = {row.scan_id for row in rows if row.scan_id}
    if not scan_ids:
        return {}
    records = (
        session.query(Scan.id, Project.id, Project.name, Scan.objective)
        .join(Project, Project.id == Scan.project_id)
        .filter(Project.owner_id == user.id, Scan.id.in_(scan_ids))
        .all()
    )
    return {
        scan_id: (project_id, name or "", objective or "")
        for scan_id, project_id, name, objective in records
    }


def _record_out(
    row: TokenUsage,
    project_id: Optional[str],
    project_name: str,
    objective: str,
    source: str,
    points_cost: int,
    origin: str = "recorded",
) -> UsageRecordOut:
    metering_status = "registered" if origin == "recorded" else "pending"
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
        scan_id=row.scan_id,
        project_id=project_id,
        project_name=project_name,
        objective=objective,
        source=source,
        points_cost=points_cost,
        source_origin=origin,
        metering_status=metering_status,
        operation_type="",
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
    today = _local_today()
    signature = (today.isoformat(), _usage_signature(session, user), _task_signature(session, user))
    cached = _cache_get(_SUMMARY_CACHE, user.id, signature)
    if cached is not None:
        return UsageSummaryOut.model_validate(cached)
    rows = (
        session.query(
            TokenUsage.created_at,
            TokenUsage.tokens_in,
            TokenUsage.tokens_out,
            TokenUsage.kind,
            TokenUsage.model,
        )
        .filter(TokenUsage.owner_id == user.id)
        .all()
    )

    tokens_in = 0
    tokens_out = 0
    scan_calls = 0
    patch_calls = 0
    model_counts: Dict[str, int] = {}
    daily: Dict[date, int] = {}
    recent_calls: Dict[date, int] = {}
    calls_7d = 0
    recent_start = _local_today() - timedelta(days=6)
    for created_at, item_in, item_out, kind, model in rows:
        amount = int(item_in or 0) + int(item_out or 0)
        tokens_in += int(item_in or 0)
        tokens_out += int(item_out or 0)
        model_name = (model or "").strip()
        if model_name:
            model_counts[model_name] = model_counts.get(model_name, 0) + 1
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
    favorite_model = None
    favorite_model_calls = 0
    for model_name, count in model_counts.items():
        if count > favorite_model_calls or (
            count == favorite_model_calls
            and favorite_model is not None
            and model_name < favorite_model
        ):
            favorite_model = model_name
            favorite_model_calls = count
    result = UsageSummaryOut(
        total_tokens=tokens_in + tokens_out,
        tokens_in=tokens_in,
        tokens_out=tokens_out,
        calls=len(rows),
        favorite_model=favorite_model,
        favorite_model_calls=favorite_model_calls,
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
    # 计算期间若发生写入或任务状态变化，放弃发布旧结果，下一次请求重新计算。
    current_signature = (
        today.isoformat(),
        _usage_signature(session, user),
        _task_signature(session, user),
    )
    if current_signature == signature:
        _cache_set(_SUMMARY_CACHE, user.id, signature, result.model_dump(mode="json"))
    return result


@router.get("/activity", response_model=UsageActivityOut)
def usage_activity(
    days: int = Query(default=371, ge=30, le=730),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> UsageActivityOut:
    _ensure_backfill(session, user)
    today = _local_today()
    signature = (today.isoformat(), _usage_signature(session, user))
    cache_key = "{}:{}".format(user.id, days)
    cached = _cache_get(_ACTIVITY_CACHE, cache_key, signature)
    if cached is not None:
        return UsageActivityOut.model_validate(cached)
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
    result = UsageActivityOut(start=start_date.isoformat(), end=today.isoformat(), days=points)
    if (today.isoformat(), _usage_signature(session, user)) == signature:
        _cache_set(_ACTIVITY_CACHE, cache_key, signature, result.model_dump(mode="json"))
    return result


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
    query, start_date, end_date = _filtered_query(session, user, range_key, start, end)
    total = int(query.count())
    token_totals = query.with_entities(
        func.coalesce(func.sum(TokenUsage.tokens_in), 0),
        func.coalesce(func.sum(TokenUsage.tokens_out), 0),
    ).one()
    tokens_in_total = int(token_totals[0] or 0)
    tokens_out_total = int(token_totals[1] or 0)
    total_tokens = tokens_in_total + tokens_out_total
    rows = query.order_by(TokenUsage.created_at.desc(), TokenUsage.id.desc()).limit(limit).all()
    sources = _resolve_usage_sources(session, user.id, rows)
    projects = _project_map(session, user, rows)
    items = []
    for row in rows:
        source, points, origin = sources[row.id]
        project_id, project_name, objective = projects.get(row.scan_id or "", (None, "", ""))
        items.append(
            _record_out(row, project_id, project_name, objective, source, points, origin)
        )
    today = _local_today()
    if start_date is None:
        earliest = query.with_entities(func.min(TokenUsage.created_at)).scalar()
        period_start = _local_date(earliest).isoformat() if earliest else today.isoformat()
    else:
        period_start = start_date.isoformat()
    period_end = (end_date + timedelta(days=1) if end_date is not None else today + timedelta(days=1))
    return UsageRecordsOut(
        total=total,
        total_tokens=int(total_tokens),
        items=items,
        period_start=period_start,
        period_end_exclusive=period_end.isoformat(),
        timezone=datetime.now().astimezone().tzname() or str(LOCAL_TZ),
        returned=len(items),
        has_more=total > len(items),
        tokens_in=tokens_in_total,
        tokens_out=tokens_out_total,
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
    sources = _resolve_usage_sources(session, user.id, rows)
    projects = _project_map(session, user, rows)
    lines = ["时间,项目名称,模型名称,Token 消耗,积分消耗"]
    for row in rows:
        source, points, _origin = sources[row.id]
        _, project_name, objective = projects.get(row.scan_id or "", (None, "", ""))
        tokens_value = "-" if source == MODEL_SOURCE_BUILTIN else str(
            int(row.tokens_in or 0) + int(row.tokens_out or 0)
        )
        points_value = f"{points:.2f}" if source == MODEL_SOURCE_BUILTIN else "-"
        lines.append(
            ",".join(
                [
                    _csv_cell(
                        row.created_at.replace(tzinfo=timezone.utc)
                        .astimezone(LOCAL_TZ)
                        .strftime("%Y-%m-%d %H:%M")
                    ),
                    _csv_cell(objective or project_name or "-"),
                    _csv_cell(row.model or ""),
                    tokens_value,
                    points_value,
                ]
            )
        )
    content = "\ufeff" + "\r\n".join(lines)
    return Response(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="token-usage.csv"'},
    )


@router.get("/export/reconcile")
def export_usage_reconcile(
    range_key: str = Query(default="7d", alias="range", pattern="^(today|7d|30d|all|custom)$"),
    start: Optional[str] = Query(default=None),
    end: Optional[str] = Query(default=None),
    limit: int = Query(default=50000, ge=1, le=100000),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> Response:
    """受权限保护的个人用量对账导出：不含项目正文、提示文本、报告或密钥。"""
    _ensure_backfill(session, user)
    query, start_date, end_date = _filtered_query(session, user, range_key, start, end)
    total = int(query.count())
    rows = query.order_by(TokenUsage.created_at.desc(), TokenUsage.id.desc()).limit(limit).all()
    sources = _resolve_usage_sources(session, user.id, rows)
    today = _local_today()
    if start_date is None:
        earliest = query.with_entities(func.min(TokenUsage.created_at)).scalar()
        period_start = _local_date(earliest).isoformat() if earliest else today.isoformat()
    else:
        period_start = start_date.isoformat()
    period_end = (end_date + timedelta(days=1) if end_date is not None else today + timedelta(days=1))
    tz_name = datetime.now().astimezone().tzname() or str(LOCAL_TZ)
    complete = total <= len(rows)
    lines = [
        "记录ID,时间,类别,模型,输入Token,输出Token,合计Token,来源,来源可信度,计量状态,积分消耗,操作类型,期间开始,期间结束(不含),时区,导出完整,期间总记录数"
    ]
    for row in rows:
        source, points, origin = sources[row.id]
        metering_status = "registered" if origin == "recorded" else "pending"
        time_text = (
            row.created_at.replace(tzinfo=timezone.utc)
            .astimezone(LOCAL_TZ)
            .strftime("%Y-%m-%d %H:%M:%S")
            if row.created_at
            else ""
        )
        lines.append(
            ",".join(
                [
                    _csv_cell(row.id),
                    _csv_cell(time_text),
                    _csv_cell(row.kind or ""),
                    _csv_cell(row.model or ""),
                    str(int(row.tokens_in or 0)),
                    str(int(row.tokens_out or 0)),
                    str(int(row.tokens_in or 0) + int(row.tokens_out or 0)),
                    _csv_cell(source),
                    _csv_cell(origin),
                    _csv_cell(metering_status),
                    "{:.2f}".format(points or 0),
                    _csv_cell(""),
                    _csv_cell(period_start),
                    _csv_cell(period_end.isoformat()),
                    _csv_cell(tz_name),
                    "true" if complete else "false",
                    str(total),
                ]
            )
        )
    content = "\ufeff" + "\r\n".join(lines)
    filename = "token-usage-reconcile{}.csv".format("" if complete else "-partial")
    return Response(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="{}"'.format(filename),
            "X-Export-Complete": "true" if complete else "false",
            "X-Export-Total": str(total),
            "X-Export-Returned": str(len(rows)),
        },
    )
