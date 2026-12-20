from __future__ import annotations

import difflib
import hashlib
import re
import shutil
import threading
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models import (
    FINDING_ACCEPTED,
    FINDING_OPEN,
    PATCH_ACCEPTED,
    PATCH_DISCARDED,
    PATCH_DRAFT,
    PATCH_SUPERSEDED,
    MODEL_SOURCE_BUILTIN,
    AuditLog,
    Finding,
    Patch,
    Project,
    SourceMatch,
    SourceVersion,
    utcnow,
)
from app.services.evidence import locate_finding_in_source
from app.services import points as points_service
from app.services.llm import LLMClient, LLMError, parse_json_object
from app.services.model_access import (
    ModelAccessError,
    ResolvedModel,
    llm_for_user,
    record_llm_usage,
)
from app.services.source_index import (
    detect_language,
    load_index,
    read_file_slice,
    safe_join,
    SourceError,
)

MAX_PATCH_BYTES = 90 * 1024 * 1024

# 单容器下补丁生成主要是模型等待，允许同时进行的数量需要受限，否则请求线程与数据库连接会被占满。
_PATCH_LIMITER = threading.BoundedSemaphore(max(1, settings.max_concurrent_patches))

# 所有修复类请求共用的系统前缀。内容与顺序保持稳定，便于模型服务做前缀缓存命中。
REPAIR_CORE_PROMPT = """你是 VulnHunter AI 的代码修复工程师，负责把已确认的安全问题定位到源码，并给出可直接应用的最小修复。

## 固定前提
- 代码来自离线解压的源码包，禁止假设可以联网、安装依赖或调用外部服务。
- 只处理被明确指出的问题，不顺手重构、不调整代码风格、不升级依赖。
- 路径一律使用正斜杠相对路径，大小写与给定的文件列表完全一致。
- 输出会被程序直接解析，任何多余文字都会导致任务失败。

## 安全修复原则
1. 从根因修复：输入校验、参数化查询、权限收敛、输出转义，而不是屏蔽报错或删除功能。
2. 保持原有对外行为：接口路径、字段名、状态码与错误语义尽量不变。
3. 复用项目已有依赖与工具函数，确需新增时优先使用标准库。
4. 鉴权与授权问题应在入口或中间件统一收口，避免在每个分支重复判断。
5. 涉及密钥、口令、令牌时只引用配置项，不把明文写进代码。
6. 注入类问题使用预编译或参数化语句，禁止拼接字符串执行。
7. XSS 与模板注入优先使用框架自带转义，避免手写黑名单过滤。
8. 路径穿越先归一化路径，再用允许目录做前缀校验。
9. 反序列化、命令执行、文件上传使用白名单校验类型，并限制写入位置。
10. 修复必须可审查：改动集中、意图明确、便于人工复核。

## 常见漏洞的修复要点
- SQL 注入：改用参数化查询；动态表名、列名与排序字段使用白名单映射，禁止拼接用户输入。
- 命令注入：改用参数数组调用，禁止拼接 shell 命令；必要时对可执行文件做白名单。
- 路径穿越：路径归一化后校验仍位于允许的根目录内，禁止直接拼接用户传入的路径。
- SSRF：解析目标主机并限制协议、域名与内网地址，禁止跟随重定向到未授权地址。
- XSS：按输出上下文选择转义方式，优先使用模板自动转义；富文本使用成熟的净化库。
- 越权与鉴权缺失：在服务端入口校验身份与资源归属，不要依赖前端隐藏入口。
- 文件上传：只接受白名单类型，限制大小与存放目录，重命名后存储并禁止直接执行。
- 敏感信息泄露：从日志与响应中移除密钥、令牌、堆栈与内部路径，密钥统一走配置项。
- 加密与随机数：使用标准库的安全随机源与成熟算法，禁止自实现加密或使用弱哈希存储口令。
- 安全响应头与跨域：按最小必要开放来源与方法，避免通配来源与凭据同时启用。

## 修复自检清单
- 漏洞点是否被完全阻断：同一入口的所有分支与调用方是否都已覆盖。
- 是否存在绕过路径：编码、大小写、多重编码、数组参数、空值与超长输入。
- 是否引入新的信息泄露：错误信息、日志、响应头与调试字段。
- 是否保持兼容：原有用例、接口契约与返回结构是否仍然成立。
- 是否便于回滚：单次改动是否足够内聚，方便代码评审与快速回滚。

## 代码修改契约
- search 必须与原文逐字一致，包含缩进与空白，并且在目标文件中只出现一次。
- 不要用省略号、占位符或注释代替真实代码，replace 必须是完整可用的片段。
- 一次最多修改 3 个文件，单个文件的改动范围尽量小，不要格式化整份文件。
- 一个文件尽量只给一条 edit；需要多处修改时，让 search 覆盖足够大的范围并合并成一个 replace。
- 如果问题无法在给定代码范围内修复，返回空 edits 并在说明字段中解释缺少的信息。

## 输出纪律
- 只输出一个合法 JSON 对象，不要输出 Markdown 代码块、解释性文字或前后缀。
- 字段名、类型必须与任务要求完全一致，缺失或类型不符会被判为失败。
- 描述文字使用简体中文，简洁准确，不要复述全文。
- 不确定时给出保守修复，而不是臆造不存在的文件、函数或配置。"""

