from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.api.deps import current_user, get_db
from app.models import User
from app.schemas import (
    InteractionResultOut,
    PetEquipmentIn,
    PetInteractIn,
    PetPatchIn,
    PetSnapshotOut,
)
from app.services.pet import (
    PetError,
    interact as interact_pet,
    patch_profile,
    save_equipment,
    snapshot,
)

router = APIRouter(prefix="/api/pet", tags=["pet"])


def _raise(exc: PetError) -> None:
    raise HTTPException(
        status_code=exc.status_code,
        detail={"code": exc.code, "message": exc.message},
    )


@router.get("", response_model=PetSnapshotOut)
def pet_snapshot(
    session: Session = Depends(get_db), user: User = Depends(current_user)
) -> PetSnapshotOut:
    try:
        return PetSnapshotOut(**snapshot(session, user.id))
    except PetError as exc:
        _raise(exc)


@router.patch("", response_model=PetSnapshotOut)
def pet_patch(
    payload: PetPatchIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PetSnapshotOut:
    try:
        prefs = payload.preferences.model_dump(exclude_unset=True) if payload.preferences else None
        return PetSnapshotOut(
            **patch_profile(
                session,
                user.id,
                revision=payload.revision,
                nickname=payload.nickname,
                preferences=prefs,
            )
        )
    except PetError as exc:
        _raise(exc)


@router.put("/equipment", response_model=PetSnapshotOut)
def pet_equipment(
    payload: PetEquipmentIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PetSnapshotOut:
    try:
        return PetSnapshotOut(
            **save_equipment(
                session,
                user.id,
                revision=payload.revision,
                equipment=payload.equipment,
            )
        )
    except PetError as exc:
        _raise(exc)


@router.post("/interact", response_model=InteractionResultOut)
def pet_interact(
    payload: PetInteractIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> InteractionResultOut:
    try:
        return InteractionResultOut(
            **interact_pet(
                session,
                user.id,
                event_id=payload.event_id,
                action=payload.action,
                expected_day=payload.expected_day,
            )
        )
    except PetError as exc:
        _raise(exc)
