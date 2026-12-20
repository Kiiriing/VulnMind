from __future__ import annotations

import unicodedata
import uuid
from datetime import date
from typing import Dict, Iterable, List, Optional, Tuple

from sqlalchemy import func, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models import CheckIn, PetInteraction, PetProfile, new_id, utcnow
from app.services.points import beijing_today

DEFAULT_NICKNAME = "Pip"
ACTION_REWARDS: Dict[str, Tuple[int, int]] = {
    "pet": (1, 3),
    "feed": (2, 2),
    "play": (2, 2),
}
CHECKIN_AFFECTION = 5
LEVEL_THRESHOLDS: List[Tuple[int, int]] = [
    (1, 0),
    (2, 20),
    (3, 50),
    (4, 100),
    (5, 180),
    (6, 300),
    (7, 500),
]

EQUIPMENT_SLOTS = ("head", "neck", "plumage", "effect")
DEFAULT_EQUIPMENT: Dict[str, str] = {
    "head": "none",
    "neck": "none",
    "plumage": "default",
    "effect": "none",
}
SLOT_OPTIONS: Dict[str, Dict[str, int]] = {
    "head": {"none": 1, "headphones": 3, "goggles": 4, "detective": 5},
    "neck": {"none": 1, "red_scarf": 2, "brand_bandana": 3},
    "plumage": {"default": 1, "gold": 6, "starry": 7},
    "effect": {"none": 1, "feather": 1, "gold_glint": 6, "star_trail": 7},
}
EXTRA_UNLOCKS: List[Tuple[str, int]] = [
    ("shy", 2),
    ("special_hop", 3),
    ("special_celebrate", 6),
]


class PetError(Exception):
    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


def _valid_name(value: object) -> str:
    if not isinstance(value, str):
        raise PetError(422, "INVALID_INPUT", "昵称格式无效")
    stripped = value.strip()
    if not 1 <= len(stripped) <= 16:
        raise PetError(422, "INVALID_INPUT", "昵称长度需为 1–16 个字符")
    if any(unicodedata.category(char).startswith("C") for char in stripped):
        raise PetError(422, "INVALID_INPUT", "昵称不能包含控制字符")
    return stripped


def _level_for(affinity: int) -> Tuple[int, Optional[int]]:
    level = 1
    next_threshold: Optional[int] = None
    for index, (candidate_level, threshold) in enumerate(LEVEL_THRESHOLDS):
        if affinity >= threshold:
            level = candidate_level
        elif next_threshold is None:
            next_threshold = threshold
            break
    if level >= LEVEL_THRESHOLDS[-1][0]:
        next_threshold = None
    return level, next_threshold


def _unlocked_for(level: int) -> List[str]:
    unlocked: List[str] = []
    if level >= 1:
        unlocked.append("default")
    for slot in EQUIPMENT_SLOTS:
        for value, min_level in SLOT_OPTIONS[slot].items():
            if value in ("none", "default"):
                continue
            if min_level <= level and value not in unlocked:
                unlocked.append(value)
    for value, min_level in EXTRA_UNLOCKS:
        if min_level <= level and value not in unlocked:
            unlocked.append(value)
    return unlocked


def _sanitize_equipment(raw: Optional[dict]) -> Dict[str, str]:
    source = raw if isinstance(raw, dict) else {}
    result: Dict[str, str] = {}
    for slot in EQUIPMENT_SLOTS:
        value = source.get(slot, DEFAULT_EQUIPMENT[slot])
        if value not in SLOT_OPTIONS[slot]:
            value = DEFAULT_EQUIPMENT[slot]
        result[slot] = value
    return result


def _preferences_out(profile: Optional[PetProfile]) -> Dict[str, bool]:
    if profile is None:
        return {
            "speech_enabled": True,
            "message_enabled": True,
            "rest_enabled": True,
            "roam_enabled": True,
        }
    return {
        "speech_enabled": bool(profile.speech_enabled),
        "message_enabled": bool(profile.message_enabled),
        "rest_enabled": bool(profile.rest_enabled),
        "roam_enabled": bool(profile.roam_enabled),
    }