# 定位与修复共用同一份系统提示：system 完全一致，模型服务的前缀缓存才能延续到
# user 消息里共享的仓库清单，显著提升缓存命中率。
REPAIR_SYSTEM_PROMPT = REPAIR_CORE_PROMPT


class PatchError(RuntimeError):
    pass


class PatchBusy(PatchError):
    """并发名额已满，应与普通校验失败区分，映射为 429。"""


def _llm_for_user(session: Session, user_id: str) -> Tuple[LLMClient, ResolvedModel]:
    try:
        resolved = llm_for_user(session, user_id)
    except ModelAccessError as exc:
        raise PatchError(str(exc))
    client = LLMClient(resolved.config)
    if not client.ready:
        raise PatchError("尚未配置模型 API，无法生成候选补丁")
    return client, resolved


def resolve_source_version(session: Session, finding: Finding, requested: Optional[str]) -> SourceVersion:
    if requested:
        version = session.get(SourceVersion, requested)
        if version is None:
            raise PatchError("指定的源码版本不存在")
        return version
    match = (
        session.query(SourceMatch)
        .filter(SourceMatch.finding_id == finding.id)
        .order_by(SourceMatch.created_at.desc())
        .first()
    )
    if match is not None:
        version = session.get(SourceVersion, match.source_version_id)
        if version is not None:
            return version
    if finding.source_version_id:
        version = session.get(SourceVersion, finding.source_version_id)
        if version is not None:
            return version
    if finding.scan_id:
        from app.models import Scan

        scan = session.get(Scan, finding.scan_id)
        if scan is not None and scan.source_version_id:
            version = session.get(SourceVersion, scan.source_version_id)
            if version is not None:
                return version
    raise PatchError("该问题尚未关联源码版本，请先定位到源码")


def _context_block(root: Path, path: str, line_start: int, line_end: int) -> str:
    start = max(1, (line_start or 1) - 40)
    end = max(start + 10, (line_end or line_start or 1) + 40)
    data = read_file_slice(root, path, start, end)
    numbered = []
    for offset, line in enumerate(data["content"].splitlines(), start=data["line_start"]):
        marker = ">>" if data["line_start"] <= offset <= data["line_end"] else "  "
        numbered.append("{} {:>5}| {}".format(marker, offset, line))
    return "\n".join(numbered)


def _numbered_block(data: Dict[str, Any]) -> str:
    numbered = []
    for offset, line in enumerate(data["content"].splitlines(), start=data["line_start"]):
        numbered.append("{:>5}| {}".format(offset, line))
    return "\n".join(numbered)


REPO_LISTING_MAX_CHARS = 40000


def _repo_listing(entries: List[Dict[str, Any]]) -> Tuple[str, int]:
    """按路径排序生成稳定的仓库清单，作为所有源码类请求共享的缓存前缀。"""
    seen = set()
    lines: List[str] = []
    used = 0
    for entry in sorted(entries, key=lambda item: str(item.get("path") or "")):
        path = str(entry.get("path") or "")
        if not path or path in seen:
            continue
        seen.add(path)
        line = "{} ({})".format(path, entry.get("language") or "text")
        used += len(line) + 1
        if used > REPO_LISTING_MAX_CHARS:
            break
        lines.append(line)
    return "\n".join(lines), len(lines)


