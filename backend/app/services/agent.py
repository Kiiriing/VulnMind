from __future__ import annotations

import json
import logging
import threading
import time
from datetime import timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.core.config import settings
from app.core.db import get_session_factory, session_scope
from app.models import (
    FINDING_OPEN,
    MODEL_SOURCE_BUILTIN,
    SCAN_CANCELLED,
    SCAN_COMPLETED,
    SCAN_FAILED,
    SCAN_RUNNING,
    Finding,
    ProviderSetting,
    Scan,
    ScanEvent,
    ScanStep,
    SourceVersion,
    utcnow,
)
from app.services import points as points_service, source_index, web_audit
from app.services.model_access import ResolvedModel, record_llm_usage, resolve_model
from app.services.evidence import (
    fingerprint,
    normalize_evidence,
    render_evidence,
    verify_evidence,
)
from app.services.llm import LLMClient, LLMError, parse_json_object
from app.services.report import render_report
from app.services.sandbox import sandbox
from app.services.targets import TargetRejected
from app.services.tools_registry import (
    ToolArgError,
    ToolSpec,
    build_argv,
    get_tool,
    tools_for_mode,
    validate_args,
)

logger = logging.getLogger(__name__)
terminal_logger = logging.getLogger("vulnhunter.terminal")

SYSTEM_PROMPT = """你是 VulnHunter AI 的自主安全审查代理，在隔离沙箱中代表已获授权的资产所有者工作。

你可以使用的工具会在下方列出。工具输出是唯一的证据来源。

硬性规则：
1. 只能操作本次任务给定的目标主机，禁止探测目标之外的地址。
2. 工具不可用、超时或输出为空时，必须如实说明，禁止编造结果、端口、版本或响应内容。
3. 记录问题时，evidence 必须逐字取自工具输出或页面内容，不能改写或概括成不存在的片段。
4. 不要用相同参数重复执行同一个工具；已有结论后应转向新的检查面。
5. 不执行破坏性操作：不修改目标数据、不上传文件、不留后门、不进行拒绝服务测试。
6. 每次只输出一个 JSON 对象，不要输出 Markdown 代码块或额外解释。

可用动作：
{"thought": "为什么做这一步", "action": "run_tool", "tool": "工具名", "args": {}}
{"thought": "为什么结束", "action": "finish", "summary": "给用户的最终结论（中文，可以分点）"}

需要记录问题时，调用 record_finding 工具；它会进入最终报告。"""

USER_PROMPT_TEMPLATE = """## 任务
- 审查模式：{mode_label}
- 目标：{target}
- 用户目标：{objective}
- 授权说明：{authorization}
- 剩余步骤预算：{steps_left} 步；剩余时间：{seconds_left} 秒

## 已建立的输入快照
{baseline}

## 已记录的问题
{existing}

## 可用工具
{tool_catalog}

## 工具参数说明
参数必须符合上面的 schema；enum 参数只能从 choices 中原样选择（例如 wordlist=small/medium，severity 用逗号分隔的 low/medium/high/critical）；url 类参数只接受授权目标。
先利用快照和被动检查确认事实，再决定是否使用侵入性工具。源码模式优先用 source_grep / read_source_file 定位真实文件与行号。
输出下一个动作的 JSON。"""


class ScanSuperseded(Exception):
    """当前执行已失去任务所有权（被取消、租约回收或被新执行接管）。"""


