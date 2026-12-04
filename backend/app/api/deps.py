from __future__ import annotations

from typing import Optional

from fastapi import Depends, Header, HTTPException, status
from sqlalchemy.orm import Session

from app.core.db import session_dependency
from app.core.security import decode_access_token
from app.models import AuditLog, Finding, Patch, Project, Scan, SourceVersion, User


def get_db() -> Session:  # pragma: no cover - FastAPI dependency
    yield from session_dependency()


def current_user(
    authorization: Optional[str] = Header(default=None),
    session: Session = Depends(get_db),
) -> User:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="请先登录")
    token = authorization.split(" ", 1)[1].strip()
    payload = decode_access_token(token)
    if not payload:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="登录状态已失效")
    user = session.get(User, payload.get("sub"))
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="账号不存在")
    return user


def get_project(session: Session, user: User, project_id: str) -> Project:
    project = session.get(Project, project_id)
    if project is None or project.owner_id != user.id:
        raise HTTPException(status_code=404, detail="项目不存在")
    return project


def get_scan(session: Session, user: User, scan_id: str) -> Scan:
    scan = session.get(Scan, scan_id)
    if scan is None:
        raise HTTPException(status_code=404, detail="审查任务不存在")
    project = session.get(Project, scan.project_id)
    if project is None or project.owner_id != user.id:
        raise HTTPException(status_code=404, detail="审查任务不存在")
    return scan


def get_finding(session: Session, user: User, finding_id: str) -> Finding:
    finding = session.get(Finding, finding_id)
    if finding is None:
        raise HTTPException(status_code=404, detail="问题不存在")
    project = session.get(Project, finding.project_id)
    if project is None or project.owner_id != user.id:
        raise HTTPException(status_code=404, detail="问题不存在")
    return finding


def get_patch(session: Session, user: User, patch_id: str) -> Patch:
    patch = session.get(Patch, patch_id)
    if patch is None:
        raise HTTPException(status_code=404, detail="补丁不存在")
    finding = session.get(Finding, patch.finding_id)
    if finding is None:
        raise HTTPException(status_code=404, detail="补丁不存在")
    project = session.get(Project, finding.project_id)
    if project is None or project.owner_id != user.id:
        raise HTTPException(status_code=404, detail="补丁不存在")
    return patch


def get_source(session: Session, user: User, source_id: str) -> SourceVersion:
    version = session.get(SourceVersion, source_id)
    if version is None:
        raise HTTPException(status_code=404, detail="源码版本不存在")
    project = session.get(Project, version.project_id)
    if project is None or project.owner_id != user.id:
        raise HTTPException(status_code=404, detail="源码版本不存在")
    return version


def audit(session: Session, user: Optional[User], action: str, target: str, detail: Optional[dict] = None) -> None:
    session.add(
        AuditLog(
            actor_id=user.id if user else "",
            action=action,
            target=target,
            detail=detail or {},
        )
    )