def _repo_block(total: int, shown: int, listing: str) -> str:
    return """## 源码仓库
- 文件总数：{total}
- 以下为按路径排序的文件列表（展示 {shown} 个，未展示的文件同样可以引用）

{listing}""".format(total=total, shown=shown, listing=listing or "（无）")


def _locator_user_prompt(finding: Finding, repo_block: str, evidence_text: str) -> str:
    return """{repo}

## 问题
- 标题：{title}
- 风险：{severity}
- 位置：{location}
- 观察：{summary}
- 影响：{impact}
- 修复建议：{remediation}

## 证据
{evidence}

## 任务说明
判断修复该问题需要修改哪些文件，只输出一个 JSON 对象：
{{"paths": ["相对路径"], "reason": "为什么选这些文件"}}
- paths 必须逐字来自上方文件列表，按可能性排序，最多 2 个。
- 优先业务代码、路由、模板与安全配置，避免测试与构建产物。""".format(
        repo=repo_block,
        title=finding.title,
        severity=finding.severity,
        location=finding.location or "-",
        summary=finding.summary or "-",
        impact=finding.impact or "-",
        remediation=finding.remediation or "-",
        evidence=evidence_text or "（无）",
    )


def _patch_user_prompt(
    finding: Finding,
    repo_block: str,
    evidence_text: str,
    path: str,
    language: str,
    line_count: int,
    context_note: str,
    context: str,
    instructions: str,
) -> str:
    return """{repo}

## 问题
- 标题：{title}
- 风险：{severity}
- 位置：{location}
- 观察：{summary}
- 影响：{impact}
- 修复建议：{remediation}

## 证据
{evidence}

## 目标文件：{path}（{language}，共 {line_count} 行）
{context_note}：
```
{context}
```

## 任务说明
你是代码修复工程师。根据上述问题与源码，给出可直接应用的最小修复，只输出一个 JSON 对象：
{{"summary": "一句话说明改了什么", "reason": "为什么这样能修掉问题", "edits": [{{"path": "相对路径", "search": "原文中逐字出现的一段代码", "replace": "修复后的代码"}}]}}
- summary 面向评审者；reason 说明攻击路径如何被切断。
- search 必须与原文逐字一致，且在目标文件内只出现一次；replace 必须是完整可替换的片段。
- 最多修改 3 个文件，只修复该问题，不引入无关改动。

## 额外要求
{instructions}""".format(
        repo=repo_block,
        title=finding.title,
        severity=finding.severity,
        location=finding.location or "-",
        summary=finding.summary or "-",
        impact=finding.impact or "-",
        remediation=finding.remediation or "-",
        evidence=evidence_text or "（无）",
        path=path,
        language=language,
        line_count=line_count,
        context_note=context_note,
        context=context,
        instructions=instructions or "无",
    )


def _pick_file_with_model(
    session: Session,
    client: LLMClient,
    resolved: ResolvedModel,
    finding: Finding,
    user_id: str,
    entries: List[Dict[str, Any]],
    repo_block: str,
) -> str:
    if not entries:
        raise PatchError("该源码版本没有可分析的文件")
    evidence_text = "\n".join(
        "- [{}] {}\n  {}".format(
            "已核验" if item.get("verified") else "待确认",
            item.get("path") or item.get("url") or "",
            (item.get("snippet") or "")[:600],
        )
        for item in (finding.evidence or [])
    )
    # 仓库清单与补丁请求完全一致地放在最前面，两次调用可以共享同一段缓存前缀。
    prompt = _locator_user_prompt(finding, repo_block, evidence_text)
    # 先提交并以只读数据构建请求：模型等待期间不占用数据库连接。
    session.commit()
    try:
        result = client.chat(
            [
                {"role": "system", "content": REPAIR_SYSTEM_PROMPT},
                {"role": "user", "content": prompt},
            ],
            json_mode=True,
        )
    except LLMError as exc:
        raise PatchError("模型定位源码失败：{}".format(exc))
    record_llm_usage(
        session,
        user_id,
        resolved,
        result,
        kind="patch",
        note=("补丁定位 · {}".format(finding.title))[:300],
        scan_id=finding.scan_id,
        ref_id="patch:locate:{}:{}".format(finding.id, result.call_id),
        commit=False,
    )
    session.commit()
    try:
        payload = parse_json_object(result.content)
    except ValueError:
        raise PatchError("模型没有返回可解析的文件定位结果")
    known = {str(entry.get("path")) for entry in entries}
    for candidate in payload.get("paths") or []:
        rel = str(candidate).replace("\\", "/").lstrip("/")
        if rel in known:
            return rel
    raise PatchError("AI 未能在源码中确定问题所在文件，请检查源码是否包含该页面代码")