def _valid_checkin_count(session: Session, owner_id: str, today: date) -> int:
    start = settings.pet_affection_start_date or today.isoformat()
    try:
        start_date = date.fromisoformat(start)
    except ValueError:
        start_date = today
    start_iso = min(start_date, today).isoformat()
    return int(
        session.query(func.count(CheckIn.id))
        .filter(
            CheckIn.owner_id == owner_id,
            CheckIn.checkin_date >= start_iso,
            CheckIn.checkin_date <= today.isoformat(),
        )
        .scalar()
        or 0
    )


def _affinity_value(session: Session, owner_id: str, today: date) -> int:
    interaction_total = int(
        session.query(
            func.coalesce(
                func.sum(func.coalesce(PetInteraction.base_delta, 0) + func.coalesce(PetInteraction.first_delta, 0)),
                0,
            )
        )
        .filter(PetInteraction.owner_id == owner_id)
        .scalar()
        or 0
    )
    return interaction_total + _valid_checkin_count(session, owner_id, today) * CHECKIN_AFFECTION


def _today_stats(session: Session, owner_id: str, today: date) -> Dict[str, object]:
    day = today.isoformat()
    used: Dict[str, int] = {key: 0 for key in ACTION_REWARDS}
    rows = (
        session.query(PetInteraction.action, func.count(PetInteraction.id))
        .filter(
            PetInteraction.owner_id == owner_id,
            PetInteraction.reward_day == day,
            PetInteraction.base_delta > 0,
        )
        .group_by(PetInteraction.action)
        .all()
    )
    for action, count in rows:
        if action in used:
            used[action] = int(count or 0)
    earned = int(
        session.query(
            func.coalesce(
                func.sum(func.coalesce(PetInteraction.base_delta, 0) + func.coalesce(PetInteraction.first_delta, 0)),
                0,
            )
        )
        .filter(PetInteraction.owner_id == owner_id, PetInteraction.reward_day == day)
        .scalar()
        or 0
    )
    first_used = (
        session.query(PetInteraction.id)
        .filter(
            PetInteraction.owner_id == owner_id,
            PetInteraction.reward_day == day,
            PetInteraction.first_delta > 0,
        )
        .first()
        is not None
    )
    checked_in = (
        session.query(CheckIn.id)
        .filter(CheckIn.owner_id == owner_id, CheckIn.checkin_date == day)
        .first()
        is not None
    )
    return {
        "day": day,
        "checked_in": checked_in,
        "first_interaction": first_used,
        "used": used,
        "earned": earned,
    }


def snapshot(session: Session, owner_id: str, profile: Optional[PetProfile] = None, today: Optional[date] = None) -> Dict[str, object]:
    day = today or beijing_today()
    profile = profile or (
        session.query(PetProfile).filter(PetProfile.owner_id == owner_id).one_or_none()
    )
    affinity = _affinity_value(session, owner_id, day)
    level, next_threshold = _level_for(affinity)
    equipment = _sanitize_equipment(profile.equipment if profile is not None else None)
    return {
        "nickname": (profile.nickname if profile is not None and profile.nickname else DEFAULT_NICKNAME),
        "revision": int(profile.revision if profile is not None else 1),
        "affinity": affinity,
        "level": level,
        "next_threshold": next_threshold,
        "today": _today_stats(session, owner_id, day),
        "preferences": _preferences_out(profile),
        "equipment": equipment,
        "unlocked": _unlocked_for(level),
    }


