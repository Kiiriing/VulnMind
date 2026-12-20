from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List

SEVERITY_LABEL = {
    "critical": "严重",
    "high": "高危",
    "medium": "中危",
    "low": "低危",
    "info": "提示",
}
SEVERITY_ORDER = {"critical": 0, "high": 1, "medium": 2, "low": 3, "info": 4}


def sort_findings(findings: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return sorted(findings, key=lambda item: (SEVERITY_ORDER.get(item.get("severity", "info"), 9), item.get("title", "")))


def render_report(
    scan: Any,
    findings: List[Dict[str, Any]],
    coverage: Dict[str, Any],
    steps: List[Dict[str, Any]],
) -> str:
    lines: List[str] = []
    lines.append("# VulnHunter AI 安全审查报告")
    lines.append("")
    lines.append("- 审查编号：`{}`".format(scan.id))
    lines.append("- 模式：{}".format("网址检查" if scan.mode == "web" else "源码审查"))
    if scan.mode == "web":
        lines.append("- 目标：{}".format(scan.target_url or "-"))
    else:
        lines.append("- 源码版本：{}".format(scan.source_version_id or "-"))
    lines.append("- 任务目标：{}".format(scan.objective or "（未填写，使用默认检查项）"))
    lines.append("- 模型：{}".format(scan.model or "未使用模型"))
    lines.append("- 提示模板：{}".format(scan.prompt_version or "-"))
    lines.append("- 生成时间：{}".format(_fmt(datetime.utcnow())))
    lines.append("- 工具调用：{} 次".format(len(steps)))
    lines.append("")
    lines.append("## 结论摘要")
    lines.append("")
    if scan.summary:
        lines.append(scan.summary.strip())
    else:
        lines.append("本次审查未生成模型总结，以下内容仅包含已经核验的记录。")
    lines.append("")
    if scan.stopped_reason:
        lines.append("> 停止原因：{}".format(scan.stopped_reason))
        lines.append("")

    counts: Dict[str, int] = {}
    for item in findings:
        counts[item.get("severity", "info")] = counts.get(item.get("severity", "info"), 0) + 1
    lines.append("## 覆盖范围")
    lines.append("")
    lines.append("- 已发现问题：{} 条".format(len(findings)))
    for severity in ("critical", "high", "medium", "low", "info"):
        if counts.get(severity):
            lines.append("  - {}：{} 条".format(SEVERITY_LABEL[severity], counts[severity]))
    for key, value in coverage.items():
        if isinstance(value, (str, int, float)):
            lines.append("- {}：{}".format(key, value))
        elif isinstance(value, list) and value:
            lines.append("- {}：{}".format(key, "、".join(str(item) for item in value[:12])))
        elif isinstance(value, dict) and value:
            rendered = ", ".join("{} {}".format(k, v) for k, v in list(value.items())[:8])
            lines.append("- {}：{}".format(key, rendered))
    lines.append("")

    lines.append("## 问题清单")
    lines.append("")
    if not findings:
        completed_steps = coverage.get("明确完成步骤")
        if coverage.get("结论限制") and completed_steps == 0:
            lines.append("没有步骤形成可判定结果，当前结果不足以判断目标是否存在问题。")
        else:
            lines.append("在已完成检查的范围内未发现问题。这不代表目标不存在漏洞，请参考覆盖范围与局限说明。")
        lines.append("")
    else:
        lines.append("| # | 风险 | 问题 | 位置 | 证据核验 |")
        lines.append("| --- | --- | --- | --- | --- |")
        for index, item in enumerate(sort_findings(findings), start=1):
            lines.append(
                "| {} | {} | {} | {} | {} |".format(
                    index,
                    SEVERITY_LABEL.get(item.get("severity"), item.get("severity")),
                    _escape(item.get("title", "")),
                    _escape(item.get("location", "-")),
                    "已核验" if item.get("verified") else "待确认",
                )
            )
        lines.append("")

    lines.append("## 问题详情")
    lines.append("")
    for index, item in enumerate(sort_findings(findings), start=1):
        lines.append("### {}. [{}] {}".format(index, SEVERITY_LABEL.get(item.get("severity"), item.get("severity")), item.get("title")))
        lines.append("")
        if item.get("location"):
            lines.append("- 位置：{}".format(item["location"]))
        if item.get("category"):
            lines.append("- 分类：{}".format(item["category"]))
        if item.get("summary"):
            lines.append("- 观察事实：{}".format(item["summary"]))
        if item.get("impact"):
            lines.append("- 潜在影响：{}".format(item["impact"]))
        if item.get("conditions"):
            lines.append("- 待确认条件：")
            for condition in item["conditions"]:
                lines.append("  - {}".format(condition))
        if item.get("remediation"):
            lines.append("- 修复建议：{}".format(item["remediation"]))
        lines.append("- 证据：")
        for evidence in item.get("evidence", []):
            status = "已核验" if evidence.get("verified") else "待确认"
            location = evidence.get("path") or evidence.get("url") or ""
            if evidence.get("line_start"):
                location = "{}{}".format(location, "#L{}".format(evidence["line_start"]))
            lines.append("  - [{}] {}".format(status, location or "（无位置信息）"))
            snippet = (evidence.get("snippet") or "").strip()
            if snippet:
                for snippet_line in snippet.splitlines()[:6]:
                    lines.append("    ```")
                    lines.append("    " + snippet_line[:300])
                    lines.append("    ```")
            if evidence.get("note"):
                lines.append("    - {}".format(evidence["note"]))
        lines.append("")

    lines.append("## 工具执行记录")
    lines.append("")
    if not steps:
        lines.append("没有工具执行记录。")
    else:
        lines.append("| 步骤 | 工具 | 结果 | 耗时 |")
        lines.append("| --- | --- | --- | --- |")
        status_labels = {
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
        for step in steps:
            raw_status = step.get("status") or ""
            status_text = status_labels.get(raw_status, raw_status or "待核对")
            lines.append(
                "| {} | {} | {} | {} ms |".format(
                    step.get("seq", ""),
                    step.get("tool", ""),
                    status_text,
                    step.get("duration_ms", 0),
                )
            )
    lines.append("")
    lines.append("## 范围与局限")
    lines.append("")
    lines.append("- 本报告只覆盖快照与工具实际读取到的内容，不代表目标不存在其他问题。")
    lines.append("- 自动化结果需要人工确认影响范围；未经授权不得对目标执行破坏性验证。")
    lines.append("- 补丁生成后仍需在本地对原版与修复版运行同一项回归测试。")
    return "\n".join(lines)


def _fmt(value: datetime) -> str:
    return value.strftime("%Y-%m-%d %H:%M:%S UTC")


def _escape(text: str) -> str:
    return str(text or "").replace("|", "\\|").replace("\n", " ")