def generate_patch(
    session: Session,
    finding: Finding,
    user_id: str,
    requested_version: Optional[str] = None,
    instructions: str = "",
) -> Patch:
    if not _PATCH_LIMITER.acquire(blocking=False):
        raise PatchBusy("当前正在生成其他补丁，请稍后重试")
    try:
        return _generate_patch(session, finding, user_id, requested_version, instructions)
    finally:
        _PATCH_LIMITER.release()


def _generate_patch(
    session: Session,
    finding: Finding,
    user_id: str,
    requested_version: Optional[str] = None,
    instructions: str = "",
) -> Patch:
    version = resolve_source_version(session, finding, requested_version)
    # 关键校验：显式指定的源码版本可能属于其他账号，必须确认归属后才读取文件并送入模型。
    project = session.get(Project, version.project_id)
    if project is None or project.owner_id != user_id:
        raise PatchError("指定的源码版本不属于当前账号")
    root = Path(version.extracted_path)
    client, resolved = _llm_for_user(session, user_id)

    match = (
        session.query(SourceMatch)
        .filter(SourceMatch.finding_id == finding.id, SourceMatch.source_version_id == version.id)
        .order_by(SourceMatch.created_at.desc())
        .first()
    )
    if match is not None and match.path:
        located: Optional[Tuple[str, int, int, str]] = (
            match.path,
            match.line_start,
            match.line_end,
            match.snippet or "",
        )
    else:
        located = locate_finding_in_source(finding.evidence or [], root)

    # 仓库清单按路径排序生成，定位与生成两步共用，作为稳定前缀提升缓存命中。
    index = load_index(root)
    entries: List[Dict[str, Any]] = index.get("files") or []
    listing, shown = _repo_listing(entries)
    repo_block = _repo_block(len(entries), shown, listing)

    if located is not None:
        path, line_start, line_end, _snippet = located
        try:
            context = _context_block(root, path, line_start, line_end)
            full = read_file_slice(root, path, 1, 400)
        except SourceError as exc:
            raise PatchError(str(exc))
        location = "{}:{}-{}".format(path, line_start, line_end)
        context_note = "以下为问题附近带行号的片段（>> 标记问题行，问题位于 {}）".format(location)
    else:
        # 网页证据无法匹配源码片段时，让模型在整份源码中定位最相关的文件。
        path = _pick_file_with_model(session, client, resolved, finding, user_id, entries, repo_block)
        try:
            full = read_file_slice(root, path, 1, 400)
        except SourceError as exc:
            raise PatchError(str(exc))
        context = _numbered_block(full)
        line_start, line_end = full["line_start"], full["line_end"]
        context_note = "以下为前 {} 行带行号的内容（请自行判断需要修改的位置）".format(full["line_end"])

    evidence_text = []
    for item in finding.evidence or []:
        evidence_text.append(
            "- [{}] {}\n  {}".format(
                "已核验" if item.get("verified") else "待确认",
                item.get("path") or item.get("url") or "",
                (item.get("snippet") or "")[:600],
            )
        )

    # 仓库清单放在问题与源码之前：与定位请求共享同一段前缀，也便于同版本内的多次生成命中缓存。
    user_prompt = _patch_user_prompt(
        finding,
        repo_block,
        "\n".join(evidence_text),
        path,
        detect_language(path),
        int(full["line_count"]),
        context_note,
        context,
        instructions,
    )

    # 提交当前事务，模型等待期间释放数据库连接，避免慢响应把连接池占满。
    session.commit()
    if (
        resolved.source == MODEL_SOURCE_BUILTIN
        and points_service.get_balance(session, user_id) <= 0
    ):
        session.commit()
        raise PatchError("积分不足，已暂停内置模型调用，请先签到或切换到个人 API 后重试")
    result = client.chat(
        [
            {"role": "system", "content": REPAIR_SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt},
        ],
        json_mode=True,
    )
    record_llm_usage(
        session,
        user_id,
        resolved,
        result,
        kind="patch",
        note=("补丁生成 · {}".format(finding.title))[:300],
        scan_id=finding.scan_id,
        ref_id="patch:repair:{}:{}".format(finding.id, result.call_id),
        commit=True,
    )
    try:
        payload = parse_json_object(result.content)
    except ValueError:
        raise PatchError("模型没有返回可解析的补丁 JSON")

    edits = payload.get("edits") or []
    if not isinstance(edits, list) or not edits:
        raise PatchError("模型没有给出可应用的修改")
    if len(edits) > 3:
        raise PatchError("模型给出的修改文件过多，已拒绝")

    patch_id = _new_patch_id()
    patch_dir = settings.artifact_dir / "patches" / patch_id

    originals: Dict[str, str] = {}
    updated: Dict[str, str] = {}

    for edit in edits:
        rel = str(edit.get("path") or "").replace("\\", "/").lstrip("/")
        search = str(edit.get("search") or "")
        replace = str(edit.get("replace") or "")
        if not rel or not search:
            raise PatchError("补丁条目缺少 path 或 search")
        target = safe_join(root, rel)
        if not target.is_file():
            raise PatchError("补丁引用了不存在的文件：{}".format(rel))
        if rel not in originals:
            with open(str(target), "r", encoding="utf-8", errors="replace") as handle:
                originals[rel] = handle.read()
        text = updated.get(rel, originals[rel])
        occurrences = text.count(search)
        if occurrences == 0:
            raise PatchError("补丁片段在 {} 中不存在".format(rel))
        if occurrences > 1:
            raise PatchError("补丁片段在 {} 中出现 {} 次，无法唯一定位".format(rel, occurrences))
        if search == replace:
            raise PatchError("补丁没有产生实际修改")
        updated[rel] = text.replace(search, replace, 1)

    # 每个文件只输出一份差异，避免同一文件多条修改产生重复的 diff 片段。
    diff_chunks: List[str] = []
    files_changed: List[Dict[str, Any]] = []
    for rel, new_text in updated.items():
        diff = list(
            difflib.unified_diff(
                originals[rel].splitlines(keepends=True),
                new_text.splitlines(keepends=True),
                fromfile="a/{}".format(rel),
                tofile="b/{}".format(rel),
                n=3,
            )
        )
        diff_chunks.append("".join(diff))
        files_changed.append(
            {
                "path": rel,
                "language": detect_language(rel),
                "added": sum(1 for line in diff if line.startswith("+") and not line.startswith("+++")),
                "removed": sum(1 for line in diff if line.startswith("-") and not line.startswith("---")),
            }
        )
    diff_text = "".join(diff_chunks)
    apply_state, apply_log = _verify_patch_application(root, diff_text, updated)

    patch_path = patch_dir / "change.patch"
    package_path = patch_dir / "fixed.zip"
    try:
        patch_dir.mkdir(parents=True, exist_ok=True)
        patch_path.write_text(diff_text, encoding="utf-8")
        _write_fixed_package(root, updated, package_path, finding, diff_text)

        # 用最大版本号 +1，而不是记录数 +1：删除旧版本后仍能单调递增且不撞唯一约束。
        version_no = int(
            session.query(func.max(Patch.version_no))
            .filter(Patch.finding_id == finding.id)
            .scalar()
            or 0
        ) + 1

        patch = Patch(
            id=patch_id,
            finding_id=finding.id,
            version_no=version_no,
            source_version_id=version.id,
            status=PATCH_DRAFT,
            summary=str(payload.get("summary") or "候选修复")[:1000],
            reason=str(payload.get("reason") or "")[:4000],
            diff_text=diff_text,
            files_changed=files_changed,
            patch_path=str(patch_path),
            package_path=str(package_path),
            apply_check=apply_state,
            apply_check_log=apply_log[:4000],
            verification_state="pending",
            model=result.model,
            tokens_in=result.tokens_in,
            tokens_out=result.tokens_out,
            created_by=user_id,
        )
        session.add(patch)
        session.add(
            AuditLog(
                actor_id=user_id,
                action="patch.generate",
                target=patch_id,
                detail={"finding_id": finding.id, "version_no": version_no, "files": [item["path"] for item in files_changed]},
            )
        )
        session.commit()
        return patch
    except Exception:
        # 数据库写入失败时清理已写出的补丁文件，避免留下无引用的制品。
        session.rollback()
        shutil.rmtree(patch_dir, ignore_errors=True)
        raise


