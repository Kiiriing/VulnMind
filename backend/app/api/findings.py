from __future__ import annotations

import re
import shutil
import traceback
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi.responses import FileResponse
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.api.deps import (
    audit,
    current_user,
    get_db,
    get_finding,
    get_patch,
    get_source,
)
from app.models import (
    FINDING_DEFERRED,
    FINDING_OPEN,
    Finding,
    Patch,
    Project,
    SourceMatch,
    SourceVersion,
    User,
    Verification,
)
from app.schemas import (
    AssociateSourceIn,
    DecisionIn,
    FindingDetailOut,
    FindingOut,
    PatchBrief,
    PatchDetailOut,
    PatchGenerateIn,
    SourceMatchOut,
    VerificationIn,
    VerificationOut,
)
from app.services import patch_service

router = APIRouter(prefix="/api", tags=["findings"])


def _finding_out(session: Session, finding: Finding) -> FindingOut:
    item = FindingOut.model_validate(finding)
    item.evidence_count = len(finding.evidence or [])
    item.patch_count = int(
        session.query(func.count(Patch.id)).filter(Patch.finding_id == finding.id).scalar() or 0
    )
    item.source_matched = bool(finding.source_version_id) or (
        session.query(SourceMatch).filter(SourceMatch.finding_id == finding.id).count() > 0
    )
    return item


def _finding_outs(session: Session, findings: List[Finding]) -> List[FindingOut]:
    """批量计算补丁数与源码匹配，避免列表接口逐条查询。"""
    if not findings:
        return []
    finding_ids = [finding.id for finding in findings]
    patch_counts = dict(
        session.query(Patch.finding_id, func.count(Patch.id))
        .filter(Patch.finding_id.in_(finding_ids))
        .group_by(Patch.finding_id)
        .all()
    )
    matched_ids = {
        row[0]
        for row in session.query(SourceMatch.finding_id)
        .filter(SourceMatch.finding_id.in_(finding_ids))
        .distinct()
        .all()
    }
    items: List[FindingOut] = []
    for finding in findings:
        item = FindingOut.model_validate(finding)
        item.evidence_count = len(finding.evidence or [])
        item.patch_count = int(patch_counts.get(finding.id, 0))
        item.source_matched = bool(finding.source_version_id) or finding.id in matched_ids
        items.append(item)
    return items


def _patch_brief(session: Session, patch: Patch) -> PatchBrief:
    item = PatchBrief.model_validate(patch)
    finding = session.get(Finding, patch.finding_id)
    item.finding_title = finding.title if finding is not None else ""
    item.verification_count = int(
        session.query(func.count(Verification.id)).filter(Verification.patch_id == patch.id).scalar() or 0
    )
    return item


def _patch_detail(session: Session, patch: Patch) -> PatchDetailOut:
    detail = PatchDetailOut.model_validate(patch)
    finding = session.get(Finding, patch.finding_id)
    detail.finding_title = finding.title if finding is not None else ""
    detail.verification_count = int(
        session.query(func.count(Verification.id)).filter(Verification.patch_id == patch.id).scalar() or 0
    )
    detail.verifications = [
        VerificationOut.model_validate(row)
        for row in session.query(Verification)
        .filter(Verification.patch_id == patch.id)
        .order_by(Verification.created_at.desc())
        .all()
    ]
    return detail