def _ensure_profile(session: Session, owner_id: str) -> PetProfile:
    profile = session.query(PetProfile).filter(PetProfile.owner_id == owner_id).one_or_none()
    if profile is not None:
        return profile
    profile = PetProfile(
        id=new_id(),
        owner_id=owner_id,
        nickname=DEFAULT_NICKNAME,
        speech_enabled=True,
        message_enabled=True,
        rest_enabled=True,
        roam_enabled=True,
        equipment=dict(DEFAULT_EQUIPMENT),
        revision=1,
    )
    session.add(profile)
    try:
        session.flush()
    except IntegrityError:
        session.rollback()
        profile = session.query(PetProfile).filter(PetProfile.owner_id == owner_id).one()
    return profile


def _lock_profile(session: Session, owner_id: str) -> PetProfile:
    profile = _ensure_profile(session, owner_id)
    dialect = session.get_bind().dialect.name
    if dialect == "postgresql":
        return (
            session.query(PetProfile)
            .filter(PetProfile.owner_id == owner_id)
            .with_for_update()
            .one()
        )
    # SQLite 没有行锁：先执行一次空写拿到库级写锁，再读取奖励记录。
    session.execute(
        text("UPDATE pet_profiles SET updated_at = updated_at WHERE owner_id = :owner_id"),
        {"owner_id": owner_id},
    )
    return profile


def patch_profile(
    session: Session,
    owner_id: str,
    revision: int,
    nickname: Optional[str],
    preferences: Optional[dict],
) -> Dict[str, object]:
    profile = _ensure_profile(session, owner_id)
    _lock_profile(session, owner_id)
    if int(revision) != int(profile.revision):
        raise PetError(409, "REVISION_CONFLICT", "宠物档案已在其他设备更新，请刷新后重试")
    changed = False
    if nickname is not None:
        profile.nickname = _valid_name(nickname)
        changed = True
    if preferences is not None:
        for key in ("speech_enabled", "message_enabled", "rest_enabled", "roam_enabled"):
            value = preferences.get(key)
            if value is None:
                continue
            setattr(profile, key, bool(value))
            changed = True
    if changed:
        profile.revision = int(profile.revision) + 1
    profile.updated_at = utcnow()
    session.add(profile)
    session.commit()
    session.refresh(profile)
    return snapshot(session, owner_id, profile=profile)


def save_equipment(
    session: Session,
    owner_id: str,
    revision: int,
    equipment: dict,
) -> Dict[str, object]:
    if not isinstance(equipment, dict):
        raise PetError(422, "INVALID_INPUT", "装扮数据格式无效")
    missing = [slot for slot in EQUIPMENT_SLOTS if slot not in equipment]
    if missing:
        raise PetError(422, "INVALID_INPUT", "请提交完整的四槽装扮组合")
    cleaned: Dict[str, str] = {}
    for slot in EQUIPMENT_SLOTS:
        value = equipment.get(slot)
        if not isinstance(value, str) or value not in SLOT_OPTIONS[slot]:
            raise PetError(422, "INVALID_INPUT", "装扮槽位或标识无效")
        cleaned[slot] = value
    profile = _ensure_profile(session, owner_id)
    _lock_profile(session, owner_id)
    if int(revision) != int(profile.revision):
        raise PetError(409, "REVISION_CONFLICT", "宠物档案已在其他设备更新，请刷新后重试")
    today = beijing_today()
    affinity = _affinity_value(session, owner_id, today)
    level, _ = _level_for(affinity)
    for slot in EQUIPMENT_SLOTS:
        min_level = SLOT_OPTIONS[slot][cleaned[slot]]
        if min_level > level:
            raise PetError(
                403,
                "EQUIPMENT_LOCKED",
                "该装扮需要 Lv.{}，当前等级为 Lv.{}".format(min_level, level),
            )
    profile.equipment = cleaned
    profile.revision = int(profile.revision) + 1
    profile.updated_at = utcnow()
    session.add(profile)
    session.commit()
    session.refresh(profile)
    return snapshot(session, owner_id, profile=profile, today=today)