def _new_patch_id() -> str:
    import uuid

    return uuid.uuid4().hex


def _verify_patch_application(root: Path, diff_text: str, updated: Dict[str, str]) -> Tuple[str, str]:
    """Re-apply the generated unified diff on a pristine copy and compare hashes."""
    import tempfile

    if not diff_text.strip():
        return "failed", "补丁为空"
    with tempfile.TemporaryDirectory() as tmp:
        copies: Dict[str, Path] = {}
        for rel in updated:
            target = Path(tmp) / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(str(safe_join(root, rel)), str(target))
            copies[rel] = target
        try:
            apply_unified_diff(Path(tmp), diff_text)
        except PatchError as exc:
            return "failed", "补丁无法应用：{}".format(exc)
        for rel, expected in updated.items():
            applied = copies[rel].read_text(encoding="utf-8", errors="replace")
            if _hash(applied) != _hash(expected):
                return "failed", "应用补丁后的内容与预期不一致：{}".format(rel)
    return "passed", "补丁已在原始副本上独立应用，结果一致"


def apply_unified_diff(root: Path, diff_text: str) -> None:
    """Minimal unified-diff applier used to validate generated patches."""
    lines = diff_text.splitlines(keepends=True)
    index = 0
    current: Optional[Path] = None
    while index < len(lines):
        line = lines[index]
        if line.startswith("--- "):
            if index + 1 >= len(lines) or not lines[index + 1].startswith("+++ "):
                raise PatchError("差异文件头不完整")
            rel = lines[index + 1][4:].strip()
            rel = rel[2:] if rel.startswith("b/") else rel
            current = safe_join(root, rel)
            index += 2
            continue
        if line.startswith("@@") and current is not None:
            match = re.match(r"@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", line)
            if not match:
                raise PatchError("无法解析差异块：{}".format(line.strip()))
            start = int(match.group(1))
            index = _apply_hunk(current, lines, index + 1, start)
            continue
        index += 1


