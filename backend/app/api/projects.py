from __future__ import annotations

import hashlib
import re
import shutil
import threading
from pathlib import Path
from typing import List, Optional

from datetime import datetime
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.api.deps import audit, current_user, get_db, get_source
from app.core.config import settings
from app.models import Finding, Patch, Project, Scan, SourceMatch, SourceVersion, User, Verification, new_id
from app.schemas import (
    ProjectIn,
    ProjectOut,
    SourceDetailOut,
    SourceFileEntry,
    SourceFileOut,
    SourceVersionOut,
)
from app.services import source_index

router = APIRouter(prefix="/api", tags=["projects"])


def _counts(session: Session, project_ids: List[str]) -> dict:
    if not project_ids:
        return {}
    scans = dict(
        session.query(Scan.project_id, func.count(Scan.id))
        .filter(Scan.project_id.in_(project_ids))
        .group_by(Scan.project_id)
        .all()
    )
    findings = dict(
        session.query(Finding.project_id, func.count(Finding.id))
        .filter(Finding.project_id.in_(project_ids))
        .group_by(Finding.project_id)
        .all()
    )
    return {
        pid: {"scans": int(scans.get(pid, 0)), "findings": int(findings.get(pid, 0))}
        for pid in project_ids
    }


@router.get("/projects", response_model=List[ProjectOut])
def list_projects(
    response: Response,
    limit: Optional[int] = Query(default=None, ge=1, le=200),
    cursor: Optional[str] = Query(default=None),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> List[ProjectOut]:
    query = session.query(Project).filter(Project.owner_id == user.id)
    if cursor:
        try:
            raw_time, cursor_id = cursor.split("|", 1)
            cursor_time = datetime.fromisoformat(raw_time)
        except ValueError:
            raise HTTPException(status_code=400, detail="无效的分页游标") from None
        query = query.filter(
            or_(
                Project.created_at < cursor_time,
                and_(Project.created_at == cursor_time, Project.id < cursor_id),
            )
        )
    query = query.order_by(Project.created_at.desc(), Project.id.desc())
    if limit is not None:
        rows = query.limit(limit + 1).all()
        has_more = len(rows) > limit
        rows = rows[:limit]
        if has_more and rows and response is not None:
            last = rows[-1]
            response.headers["X-Next-Cursor"] = "{}|{}".format(
                last.created_at.isoformat(), last.id
            )
    else:
        rows = query.all()
    counts = _counts(session, [row.id for row in rows])
    result = []
    for row in rows:
        item = ProjectOut.model_validate(row)
        item.scan_count = counts.get(row.id, {}).get("scans", 0)
        item.finding_count = counts.get(row.id, {}).get("findings", 0)
        result.append(item)
    return result


@router.post("/projects", response_model=ProjectOut)
def create_project(
    payload: ProjectIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> ProjectOut:
    project = Project(owner_id=user.id, name=payload.name.strip(), description=payload.description)
    session.add(project)
    session.commit()
    return ProjectOut.model_validate(project)


@router.get("/projects/{project_id}", response_model=ProjectOut)
def get_project_detail(
    project_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> ProjectOut:
    project = session.get(Project, project_id)
    if project is None or project.owner_id != user.id:
        raise HTTPException(status_code=404, detail="项目不存在")
    item = ProjectOut.model_validate(project)
    counts = _counts(session, [project.id])
    item.scan_count = counts.get(project.id, {}).get("scans", 0)
    item.finding_count = counts.get(project.id, {}).get("findings", 0)
    return item


def _ensure_project(session: Session, user: User, project_id: Optional[str], name: str) -> Project:
    if project_id:
        project = session.get(Project, project_id)
        if project is None or project.owner_id != user.id:
            raise HTTPException(status_code=404, detail="项目不存在")
        return project
    project = Project(owner_id=user.id, name=name or "默认项目")
    session.add(project)
    session.commit()
    return project


def _fix_upload_filename(name: str) -> str:
    """部分客户端的中文文件名会以 latin-1 解码，尝试按 UTF-8 还原。"""
    if not any(0x80 <= ord(ch) <= 0xFF for ch in name):
        return name
    try:
        return name.encode("latin-1").decode("utf-8")
    except (UnicodeEncodeError, UnicodeDecodeError):
        return name


@router.get("/sources", response_model=List[SourceVersionOut])
def list_sources(
    project_id: Optional[str] = Query(default=None),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> List[SourceVersionOut]:
    query = session.query(SourceVersion).join(Project, Project.id == SourceVersion.project_id).filter(
        Project.owner_id == user.id
    )
    if project_id:
        query = query.filter(SourceVersion.project_id == project_id)
    return [SourceVersionOut.model_validate(row) for row in query.order_by(SourceVersion.created_at.desc()).all()]


def _extract_and_index(upload_path: Path, extract_root: Path):
    """解压与建索引是重 CPU/磁盘操作，必须放在工作线程里执行。"""
    extracted = source_index.extract_zip(upload_path, extract_root)
    index = extracted.get("index") or source_index.build_index(extract_root)
    source_index.save_index(extract_root, index)
    return extracted, index


class _UploadTooLarge(Exception):
    pass


class _UploadEmpty(Exception):
    pass


# 单容器下同时进行的上传/解压数量要有上限，否则并发大包会挤占 CPU、磁盘和请求线程。
_upload_slots = threading.BoundedSemaphore(max(1, settings.max_concurrent_uploads))


def _save_upload(source, dest: Path, max_bytes: int):
    """在调用方的工作线程内同步写盘，避免逐块 I/O 占用事件循环。"""
    digest = hashlib.sha256()
    size = 0
    with open(str(dest), "wb") as handle:
        while True:
            chunk = source.read(1024 * 1024)
            if not chunk:
                break
            size += len(chunk)
            if size > max_bytes:
                raise _UploadTooLarge()
            digest.update(chunk)
            handle.write(chunk)
    if size == 0:
        raise _UploadEmpty()
    return size, digest.hexdigest()


def _free_disk_mb(path: Path) -> float:
    return shutil.disk_usage(str(path)).free / (1024 * 1024)


@router.post("/sources", response_model=SourceDetailOut)
async def upload_source(
    file: UploadFile = File(...),
    project_id: Optional[str] = Form(default=None),
    name: Optional[str] = Form(default=None),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> SourceDetailOut:
    filename = Path(_fix_upload_filename(file.filename or "source.zip")).name
    safe_name = re.sub(r"[^A-Za-z0-9._\-\u4e00-\u9fa5]", "_", filename)[:180] or "source.zip"
    if not safe_name.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="只支持 ZIP 压缩包")

    version_id = new_id()
    upload_path = settings.upload_dir / "{}.zip".format(version_id)
    extract_root = settings.workspace_dir / version_id / "src"
    max_bytes = settings.max_upload_mb * 1024 * 1024

    if not _upload_slots.acquire(blocking=False):
        raise HTTPException(
            status_code=429,
            detail="当前上传任务较多，请稍后重试",
            headers={"Retry-After": "10"},
        )
    try:
        if _free_disk_mb(settings.data_dir) < settings.min_free_disk_mb:
            raise HTTPException(status_code=503, detail="服务器磁盘空间不足，暂时无法接收上传")

        try:
            file.file.seek(0)
            size, sha256 = await run_in_threadpool(_save_upload, file.file, upload_path, max_bytes)
        except _UploadTooLarge:
            raise HTTPException(status_code=413, detail="压缩包超过 {} MB 上限".format(settings.max_upload_mb))
        except _UploadEmpty:
            raise HTTPException(status_code=400, detail="上传内容为空")

        project = _ensure_project(
            session,
            user,
            project_id,
            (name or safe_name.rsplit(".zip", 1)[0] or "源码项目"),
        )
        project_id_value = project.id
        user_id = user.id
        # 解压可能持续数十秒，先归还鉴权/项目查询占用的数据库连接。
        session.close()
        try:
            extracted, index = await run_in_threadpool(_extract_and_index, upload_path, extract_root)
        except source_index.SourceError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        version = SourceVersion(
            id=version_id,
            project_id=project_id_value,
            filename=safe_name,
            sha256=sha256,
            size_bytes=size,
            storage_path=str(upload_path),
            extracted_path=str(extract_root),
            file_count=index["file_count"],
            total_bytes=index["total_bytes"],
            skipped=(index.get("skipped") or []) + (extracted.get("skipped") or []),
            languages=index.get("languages") or {},
            created_by=user_id,
        )
        session.add(version)
        audit(session, user, "source.upload", version_id, {"filename": safe_name, "sha256": sha256})
        session.commit()

        detail = SourceDetailOut.model_validate(version)
        detail.files = [
            SourceFileEntry(path=item["path"], size=item["size"], language=item["language"])
            for item in (index.get("files") or [])[:500]
        ]
        return detail
    except Exception:
        upload_path.unlink(missing_ok=True)
        shutil.rmtree(settings.workspace_dir / version_id, ignore_errors=True)
        raise
    finally:
        _upload_slots.release()


@router.get("/sources/{source_id}", response_model=SourceDetailOut)
def source_detail(
    source_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> SourceDetailOut:
    version = get_source(session, user, source_id)
    detail = SourceDetailOut.model_validate(version)
    index = source_index.load_index(Path(version.extracted_path))
    detail.files = [
        SourceFileEntry(path=item["path"], size=item["size"], language=item["language"])
        for item in (index.get("files") or [])[:500]
    ]
    return detail


@router.delete("/sources/{source_id}", status_code=204)
def delete_source(
    source_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> Response:
    version = get_source(session, user, source_id)
    storage_path = Path(version.storage_path)
    workspace_path = Path(version.extracted_path).parent

    patches = session.query(Patch).filter(Patch.source_version_id == version.id).all()
    patch_ids = [row.id for row in patches]
    if patch_ids:
        session.query(Verification).filter(Verification.patch_id.in_(patch_ids)).delete(
            synchronize_session=False
        )
    for patch in patches:
        for path in {patch.patch_path, patch.package_path}:
            if path:
                Path(path).unlink(missing_ok=True)
    session.query(Patch).filter(Patch.source_version_id == version.id).delete(
        synchronize_session=False
    )
    session.query(SourceMatch).filter(SourceMatch.source_version_id == version.id).delete(
        synchronize_session=False
    )

    audit(session, user, "source.delete", version.id, {"filename": version.filename})
    session.delete(version)
    session.commit()

    storage_path.unlink(missing_ok=True)
    shutil.rmtree(workspace_path, ignore_errors=True)
    return Response(status_code=204)


@router.get("/sources/{source_id}/download")
def download_source(
    source_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FileResponse:
    version = get_source(session, user, source_id)
    if not Path(version.storage_path).exists():
        raise HTTPException(status_code=404, detail="原始压缩包不存在")
    return FileResponse(
        version.storage_path,
        media_type="application/zip",
        filename=version.filename,
        headers={"X-Checksum-Sha256": version.sha256},
    )


@router.get("/sources/{source_id}/file", response_model=SourceFileOut)
def source_file(
    source_id: str,
    path: str = Query(...),
    start: int = Query(default=1, ge=1),
    end: int = Query(default=400, ge=1),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> SourceFileOut:
    version = get_source(session, user, source_id)
    try:
        data = source_index.read_file_slice(Path(version.extracted_path), path, start, end)
    except source_index.SourceError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return SourceFileOut(
        path=data["path"],
        language=data["language"],
        content=data["content"],
        line_start=data["line_start"],
        line_end=data["line_end"],
        line_count=data["line_count"],
        truncated=data["truncated"],
    )