def _event_payload(
    session: Session,
    owner_id: str,
    event_id: str,
    action: str,
    replayed: bool,
    capped: bool,
    delta: int,
    first_delta: int,
    newly_unlocked: Iterable[str],
    today: date,
) -> Dict[str, object]:
    return {
        "event_id": event_id,
        "action": action,
        "replayed": replayed,
        "capped": capped,
        "delta": delta,
        "first_delta": first_delta,
        "newly_unlocked": list(newly_unlocked),
        "snapshot": snapshot(session, owner_id, today=today),
    }


def interact(
    session: Session,
    owner_id: str,
    event_id: str,
    action: str,
    expected_day: str,
) -> Dict[str, object]:
    if action not in ACTION_REWARDS:
        raise PetError(422, "INVALID_INPUT", "互动动作无效")
    try:
        uuid.UUID(str(event_id))
    except (ValueError, AttributeError, TypeError):
        raise PetError(422, "INVALID_INPUT", "事件标识格式无效")
    try:
        expected = date.fromisoformat(str(expected_day))
    except ValueError:
        raise PetError(422, "INVALID_INPUT", "奖励日期格式无效")

    profile = _ensure_profile(session, owner_id)
    _lock_profile(session, owner_id)
    existing = (
        session.query(PetInteraction)
        .filter(PetInteraction.owner_id == owner_id, PetInteraction.event_id == event_id)
        .one_or_none()
    )
    if existing is not None:
        if existing.action != action or existing.reward_day != expected.isoformat():
            session.rollback()
            raise PetError(409, "EVENT_CONFLICT", "该事件标识已用于其他互动")
        session.commit()
        return _event_payload(
            session,
            owner_id,
            event_id,
            action,
            replayed=True,
            capped=False,
            delta=0,
            first_delta=0,
            newly_unlocked=[],
            today=beijing_today(),
        )

    today = beijing_today()
    if expected != today:
        session.rollback()
        raise PetError(409, "DAY_CHANGED", "日期已变化，请重新发起本次互动")

    before = snapshot(session, owner_id, profile=profile, today=today)
    level_before = int(before["level"])
    used = _today_stats(session, owner_id, today)["used"]
    first_used = bool(_today_stats(session, owner_id, today)["first_interaction"])
    per_action, daily_limit = ACTION_REWARDS[action]
    used_count = int(used.get(action, 0))
    base_delta = per_action if used_count < daily_limit else 0
    first_delta = 1 if base_delta > 0 and not first_used else 0
    delta = base_delta + first_delta

    row = PetInteraction(
        id=new_id(),
        owner_id=owner_id,
        event_id=event_id,
        action=action,
        reward_day=today.isoformat(),
        base_delta=base_delta,
        first_delta=first_delta,
        created_at=utcnow(),
    )
    session.add(row)
    try:
        session.flush()
    except IntegrityError:
        session.rollback()
        replay = (
            session.query(PetInteraction)
            .filter(PetInteraction.owner_id == owner_id, PetInteraction.event_id == event_id)
            .one_or_none()
        )
        if replay is not None:
            if replay.action != action or replay.reward_day != expected.isoformat():
                raise PetError(409, "EVENT_CONFLICT", "该事件标识已用于其他互动")
            return _event_payload(
                session,
                owner_id,
                event_id,
                action,
                replayed=True,
                capped=False,
                delta=0,
                first_delta=0,
                newly_unlocked=[],
                today=beijing_today(),
            )
        raise

    after = snapshot(session, owner_id, profile=profile, today=today)
    level_after = int(after["level"])
    newly: List[str] = []
    if level_after > level_before:
        before_unlocked = set(_unlocked_for(level_before))
        newly = [item for item in after["unlocked"] if item not in before_unlocked]
    session.commit()
    return {
        "event_id": event_id,
        "action": action,
        "replayed": False,
        "capped": delta == 0,
        "delta": delta,
        "first_delta": first_delta,
        "newly_unlocked": newly,
        "snapshot": after,
    }