def _apply_hunk(target: Path, lines: List[str], index: int, start: int) -> int:
    if not target.exists():
        raise PatchError("差异引用的文件不存在：{}".format(target.name))
    content = target.read_text(encoding="utf-8", errors="replace").splitlines(keepends=True)
    old_block: List[str] = []
    new_block: List[str] = []
    while index < len(lines):
        line = lines[index]
        if line.startswith("@@"):
            break
        if line.startswith("+") and not line.startswith("+++"):
            new_block.append(line[1:])
        elif line.startswith("-") and not line.startswith("---"):
            old_block.append(line[1:])
        elif line.startswith(" "):
            old_block.append(line[1:])
            new_block.append(line[1:])
        elif line.startswith("\\"):
            pass
        else:
            break
        index += 1

    candidate = start - 1
    if _block_matches(content, old_block, candidate):
        replaced = content[:candidate] + new_block + content[candidate + len(old_block) :]
    else:
        found = _find_block(content, old_block)
        if found < 0:
            raise PatchError("无法在 {} 中定位差异上下文".format(target.name))
        replaced = content[:found] + new_block + content[found + len(old_block) :]
    target.write_text("".join(replaced), encoding="utf-8")
    return index


def _block_matches(content: List[str], block: List[str], position: int) -> bool:
    if position < 0 or position + len(block) > len(content):
        return False
    return content[position : position + len(block)] == block


def _find_block(content: List[str], block: List[str]) -> int:
    if not block:
        return 0
    for offset in range(0, len(content) - len(block) + 1):
        if content[offset : offset + len(block)] == block:
            return offset
    return -1