class ScanRunner:
    def __init__(self, scan_id: str, worker_id: str = "") -> None:
        self.scan_id = scan_id
        self.worker_id = worker_id
        self.session = get_session_factory()()
        self.seq = 0
        self.started = time.monotonic()
        self.tokens_in = 0
        self.tokens_out = 0
        self.model = ""
        self.steps_used = 0
        self.finish_summary = ""
        self.finished = False
        self.source_root: Optional[Path] = None
        self.index: Dict[str, Any] = {}
        self.snapshot: Optional[Dict[str, Any]] = None
        self.tools_run: List[str] = []
        self.llm: Optional[LLMClient] = None
        self.resolved_model: Optional[ResolvedModel] = None
        self.exploitation = True
        self.scan: Optional[Scan] = None
        # 每次执行独立的围栏标识，写入前校验它仍是当前持有者，防止旧执行覆盖取消或新执行。
        self.fence = ""
        self._last_own_check = 0.0

    # ------------------------------------------------------------------ lifecycle
    def run(self) -> None:
        stop_lease = threading.Event()
        try:
            self._load()
            if self.finished:
                # 领取后、初始化前用户已取消，不要再覆盖取消状态或继续执行。
                return
            logger.info(
                "开始审查任务：scan=%s worker=%s mode=%s",
                self.scan_id,
                self.worker_id or "-",
                self.scan.mode if self.scan is not None else "-",
            )
            # 用独立线程定期续租，避免模型/工具长调用期间租约过期被其他 Worker 重复领取。
            threading.Thread(
                target=self._lease_keeper, args=(stop_lease,), daemon=True
            ).start()
            self._emit("phase", "开始审查：{}".format(self.scan.stage), {"stage": self.scan.stage})
            self._prepare_provider()
            self._build_baseline()
            if self.llm is not None and self.llm.ready:
                if (
                    self.resolved_model is not None
                    and self.resolved_model.source == MODEL_SOURCE_BUILTIN
                    and points_service.get_balance(self.session, self.scan.created_by) <= 0
                ):
                    self.scan.stopped_reason = "积分不足，已暂停内置模型调用"
                    self._emit(
                        "warning",
                        "积分不足，已暂停内置模型调用。请签到获取积分，或切换到个人 API 后重试",
                        {"reason": "insufficient_points"},
                    )
                else:
                    self._agent_loop()
            else:
                self._emit("warning", "尚未配置模型 API，仅执行确定性检查", {})
                self.scan.stopped_reason = "模型未配置，仅完成确定性检查"
            self._finalize(None)
        except TargetRejected as exc:
            logger.warning("任务目标被拒绝：scan=%s error=%s", self.scan_id, exc)
            self._finalize(str(exc))
        except LLMError as exc:
            logger.error("模型调用失败：scan=%s error=%s", self.scan_id, exc)
            self._finalize("模型调用失败：{}".format(exc))
        except ScanSuperseded:
            # 已被取消或被新执行接管，迟到的状态、报告与事件一律作废。
            logger.info("审查任务已被取消或被新执行接管：scan=%s", self.scan_id)
        except Exception as exc:  # pragma: no cover - defensive
            logger.exception("审查执行异常：scan=%s", self.scan_id)
            self._finalize("审查执行异常：{}".format(exc))
        finally:
            stop_lease.set()
            try:
                self.session.close()
            except Exception:
                pass

    def _lease_keeper(self, stop_event: "threading.Event") -> None:
        interval = max(5.0, settings.lease_seconds / 3.0)
        while not stop_event.is_set():
            try:
                with session_scope() as db:
                    db.query(Scan).filter(
                        Scan.id == self.scan_id,
                        Scan.status == SCAN_RUNNING,
                        Scan.worker_id == self.fence,
                    ).update(
                        {
                            Scan.lease_until: utcnow()
                            + timedelta(seconds=settings.lease_seconds)
                        },
                        synchronize_session=False,
                    )
                    db.commit()
            except Exception:
                pass
            stop_event.wait(interval)

    def _load(self) -> None:
        scan = self.session.get(Scan, self.scan_id)
        if scan is None:
            raise RuntimeError("扫描任务不存在")
        self.scan = scan
        max_seq = self.session.scalar(
            select(func.max(ScanEvent.seq)).where(ScanEvent.scan_id == self.scan_id)
        )
        self.seq = int(max_seq or 0)
        if scan.status == SCAN_CANCELLED:
            self.finished = True
            self.session.close()
            return
        scan.status = SCAN_RUNNING
        scan.started_at = scan.started_at or utcnow()
        scan.stage = "建立输入快照"
        scan.progress = 5
        scan.attempts = int(scan.attempts or 0) + 1
        self.fence = "{}#{}".format(self.worker_id or "worker", scan.attempts)
        scan.worker_id = self.fence
        self.session.commit()
        self.exploitation = bool((scan.options or {}).get("enable_exploitation", True))

    def _owned(self, refresh: bool = False) -> bool:
        """当前执行是否仍持有该任务（未被取消、租约回收或被新执行接管）。"""
        if self.scan is None:
            return False
        if refresh:
            try:
                self.session.refresh(self.scan)
            except Exception:
                return False
        return self.scan.status == SCAN_RUNNING and self.scan.worker_id == self.fence

    def _commit_scan_fields(self, **fields: Any) -> None:
        """以「任务仍是本次执行」为条件写入状态字段，避免旧执行覆盖新状态。"""
        if not fields:
            return
        updated = (
            self.session.query(Scan)
            .filter(
                Scan.id == self.scan_id,
                Scan.status == SCAN_RUNNING,
                Scan.worker_id == self.fence,
            )
            .update(fields, synchronize_session=False)
        )
        if not updated:
            self.session.rollback()
            raise ScanSuperseded()
        self.session.commit()

    def _prepare_provider(self) -> None:
        row = (
            self.session.query(ProviderSetting)
            .filter(ProviderSetting.owner_id == self.scan.created_by)
            .one_or_none()
        )
        if row is not None:
            self.exploitation = bool(row.enable_exploitation) and self.exploitation
        resolved = resolve_model(self.session, self.scan.created_by)
        self.resolved_model = resolved
        self.llm = LLMClient(resolved.config) if resolved.configured else None
        self._commit_scan_fields(model=resolved.config.model if resolved.configured else "")

    def _build_baseline(self) -> None:
        if self.scan.mode == "web":
            self._baseline_web()
        else:
            self._baseline_source()

    def _baseline_web(self) -> None:
        url = self.scan.target_url or ""
        self._emit("phase", "抓取网页快照：{}".format(url), {"url": url})
        snapshot = web_audit.fetch_snapshot(url)
        self._store_snapshot(snapshot)
        self._commit_scan_fields(progress=15)
        findings = web_audit.audit_snapshot(snapshot)
        for item in findings:
            self._store_finding(item)
        self._emit(
            "phase",
            "确定性检查完成：状态码 {}，记录 {} 条问题".format(snapshot.get("status_code"), len(findings)),
            {"status_code": snapshot.get("status_code"), "findings": len(findings)},
        )

    def _baseline_source(self) -> None:
        version = self.session.get(SourceVersion, self.scan.source_version_id or "")
        if version is None:
            raise TargetRejected("源码版本不存在")
        self.source_root = Path(version.extracted_path)
        self.index = source_index.load_index(self.source_root)
        self._commit_scan_fields(progress=15)
        self._emit(
            "phase",
            "索引完成：{} 个可读文件，{} 种语言".format(
                self.index.get("file_count", 0), len(self.index.get("languages", {}))
            ),
            {
                "file_count": self.index.get("file_count", 0),
                "skipped": self.index.get("skipped_count", 0),
            },
        )

    # ------------------------------------------------------------------ agent loop
    def _agent_loop(self) -> None:
        assert self.scan is not None and self.llm is not None
        allowed = tools_for_mode(self.scan.mode, self.exploitation)
        selected_tools = (self.scan.options or {}).get("allowed_tools")
        if isinstance(selected_tools, list) and selected_tools:
            chosen = {str(name) for name in selected_tools}
            narrowed = [tool for tool in allowed if tool.name in chosen]
            if narrowed:
                allowed = narrowed
        allowed_names = {tool.name for tool in allowed}
        messages: List[Dict[str, Any]] = [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": self._initial_user_prompt(allowed)},
        ]
        parse_failures = 0
        max_steps = min(int(settings.max_scan_steps), int((self.scan.options or {}).get("max_steps", settings.max_scan_steps)))

        for step in range(1, max_steps + 1):
            stop_reason = self._check_stop()
            if stop_reason:
                self.scan.stopped_reason = stop_reason
                self._emit("warning", stop_reason, {})
                return

            if (
                self.resolved_model is not None
                and self.resolved_model.source == MODEL_SOURCE_BUILTIN
                and points_service.get_balance(self.session, self.scan.created_by) <= 0
            ):
                reason = "积分不足，已暂停内置模型调用"
                self.scan.stopped_reason = reason
                self._emit("warning", reason, {"reason": "insufficient_points"})
                return

            self._set_stage("第 {} 步：模型规划".format(step), 15 + int(step / max_steps * 75))
            try:
                result = self.llm.chat(messages, json_mode=True)
            except LLMError:
                raise
            self.tokens_in += result.tokens_in
            self.tokens_out += result.tokens_out
            self.model = result.model or self.model
            if self.resolved_model is not None:
                # 每次成功调用单独结算；内置模型按 Token 扣分，个人 API 仅记录用量。
                record_llm_usage(
                    self.session,
                    self.scan.created_by,
                    self.resolved_model,
                    result,
                    kind="scan",
                    note="自主审查 · 第 {} 步模型规划".format(step),
                    scan_id=self.scan.id,
                    ref_id="scan:{}:{}:{}".format(self.scan.id, step, result.call_id),
                    commit=False,
                )
            self._commit_scan_fields(
                model=self.model,
                tokens_in=self.tokens_in,
                tokens_out=self.tokens_out,
            )

            try:
                action = parse_json_object(result.content)
            except ValueError:
                parse_failures += 1
                self._emit("warning", "模型输出无法解析为 JSON（第 {} 次）".format(parse_failures), {})
                if parse_failures >= 2:
                    self.scan.stopped_reason = "模型连续输出无法解析，已停止"
                    return
                messages.append({"role": "assistant", "content": result.content[:2000]})
                messages.append(
                    {
                        "role": "user",
                        "content": "上一条输出不是合法 JSON。请只输出一个 JSON 对象，包含 action 与必要字段。",
                    }
                )
                continue

            thought = str(action.get("thought") or "").strip()
            if thought:
                self._emit("thought", thought, {"step": step})

            mode = str(action.get("action") or ("run_tool" if action.get("tool") else "")).lower()
            if mode == "finish" or action.get("finish") is True:
                self.finish_summary = str(action.get("summary") or "").strip()
                for item in action.get("findings") or []:
                    if isinstance(item, dict):
                        self._store_finding(item)
                self._emit("phase", "模型判断审查可以结束", {"summary": self.finish_summary[:400]})
                return

            tool_name = str(action.get("tool") or "").strip()
            spec = get_tool(tool_name)
            if spec is None:
                messages.append({"role": "assistant", "content": result.content[:2000]})
                messages.append(
                    {
                        "role": "user",
                        "content": "工具 {} 不存在。请从工具目录中选择，或输出 finish。".format(tool_name),
                    }
                )
                continue

            if tool_name not in allowed_names:
                messages.append({"role": "assistant", "content": result.content[:2000]})
                messages.append(
                    {
                        "role": "user",
                        "content": "工具 {} 在当前模式或授权范围下不可用，请更换工具。".format(tool_name),
                    }
                )
                continue

            observation = self._execute_tool(spec, action.get("args") or {}, step)
            self.steps_used += 1
            self.scan.steps_used = self.steps_used

            messages.append({"role": "assistant", "content": result.content[:4000]})
            messages.append({"role": "user", "content": observation})
            if len(messages) > 24:
                messages = [messages[0], messages[1]] + messages[-10:]
            self.session.commit()

        self.scan.stopped_reason = "达到最大步骤数（{} 步）".format(max_steps)
        self._emit("warning", self.scan.stopped_reason, {})

    def _check_stop(self) -> str:
        if self.scan is None:
            return ""
        self.session.refresh(self.scan)
        if self.scan.status == SCAN_CANCELLED:
            return "用户取消了本次审查"
        if self.scan.status != SCAN_RUNNING or self.scan.worker_id != self.fence:
            return "任务已被取消或被新的执行接管"
        if time.monotonic() - self.started > settings.max_scan_seconds:
            return "超过执行时长上限"
        return ""

    def _initial_user_prompt(self, allowed: List[ToolSpec]) -> str:
        assert self.scan is not None
        if self.scan.mode == "web":
            target = self.scan.target_url or ""
            baseline = self._describe_web_baseline()
            mode_label = "网址只读检查（可在沙箱中运行扫描工具）"
        else:
            target = "上传源码版本 {}".format(self.scan.source_version_id)
            baseline = self._describe_source_baseline()
            mode_label = "源码静态审查"

        existing = self._existing_findings_brief()
        catalog = []
        for tool in allowed:
            args = ", ".join(
                "{}:{}{}".format(
                    arg.name,
                    arg.type,
                    "" if arg.required else "?",
                )
                for arg in tool.args
            )
            catalog.append(
                "- {}（{}）[{}] {} 参数({})".format(
                    tool.name, tool.display_name, tool.risk, tool.description, args or "无"
                )
            )
        return USER_PROMPT_TEMPLATE.format(
            mode_label=mode_label,
            target=target,
            objective=self.scan.objective or "默认：识别可被证实的安全问题",
            authorization=self.scan.authorization_note or "用户已确认拥有授权",
            steps_left=max(1, settings.max_scan_steps - self.steps_used),
            seconds_left=max(30, settings.max_scan_seconds - int(time.monotonic() - self.started)),
            baseline=baseline,
            existing=existing,
            tool_catalog="\n".join(catalog),
        )

    def _describe_web_baseline(self) -> str:
        snapshot = self.snapshot or {}
        headers = snapshot.get("headers") or {}
        interesting = {
            key: headers.get(key)
            for key in (
                "server",
                "x-powered-by",
                "content-security-policy",
                "strict-transport-security",
                "x-frame-options",
                "access-control-allow-origin",
                "set-cookie",
            )
            if headers.get(key)
        }
        lines = [
            "- 最终地址：{}".format(snapshot.get("final_url") or self.scan.target_url),
            "- 状态码：{}".format(snapshot.get("status_code")),
            "- 响应体字节：{}（{}）".format(
                snapshot.get("body_bytes"), "已截断" if snapshot.get("body_truncated") else "完整"
            ),
            "- 关键响应头：{}".format(json.dumps(interesting, ensure_ascii=False)[:1200]),
        ]
        tls = snapshot.get("tls") or {}
        if tls:
            lines.append("- TLS：{}".format(json.dumps({k: tls.get(k) for k in ("protocol", "self_signed", "not_after")}, ensure_ascii=False)))
        findings = self._existing_findings_brief(limit=20)
        lines.append("- 确定性检查结果：\n{}".format(findings))
        return "\n".join(lines)

    def _describe_source_baseline(self) -> str:
        languages = self.index.get("languages", {})
        files = self.index.get("files", [])
        sample = "\n".join("  - {} ({})".format(item["path"], item["size"]) for item in files[:40])
        dirs: Dict[str, int] = {}
        for item in files:
            top = item["path"].split("/")[0] if "/" in item["path"] else "."
            dirs[top] = dirs.get(top, 0) + 1
        return (
            "- 文件数：{}，跳过：{}\n- 语言分布：{}\n- 顶层目录：{}\n- 文件样例：\n{}".format(
                self.index.get("file_count", 0),
                self.index.get("skipped_count", 0),
                json.dumps(languages, ensure_ascii=False),
                json.dumps(dirs, ensure_ascii=False)[:600],
                sample or "  （空）",
            )
        )

    def _existing_findings_brief(self, limit: int = 12) -> str:
        rows = (
            self.session.query(Finding)
            .filter(Finding.scan_id == self.scan_id)
            .order_by(Finding.created_at)
            .limit(limit)
            .all()
        )
        if not rows:
            return "（暂无）"
        return "\n".join(
            "- [{}] {} @ {}".format(row.severity, row.title, row.location or "未知位置") for row in rows
        )

    # ------------------------------------------------------------------ tool execution
    def _log_terminal_output(
        self,
        step: int,
        tool: str,
        command: str,
        status: str,
        exit_code: Optional[int],
        duration_ms: Optional[int],
        stdout: str,
        stderr: str,
        note: str = "",
    ) -> None:
        """把 Agent 终端展示的命令、标准输出、标准错误与状态完整写入日志。"""
        status_label = TOOL_STATUS_LABELS.get(status, status)
        lines = [
            "终端输出：scan={} step={} tool={}".format(self.scan_id, step, tool),
            "$ {}".format(command or "builtin:{}".format(tool)),
            "状态={} ({}) 退出码={} 耗时={}".format(
                status_label,
                status,
                exit_code if exit_code is not None else "未记录",
                "{} ms".format(duration_ms) if duration_ms is not None else "未记录",
            ),
        ]
        if note:
            lines.append("说明={}".format(note))
        lines.append("[stdout]\n{}".format(stdout if stdout else "（空）"))
        lines.append("[stderr]\n{}".format(stderr if stderr else "（空）"))
        terminal_logger.info("\n".join(lines))

    def _execute_tool(self, spec: ToolSpec, raw_args: Dict[str, Any], step: int) -> str:
        try:
            args = validate_args(spec, raw_args)
        except (ToolArgError, TargetRejected) as exc:
            message = "参数校验失败：{}".format(exc)
            terminal_logger.warning(
                "终端调用失败：scan=%s step=%s tool=%s error=%s args=%s",
                self.scan_id,
                step,
                spec.name,
                message,
                json.dumps(raw_args, ensure_ascii=False)[:1000],
            )
            self._emit("warning", "{} · {}".format(spec.display_name, message), {})
            return "[{}] {}\n请修正参数后重试。".format(spec.name, message)

        if spec.builtin:
            started_at = utcnow()
            output = self._run_builtin(spec, args)
            self.tools_run.append(spec.name)
            duration_ms = int((utcnow() - started_at).total_seconds() * 1000)
            self.session.add(
                ScanStep(
                    scan_id=self.scan_id,
                    seq=step,
                    tool=spec.name,
                    args=args,
                    command="builtin:{}".format(spec.name),
                    status="completed",
                    exit_code=0,
                    output=output[: settings.tool_output_limit],
                    stderr="",
                    duration_ms=duration_ms,
                )
            )
            self.session.commit()
            self._log_terminal_output(
                step,
                spec.name,
                "builtin:{}".format(spec.name),
                "completed",
                0,
                duration_ms,
                output,
                "",
            )
            self._emit(
                "tool",
                "{} 完成".format(spec.display_name),
                {"tool": spec.name, "builtin": True, "excerpt": output[:600]},
            )
            return "[{} · 步骤 {}]\n{}".format(spec.name, step, _trim_observation(output))

        try:
            argv = build_argv(spec, args)
        except (ToolArgError, TargetRejected) as exc:
            terminal_logger.warning(
                "终端命令构建失败：scan=%s step=%s tool=%s error=%s args=%s",
                self.scan_id,
                step,
                spec.name,
                exc,
                json.dumps(args, ensure_ascii=False)[:1000],
            )
            return "[{}] 参数校验失败：{}".format(spec.name, exc)

        self._emit("tool", "运行 {}：{}".format(spec.display_name, " ".join(argv)[:240]), {"tool": spec.name, "argv": argv})
        result = sandbox.run(
            spec.name,
            spec.binary,
            argv,
            workdir=self.source_root if spec.source_only else None,
            timeout=spec.timeout,
            scan_key=self.scan_id,
        )
        status, detail = _classify_tool_result(spec.name, result)
        command_text = " ".join(result.command)
        record = ScanStep(
            scan_id=self.scan_id,
            seq=step,
            tool=spec.name,
            args=args,
            command=command_text,
            status=status,
            exit_code=result.exit_code,
            output=result.stdout[: settings.tool_output_limit],
            stderr=result.stderr[:8000],
            duration_ms=result.duration_ms,
        )
        self.session.add(record)
        self.session.commit()
        self.tools_run.append(spec.name)
        note_parts = list(dict.fromkeys(part for part in (detail, result.note) if part))
        self._log_terminal_output(
            step,
            spec.name,
            command_text,
            status,
            result.exit_code,
            result.duration_ms,
            result.stdout,
            result.stderr,
            "；".join(note_parts),
        )

        status_label = TOOL_STATUS_LABELS.get(status, status)
        summary = "状态 {} · 退出码 {} · 耗时 {} ms".format(
            status_label, result.exit_code if result.exit_code is not None else "未记录", result.duration_ms
        )
        if status == "completed":
            self._emit(
                "tool",
                "{}：{}".format(spec.display_name, summary),
                {"tool": spec.name, "status": status, "exit_code": result.exit_code, "duration_ms": result.duration_ms},
            )
        else:
            self._emit(
                "warning",
                "{} {}：{}".format(spec.display_name, status_label, detail),
                {"tool": spec.name, "status": status, "exit_code": result.exit_code},
            )
        body = (result.stdout or "").strip()
        if not body and result.stderr:
            body = result.stderr.strip()
        if not body:
            body = "（没有输出）"
        note = ""
        if status != "completed":
            note = "\n注意：本步骤未形成可判定结果（{}）。不得计为已完成，也不得据此排除风险。".format(detail)
        elif body == "（没有输出）":
            note = "\n注意：工具输出为空不代表目标安全。"
        return "[{} · 步骤 {} · {}]\n{}\n{}".format(
            spec.name,
            step,
            summary,
            _trim_observation(body),
            note,
        )

    def _run_builtin(self, spec: ToolSpec, args: Dict[str, Any]) -> str:
        if spec.name == "passive_web_audit":
            url = args.get("url") or self.scan.target_url or ""
            snapshot = web_audit.fetch_snapshot(url)
            self._store_snapshot(snapshot)
            findings = web_audit.audit_snapshot(snapshot)
            for item in findings:
                self._store_finding(item)
            titles = "、".join(item["title"] for item in findings[:8]) or "无"
            return "状态码 {}，记录 {} 条问题：{}".format(snapshot.get("status_code"), len(findings), titles)

        if spec.name == "source_grep":
            if self.source_root is None:
                return "源码尚未建立索引"
            matches = source_index.grep_source(
                self.source_root,
                args["pattern"],
                args.get("glob", ""),
                int(args.get("limit", 20)),
            )
            if not matches:
                return "未匹配到内容"
            return "\n".join("{}:{}: {}".format(m["path"], m["line"], m["text"]) for m in matches)

        if spec.name == "read_source_file":
            if self.source_root is None:
                return "源码尚未建立索引"
            try:
                data = source_index.read_file_slice(
                    self.source_root,
                    args["path"],
                    int(args.get("start", 1)),
                    int(args.get("end", 200)),
                )
            except source_index.SourceError as exc:
                return str(exc)
            lines = []
            for offset, line in enumerate(data["content"].splitlines(), start=data["line_start"]):
                lines.append("{:>5}| {}".format(offset, line))
            return "{}\n{}".format(
                "（文件较长，已截取 {} - {} 行）".format(data["line_start"], data["line_end"])
                if data["truncated"]
                else "",
                "\n".join(lines),
            )

        if spec.name == "list_source_files":
            files = self.index.get("files", [])
            prefix = str(args.get("prefix") or "")
            limit = max(1, min(int(args.get("limit", 100)), 300))
            matched = [item["path"] for item in files if item["path"].startswith(prefix)][:limit]
            return "\n".join(matched) if matched else "没有匹配的文件"

        if spec.name == "record_finding":
            evidence_raw = args.get("evidence") or "[]"
            evidence: Any = evidence_raw
            if isinstance(evidence_raw, str):
                try:
                    evidence = json.loads(evidence_raw)
                except ValueError:
                    evidence = [{"kind": "note", "snippet": evidence_raw}]
            if isinstance(evidence, dict):
                evidence = [evidence]
            finding, created = self._store_finding(
                {
                    "title": args["title"],
                    "severity": args["severity"],
                    "category": args.get("category", ""),
                    "summary": args["summary"],
                    "impact": args.get("impact", ""),
                    "remediation": args.get("remediation", ""),
                    "location": args.get("location", ""),
                    "evidence": evidence,
                    "confidence": 0.7,
                }
            )
            self._emit(
                "finding",
                "记录问题：{}".format(finding.title),
                {"finding_id": finding.id, "severity": finding.severity},
            )
            return "已登记：{}（{}）{}".format(
                finding.title, finding.severity, "" if created else "，与已有问题合并"
            )

        if spec.name == "finish_scan":
            self.finish_summary = str(args.get("summary") or "")
            return "已提交总结"

        return "未实现的内置工具"

    # ------------------------------------------------------------------ persistence
    def _store_snapshot(self, snapshot: Dict[str, Any]) -> None:
        self.snapshot = snapshot
        scan_dir = settings.artifact_dir / "scans" / self.scan_id
        scan_dir.mkdir(parents=True, exist_ok=True)
        try:
            with open(str(scan_dir / "snapshot.json"), "w", encoding="utf-8") as handle:
                json.dump(snapshot, handle, ensure_ascii=False)
        except OSError:
            pass
        meta = {key: snapshot.get(key) for key in ("requested_url", "final_url", "status_code", "fetched_at", "body_bytes", "body_truncated", "tls", "hops")}
        meta["headers"] = snapshot.get("headers") or {}
        self._commit_scan_fields(snapshot=meta)

    def _store_finding(self, data: Dict[str, Any]) -> Tuple[Finding, bool]:
        if not self._owned():
            raise ScanSuperseded()
        title = str(data.get("title") or "未命名问题").strip()[:280]
        severity = str(data.get("severity") or "medium").lower()
        if severity not in ("critical", "high", "medium", "low", "info"):
            severity = "medium"
        category = str(data.get("category") or "").strip()[:80]
        evidence_items = [normalize_evidence(item) for item in (data.get("evidence") or [])]
        if not evidence_items:
            evidence_items = [
                {
                    "kind": "note",
                    "snippet": str(data.get("summary") or "")[:1500],
                    "verified": False,
                    "note": "未提供可直接回查的证据",
                }
            ]
        location = str(data.get("location") or "").strip()
        if not location and evidence_items:
            location = render_evidence(evidence_items[0])
        fp = fingerprint(title, location, category)

        existing = (
            self.session.query(Finding)
            .filter(Finding.scan_id == self.scan_id, Finding.fingerprint == fp)
            .one_or_none()
        )
        if existing is not None:
            merged = {json.dumps(item, ensure_ascii=False) for item in (existing.evidence or [])}
            for item in evidence_items:
                key = json.dumps(item, ensure_ascii=False)
                if key not in merged:
                    existing.evidence = list(existing.evidence or []) + [item]
                    merged.add(key)
            self.session.commit()
            return existing, False

        findings: List[str] = [str(item) for item in (data.get("conditions") or []) if str(item).strip()]
        finding = Finding(
            scan_id=self.scan_id,
            project_id=self.scan.project_id,
            title=title,
            severity=severity,
            category=category,
            status=FINDING_OPEN,
            location=location[:500],
            summary=str(data.get("summary") or "")[:6000],
            impact=str(data.get("impact") or "")[:4000],
            conditions=findings,
            remediation=str(data.get("remediation") or "")[:4000],
            evidence=list(evidence_items),
            confidence=float(data.get("confidence") or 0.6),
            verified=False,
            fingerprint=fp,
        )
        self.session.add(finding)
        self.session.commit()
        return finding, True

    def _finalize(self, error: Optional[str]) -> None:
        if self.scan is None:
            return
        # 任务已被取消或被新执行接管时，不再写报告、状态或结论。
        if not self._owned(refresh=True):
            return
        scan = self.scan
        findings = self.session.query(Finding).filter(Finding.scan_id == self.scan_id).all()
        for finding in findings:
            verified_items = [
                verify_evidence(item, self.snapshot, self.source_root) for item in (finding.evidence or [])
            ]
            finding.evidence = verified_items
            finding.verified = any(item.get("verified") for item in verified_items)
            if not finding.location and verified_items:
                finding.location = render_evidence(verified_items[0])[:500]
        self.session.commit()

        coverage = self._coverage(findings)
        steps = (
            self.session.query(ScanStep)
            .filter(ScanStep.scan_id == self.scan_id)
            .order_by(ScanStep.seq)
            .all()
        )
        step_dicts = [
            {
                "seq": step.seq,
                "tool": step.tool,
                "status": step.status,
                "exit_code": step.exit_code,
                "duration_ms": step.duration_ms,
            }
            for step in steps
        ]
        scope_note = coverage.get("结论限制") or ""
        base_summary = self.finish_summary or scan.summary or ""
        if scope_note and scope_note not in base_summary:
            combined_summary = (base_summary + "\n\n" if base_summary else "") + scope_note
        else:
            combined_summary = base_summary
        scan.coverage = coverage
        scan.summary = combined_summary
        self.finish_summary = combined_summary
        if error:
            scan.error = error
            scan.stopped_reason = scan.stopped_reason or error
        report = render_report(scan, [_finding_dict(item) for item in findings], coverage, step_dicts)
        scan.report_md = report
        scan_dir = settings.artifact_dir / "scans" / self.scan_id
        scan_dir.mkdir(parents=True, exist_ok=True)
        try:
            with open(str(scan_dir / "report.md"), "w", encoding="utf-8") as handle:
                handle.write(report)
        except OSError:
            pass

        if scan.status == SCAN_CANCELLED:
            final_status = SCAN_CANCELLED
        elif error:
            final_status = SCAN_FAILED
        else:
            final_status = SCAN_COMPLETED
        final_stage = "已完成" if final_status == SCAN_COMPLETED else (
            "已取消" if final_status == SCAN_CANCELLED else "已停止"
        )
        try:
            self._commit_scan_fields(
                coverage=coverage,
                summary=self.finish_summary or scan.summary,
                error=scan.error or "",
                stopped_reason=scan.stopped_reason or "",
                report_md=report,
                status=final_status,
                stage=final_stage,
                progress=100,
                finished_at=utcnow(),
                lease_until=None,
            )
        except ScanSuperseded:
            return
        self._emit(
            "done",
            "审查结束：{} 条问题".format(len(findings)),
            {"status": final_status, "findings": len(findings)},
        )
        logger.info(
            "审查任务结束：scan=%s status=%s findings=%d steps=%d tokens_in=%d tokens_out=%d elapsed=%.1fs",
            self.scan_id,
            final_status,
            len(findings),
            self.steps_used,
            self.tokens_in,
            self.tokens_out,
            time.monotonic() - self.started,
        )

    def _coverage(self, findings: List[Finding]) -> Dict[str, Any]:
        verified = sum(1 for item in findings if item.verified)
        statuses = [
            row[0]
            for row in self.session.query(ScanStep.status)
            .filter(ScanStep.scan_id == self.scan_id)
            .all()
        ]
        completed = sum(1 for item in statuses if item in ("completed", "done", "success"))
        cancelled = sum(1 for item in statuses if item == "cancelled")
        indeterminate = sum(1 for item in statuses if item == "indeterminate")
        unfinished = sum(
            1
            for item in statuses
            if item
            in ("failed", "error", "timeout", "unavailable", "invalid_arguments", "rejected")
        )
        pending_check = max(0, len(statuses) - completed - cancelled - indeterminate - unfinished)
        if statuses and completed == 0:
            scope_note = "所有工具步骤均未形成明确完成结果，当前结果不足以判断是否存在问题。"
        elif unfinished or indeterminate or pending_check:
            scope_note = "部分工具步骤未完成或无法判定，结论仅覆盖明确完成的步骤。"
        else:
            scope_note = ""
        coverage: Dict[str, Any] = {
            "问题总数": len(findings),
            "已核验证据": verified,
            "待确认问题": len(findings) - verified,
            "工具调用": len(self.tools_run),
            "工具清单": sorted(set(self.tools_run))[:20],
            "步骤总数": len(statuses),
            "明确完成步骤": completed,
            "未完成步骤": unfinished,
            "取消步骤": cancelled,
            "无法判定步骤": indeterminate,
            "待核对步骤": pending_check,
        }
        if scope_note:
            coverage["结论限制"] = scope_note
        if self.scan and self.scan.mode == "web":
            snapshot = self.snapshot or {}
            coverage.update(
                {
                    "目标地址": snapshot.get("final_url") or (self.scan.target_url or ""),
                    "响应状态码": snapshot.get("status_code") or "",
                    "响应字节": snapshot.get("body_bytes") or 0,
                    "局限": ["只读取公开可见的页面内容", "未登录状态下的检查结果"],
                }
            )
        elif self.scan:
            coverage.update(
                {
                    "已索引文件": self.index.get("file_count", 0),
                    "跳过文件": self.index.get("skipped_count", 0),
                    "语言分布": self.index.get("languages", {}),
                    "局限": ["未执行上传项目中的脚本", "二进制与超大文件未参与审查"],
                }
            )
        return coverage

    # ------------------------------------------------------------------ utilities
    def _emit(self, kind: str, message: str, payload: Dict[str, Any]) -> None:
        # 每 2 秒校验一次所有权，避免取消之后的迟到事件继续写入；其余写入靠 _check_stop/_set_stage 拦截。
        now = time.monotonic()
        if kind != "done" and now - self._last_own_check >= 2.0:
            self._last_own_check = now
            if self.scan is not None and not self._owned(refresh=True):
                return
        # 用户取消/重试也在写同一任务的事件，自增 seq 可能撞唯一约束；冲突时重读最大序号再试。
        last_exc: Optional[Exception] = None
        for attempt in range(5):
            self.seq += 1
            self.session.add(
                ScanEvent(
                    scan_id=self.scan_id,
                    seq=self.seq,
                    kind=kind,
                    message=message[:2000],
                    payload=payload or {},
                )
            )
            if self.scan is not None:
                self.scan.lease_until = utcnow() + timedelta(seconds=settings.lease_seconds)
            try:
                self.session.commit()
                return
            except IntegrityError as exc:  # pragma: no cover - 依赖真实并发触发
                last_exc = exc
                self.session.rollback()
                max_seq = self.session.scalar(
                    select(func.max(ScanEvent.seq)).where(ScanEvent.scan_id == self.scan_id)
                )
                self.seq = int(max_seq or 0)
                time.sleep(0.02 * (attempt + 1))
        raise RuntimeError("写入审查事件失败（序号冲突）") from last_exc

    def _set_stage(self, stage: str, progress: int) -> None:
        self._commit_scan_fields(
            stage=stage,
            progress=max(0, min(99, progress)),
            lease_until=utcnow() + timedelta(seconds=settings.lease_seconds),
        )