@router.get("/findings", response_model=List[FindingOut])
def list_findings(
    scan_id: Optional[str] = Query(default=None),
    project_id: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    severity: Optional[str] = Query(default=None),
    q: Optional[str] = Query(default=None),
    limit: int = Query(default=80, ge=1, le=300),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> List[FindingOut]:
    query = (
        session.query(Finding)
        .join(Project, Project.id == Finding.project_id)
        .filter(Project.owner_id == user.id)
    )
    if scan_id:
        query = query.filter(Finding.scan_id == scan_id)
    if project_id:
        query = query.filter(Finding.project_id == project_id)
    if status:
        query = query.filter(Finding.status == status)
    if severity:
        query = query.filter(Finding.severity == severity)
    if q:
        like = "%{}%".format(q.strip())
        query = query.filter(or_(Finding.title.ilike(like), Finding.location.ilike(like)))
    rows = query.order_by(Finding.created_at.desc()).limit(limit).all()
    return _finding_outs(session, rows)


@router.get("/findings/{finding_id}", response_model=FindingDetailOut)
def finding_detail(
    finding_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FindingDetailOut:
    finding = get_finding(session, user, finding_id)
    detail = FindingDetailOut.model_validate(finding)
    detail.evidence_count = len(finding.evidence or [])
    patches = (
        session.query(Patch)
        .filter(Patch.finding_id == finding.id)
        .order_by(Patch.version_no.desc())
        .all()
    )
    detail.patch_count = len(patches)
    detail.source_matches = [
        SourceMatchOut.model_validate(row)
        for row in session.query(SourceMatch)
        .filter(SourceMatch.finding_id == finding.id)
        .order_by(SourceMatch.created_at.desc())
        .all()
    ]
    detail.source_matched = bool(finding.source_version_id) or bool(detail.source_matches)
    detail.patches = [_patch_brief(session, row) for row in patches]
    detail.evidence = finding.evidence or []
    return detail


@router.post("/findings/{finding_id}/defer", response_model=FindingOut)
def defer_finding(
    finding_id: str,
    payload: DecisionIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FindingOut:
    finding = get_finding(session, user, finding_id)
    finding.status = FINDING_DEFERRED
    finding.decision_note = payload.note
    audit(session, user, "finding.defer", finding.id, {"note": payload.note})
    session.commit()
    return _finding_out(session, finding)


@router.post("/findings/{finding_id}/reopen", response_model=FindingOut)
def reopen_finding(
    finding_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FindingOut:
    finding = get_finding(session, user, finding_id)
    finding.status = FINDING_OPEN
    finding.decision_note = ""
    audit(session, user, "finding.reopen", finding.id, {})
    session.commit()
    return _finding_out(session, finding)


@router.delete("/findings/{finding_id}", status_code=204)
def delete_finding(
    finding_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> Response:
    finding = get_finding(session, user, finding_id)
    patches = session.query(Patch).filter(Patch.finding_id == finding.id).all()
    patch_ids = [row.id for row in patches]
    if patch_ids:
        session.query(Verification).filter(Verification.patch_id.in_(patch_ids)).delete(
            synchronize_session=False
        )
    session.query(Verification).filter(Verification.finding_id == finding.id).delete(
        synchronize_session=False
    )
    for patch in patches:
        for path in {patch.patch_path, patch.package_path}:
            if path:
                Path(path).unlink(missing_ok=True)
    session.query(Patch).filter(Patch.finding_id == finding.id).delete(synchronize_session=False)
    session.query(SourceMatch).filter(SourceMatch.finding_id == finding.id).delete(
        synchronize_session=False
    )
    audit(session, user, "finding.delete", finding.id, {"title": finding.title})
    session.delete(finding)
    session.commit()
    return Response(status_code=204)


@router.post("/findings/{finding_id}/associate", response_model=List[SourceMatchOut])
def associate_finding(
    finding_id: str,
    payload: AssociateSourceIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> List[SourceMatchOut]:
    finding = get_finding(session, user, finding_id)
    version: Optional[SourceVersion] = None
    if payload.source_version_id:
        version = get_source(session, user, payload.source_version_id)
    else:
        version = (
            session.query(SourceVersion)
            .filter(SourceVersion.project_id == finding.project_id)
            .order_by(SourceVersion.created_at.desc())
            .first()
        )
        if version is None:
            # 网页审查的项目里没有源码时，回退到当前用户名下最新的源码版本，
            # 避免「已上传源码却提示请先上传」。
            version = (
                session.query(SourceVersion)
                .join(Project, Project.id == SourceVersion.project_id)
                .filter(Project.owner_id == user.id)
                .order_by(SourceVersion.created_at.desc())
                .first()
            )
    if version is None:
        raise HTTPException(status_code=400, detail="请先上传源码 ZIP，再关联源码")

    try:
        match = patch_service.associate_source(
            session,
            finding,
            version,
            payload.path,
            payload.line_start,
            payload.line_end,
        )
    except patch_service.PatchError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    finding.source_version_id = version.id
    session.commit()
    if match is None:
        # 网页证据通常无法直接匹配到源码片段，先记住源码版本，
        # 生成补丁时再由模型在源码中定位文件。
        audit(session, user, "finding.associate", finding.id, {"source_version_id": version.id})
        return []
    audit(session, user, "finding.associate", finding.id, {"path": match.path, "line": match.line_start})
    return [SourceMatchOut.model_validate(match)]


@router.get("/findings/{finding_id}/patches", response_model=List[PatchBrief])
def list_patches(
    finding_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> List[PatchBrief]:
    finding = get_finding(session, user, finding_id)
    rows = (
        session.query(Patch)
        .filter(Patch.finding_id == finding.id)
        .order_by(Patch.version_no.desc())
        .all()
    )
    return [_patch_brief(session, row) for row in rows]


@router.post("/findings/{finding_id}/patches", response_model=PatchDetailOut)
def generate_patch(
    finding_id: str,
    payload: PatchGenerateIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PatchDetailOut:
    finding = get_finding(session, user, finding_id)
    try:
        patch = patch_service.generate_patch(
            session,
            finding,
            user.id,
            payload.source_version_id,
            payload.instructions,
        )
    except patch_service.PatchBusy as exc:
        raise HTTPException(status_code=429, detail=str(exc), headers={"Retry-After": "10"})
    except patch_service.PatchError as exc:
        if "积分不足" in str(exc):
            raise HTTPException(status_code=402, detail=str(exc))
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception as exc:  # pragma: no cover - model/network failures
        traceback.print_exc()
        raise HTTPException(status_code=502, detail="生成补丁失败：{}".format(exc))
    return _patch_detail(session, patch)


@router.get("/patches", response_model=List[PatchBrief])
def all_patches(
    status: Optional[str] = Query(default=None),
    limit: int = Query(default=60, ge=1, le=200),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> List[PatchBrief]:
    query = (
        session.query(Patch)
        .join(Finding, Finding.id == Patch.finding_id)
        .join(Project, Project.id == Finding.project_id)
        .filter(Project.owner_id == user.id)
    )
    if status:
        query = query.filter(Patch.status == status)
    rows = query.order_by(Patch.created_at.desc()).limit(limit).all()
    return [_patch_brief(session, row) for row in rows]


@router.get("/patches/{patch_id}", response_model=PatchDetailOut)
def patch_detail(
    patch_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PatchDetailOut:
    patch = get_patch(session, user, patch_id)
    return _patch_detail(session, patch)


@router.post("/patches/{patch_id}/accept", response_model=PatchDetailOut)
def accept(
    patch_id: str,
    payload: DecisionIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PatchDetailOut:
    patch = get_patch(session, user, patch_id)
    try:
        patch_service.accept_patch(session, patch, user.id, payload.note)
    except patch_service.PatchError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return _patch_detail(session, patch)


@router.post("/patches/{patch_id}/discard", response_model=PatchDetailOut)
def discard(
    patch_id: str,
    payload: DecisionIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> PatchDetailOut:
    patch = get_patch(session, user, patch_id)
    patch_service.discard_patch(session, patch, user.id, payload.note)
    return _patch_detail(session, patch)


@router.delete("/patches/{patch_id}", status_code=204)
def delete_patch(
    patch_id: str,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> Response:
    patch = get_patch(session, user, patch_id)
    finding = session.get(Finding, patch.finding_id)
    was_accepted = patch.status == "accepted"
    artifact_dir = Path(patch.patch_path).parent if patch.patch_path else None
    audit(session, user, "patch.delete", patch.id, {
        "finding_id": patch.finding_id,
        "version_no": patch.version_no,
    })
    session.query(Verification).filter(Verification.patch_id == patch.id).delete()
    session.delete(patch)
    if was_accepted and finding is not None:
        has_other = (
            session.query(Patch)
            .filter(
                Patch.finding_id == finding.id,
                Patch.status == "accepted",
                Patch.id != patch.id,
            )
            .count()
        )
        if not has_other:
            finding.status = FINDING_OPEN
    session.commit()
    if artifact_dir is not None:
        shutil.rmtree(str(artifact_dir), ignore_errors=True)
    return Response(status_code=204)


@router.get("/patches/{patch_id}/download")
def download_patch(
    patch_id: str,
    kind: str = Query(default="patch", pattern="^(patch|package)$"),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FileResponse:
    patch = get_patch(session, user, patch_id)
    path = patch.patch_path if kind == "patch" else patch.package_path
    if not path or not Path(path).exists():
        raise HTTPException(status_code=404, detail="工件不存在")
    finding = session.get(Finding, patch.finding_id)
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", (finding.title if finding else "finding")).strip("-")[:40] or "finding"
    filename = "{}-v{}.{}".format(slug, patch.version_no, "patch" if kind == "patch" else "zip")
    media = "text/x-diff" if kind == "patch" else "application/zip"
    return FileResponse(path, media_type=media, filename=filename)


@router.post("/patches/{patch_id}/verifications", response_model=VerificationOut)
def add_verification(
    patch_id: str,
    payload: VerificationIn,
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> VerificationOut:
    patch = get_patch(session, user, patch_id)
    if not payload.test_name.strip():
        raise HTTPException(status_code=400, detail="请填写测试项名称")
    record = Verification(
        patch_id=patch.id,
        finding_id=patch.finding_id,
        test_name=payload.test_name.strip(),
        base_result=payload.base_result or "unknown",
        patched_result=payload.patched_result or "unknown",
        environment=payload.environment or "local",
        tester=payload.tester or (user.name or user.email),
        log_excerpt=payload.log_excerpt[:20000],
    )
    patched = payload.patched_result.lower()
    if patched in {"pass", "passed", "通过", "fixed", "已修复"}:
        patch.verification_state = "verified"
    elif patched in {"fail", "failed", "失败", "still-vulnerable"}:
        patch.verification_state = "failed"
    else:
        patch.verification_state = "pending"
    session.add(record)
    audit(session, user, "verification.create", patch.id, {"test": record.test_name, "result": payload.patched_result})
    session.commit()
    return VerificationOut.model_validate(record)


@router.get("/verifications", response_model=List[VerificationOut])
def list_verifications(
    finding_id: Optional[str] = Query(default=None),
    patch_id: Optional[str] = Query(default=None),
    limit: int = Query(default=80, ge=1, le=300),
    session: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> List[VerificationOut]:
    query = (
        session.query(Verification)
        .join(Finding, Finding.id == Verification.finding_id)
        .join(Project, Project.id == Finding.project_id)
        .filter(Project.owner_id == user.id)
    )
    if finding_id:
        query = query.filter(Verification.finding_id == finding_id)
    if patch_id:
        query = query.filter(Verification.patch_id == patch_id)
    rows = query.order_by(Verification.created_at.desc()).limit(limit).all()
    return [VerificationOut.model_validate(row) for row in rows]