def _write_fixed_package(
    root: Path,
    updated: Dict[str, str],
    package_path: Path,
    finding: Finding,
    diff_text: str,
) -> None:
    total = sum(
        path.stat().st_size for path in root.rglob("*") if path.is_file()
    )
    with zipfile.ZipFile(str(package_path), "w", zipfile.ZIP_DEFLATED) as zf:
        if total <= MAX_PATCH_BYTES:
            for path in root.rglob("*"):
                if not path.is_file():
                    continue
                relative = path.relative_to(root).as_posix()
                if relative in updated:
                    zf.writestr(relative, updated[relative])
                else:
                    zf.write(str(path), relative)
        else:
            for relative, content in updated.items():
                zf.writestr(relative, content)
        zf.writestr(
            "PATCH_NOTES.md",
            "# VulnHunter AI 修复包\n\n- 问题：{}\n- 风险：{}\n- 生成时间：{}\n\n## 变更文件\n{}\n\n## 差异\n```diff\n{}\n```\n\n> 本包由模型生成，仍需在本地对原版与修复版运行同一项回归测试。\n".format(
                finding.title,
                finding.severity,
                datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S UTC"),
                "\n".join("- {}".format(item) for item in updated),
                diff_text[:20000],
            ),
        )


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def accept_patch(session: Session, patch: Patch, user_id: str, note: str = "") -> Patch:
    if patch.status == PATCH_DISCARDED:
        raise PatchError("已放弃的补丁不能直接接受，请重新生成")
    finding = session.get(Finding, patch.finding_id)
    if finding is None:
        raise PatchError("问题不存在")
    previous = (
        session.query(Patch)
        .filter(
            Patch.finding_id == patch.finding_id,
            Patch.status == PATCH_ACCEPTED,
            Patch.id != patch.id,
        )
        .all()
    )
    for item in previous:
        item.status = PATCH_SUPERSEDED

    patch.status = PATCH_ACCEPTED
    patch.accepted_at = utcnow()
    patch.decided_by = user_id
    patch.decision_note = note
    finding.status = FINDING_ACCEPTED
    finding.decision_note = note
    session.add(
        AuditLog(
            actor_id=user_id,
            action="patch.accept",
            target=patch.id,
            detail={"finding_id": finding.id, "version_no": patch.version_no},
        )
    )
    session.commit()
    return patch


def discard_patch(session: Session, patch: Patch, user_id: str, note: str = "") -> Patch:
    patch.status = PATCH_DISCARDED
    patch.decision_note = note
    patch.decided_by = user_id
    finding = session.get(Finding, patch.finding_id)
    if finding is not None and finding.status == FINDING_ACCEPTED:
        has_other = (
            session.query(Patch)
            .filter(
                Patch.finding_id == finding.id,
                Patch.status == PATCH_ACCEPTED,
                Patch.id != patch.id,
            )
            .count()
        )
        if not has_other:
            finding.status = FINDING_OPEN
    session.add(
        AuditLog(
            actor_id=user_id,
            action="patch.discard",
            target=patch.id,
            detail={"note": note},
        )
    )
    session.commit()
    return patch


def associate_source(
    session: Session,
    finding: Finding,
    version: SourceVersion,
    path: Optional[str] = None,
    line_start: Optional[int] = None,
    line_end: Optional[int] = None,
) -> Optional[SourceMatch]:
    root = Path(version.extracted_path)
    if path:
        try:
            data = read_file_slice(root, path, int(line_start or 1), int(line_end or 40))
        except SourceError as exc:
            raise PatchError(str(exc))
        match = SourceMatch(
            finding_id=finding.id,
            source_version_id=version.id,
            path=path,
            line_start=data["line_start"],
            line_end=data["line_end"],
            snippet=data["content"][:4000],
            method="manual",
            confidence=0.95,
        )
        session.add(match)
        session.commit()
        return match

    located = locate_finding_in_source(finding.evidence or [], root)
    if located is None:
        return None
    rel, start, end, snippet = located
    match = SourceMatch(
        finding_id=finding.id,
        source_version_id=version.id,
        path=rel,
        line_start=start,
        line_end=end,
        snippet=snippet[:4000],
        method="auto",
        confidence=0.8,
    )
    session.add(match)
    session.commit()
    return match
