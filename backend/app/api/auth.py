from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.api.deps import current_user, get_db
from app.core.security import create_access_token, hash_password, verify_password
from app.models import User
from app.schemas import AuthOut, LoginIn, ProfileUpdateIn, RegisterIn, UserOut
from app.services.account_center import user_out
from app.services.model_access import ensure_preference
from app.services.points import award_login_bonus, award_signup_bonus, ensure_account

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.post("/register", response_model=AuthOut)
def register(payload: RegisterIn, session: Session = Depends(get_db)) -> AuthOut:
    email = payload.email.strip().lower()
    if session.query(User).filter(User.email == email).first():
        raise HTTPException(status_code=409, detail="该邮箱已注册")
    user = User(email=email, name=payload.name.strip(), password_hash=hash_password(payload.password))
    session.add(user)
    session.flush()
    ensure_preference(session, user.id)
    ensure_account(session, user.id)
    award_signup_bonus(session, user.id, commit=False)
    session.commit()
    session.refresh(user)
    return AuthOut(token=create_access_token(user.id), user=user_out(session, user))


@router.post("/login", response_model=AuthOut)
def login(payload: LoginIn, session: Session = Depends(get_db)) -> AuthOut:
    email = payload.email.strip().lower()
    user = session.query(User).filter(User.email == email).one_or_none()
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="邮箱或密码不正确")
    award_login_bonus(session, user.id)
    return AuthOut(token=create_access_token(user.id), user=user_out(session, user))


@router.get("/me", response_model=UserOut)
def me(user: User = Depends(current_user), session: Session = Depends(get_db)) -> UserOut:
    return user_out(session, user)


@router.patch("/me", response_model=UserOut)
def update_me(
    payload: ProfileUpdateIn,
    user: User = Depends(current_user),
    session: Session = Depends(get_db),
) -> UserOut:
    if payload.name is not None:
        name = payload.name.strip()
        if not name:
            raise HTTPException(status_code=400, detail="用户名不能为空")
        if len(name) > 60:
            raise HTTPException(status_code=400, detail="用户名不能超过 60 个字符")
        user.name = name
    if payload.avatar is not None:
        user.avatar = payload.avatar
    session.add(user)
    session.commit()
    session.refresh(user)
    return user_out(session, user)