def _trim_observation(text: str) -> str:
    limit = 6000
    if len(text) <= limit:
        return text
    return text[: limit - 1500] + "\n…（中间省略）…\n" + text[-1500:]


TOOL_STATUS_LABELS = {
    "completed": "已完成",
    "unavailable": "未启动/资源不可用",
    "invalid_arguments": "调用参数不兼容",
    "indeterminate": "无法判定",
    "failed": "执行失败",
    "timeout": "执行超时",
    "cancelled": "已取消",
    "pending": "待核对",
    "unknown": "待核对",
}


def _classify_tool_result(tool: str, result: Any) -> Tuple[str, str]:
    """根据退出码与原始输出归类步骤状态，避免将未完成步骤算作通过。"""
    combined = "{}\n{}".format(result.stderr or "", result.stdout or "").lower()
    if not result.available:
        return "unavailable", result.note or "工具不可用"
    if result.timed_out:
        return "timeout", result.note or "工具执行超时"
    if (
        result.exit_code == 127
        or "executable file not found in $path" in combined
        or "oci runtime create failed" in combined
    ):
        return "unavailable", "进程未启动：沙箱内缺少可执行程序或容器启动失败"
    if any(
        marker in combined
        for marker in (
            "no such option",
            "unrecognized arguments",
            "unknown flag",
            "flag provided but not defined",
            "invalid option",
        )
    ):
        return "invalid_arguments", "调用参数不兼容：工具拒绝了传入选项"
    if tool == "nuclei" and ("no templates provided for scan" in combined or "no templates" in combined):
        return "unavailable", "运行资源不可用：未找到可用模板"
    if tool == "gobuster_dir" and (
        "matches the provided options for non existing urls" in combined
        or "the server returns a status code that matches" in combined
    ):
        detail_line = next(
            (
                line.strip()
                for line in combined.splitlines()
                if "status code" in line or "length" in line
            ),
            "",
        )
        suffix = "（{}）".format(detail_line[:180]) if detail_line else ""
        return "indeterminate", "结果无法判定：随机不存在路径返回了相似响应{}".format(suffix)
    if result.exit_code not in (None, 0):
        return "failed", "执行失败：退出码 {}".format(result.exit_code)
    return "completed", ""


def _finding_dict(finding: Finding) -> Dict[str, Any]:
    return {
        "title": finding.title,
        "severity": finding.severity,
        "category": finding.category,
        "summary": finding.summary,
        "impact": finding.impact,
        "conditions": finding.conditions or [],
        "remediation": finding.remediation,
        "evidence": finding.evidence or [],
        "location": finding.location,
        "verified": finding.verified,
    }


def run_scan(scan_id: str, worker_id: str = "") -> None:
    ScanRunner(scan_id, worker_id).run()
