from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.api.deps import current_user, get_db
from app.core.security import create_access_token, hash_password, verify_password
from app.models import User
from app.schemas import AuthOut, LoginIn, RegisterIn, UserOut

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.post("/register", response_model=AuthOut)
def register(payload: RegisterIn, session: Session = Depends(get_db)) -> AuthOut:
    email = payload.email.strip().lower()
    if session.query(User).filter(User.email == email).first():
        raise HTTPException(status_code=409, detail="该邮箱已注册")
    user = User(email=email, name=payload.name.strip(), password_hash=hash_password(payload.password))
    session.add(user)
    session.commit()
    return AuthOut(token=create_access_token(user.id), user=UserOut.model_validate(user))


@router.post("/login", response_model=AuthOut)
def login(payload: LoginIn, session: Session = Depends(get_db)) -> AuthOut:
    email = payload.email.strip().lower()
    user = session.query(User).filter(User.email == email).one_or_none()
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="邮箱或密码不正确")
    return AuthOut(token=create_access_token(user.id), user=UserOut.model_validate(user))


@router.get("/me", response_model=UserOut)
def me(user: User = Depends(current_user)) -> UserOut:
    return UserOut.model_validate(user)
