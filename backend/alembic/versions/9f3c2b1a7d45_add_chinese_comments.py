"""add chinese comments for all tables and columns

Revision ID: 9f3c2b1a7d45
Revises: fe0a8288d8e9
Create Date: 2026-11-23
"""
from __future__ import annotations

from alembic import op


revision = "9f3c2b1a7d45"
down_revision = "fe0a8288d8e9"
branch_labels = None
depends_on = None


# 表注释 + 列注释（中文）
COMMENTS = {
    "users": (
        "用户账号表",
        {
            "id": "主键，用户 ID",
            "email": "登录邮箱（全局唯一）",
            "name": "显示名称",
            "password_hash": "口令哈希（PBKDF2）",
            "created_at": "创建时间（UTC）",
        },
    ),
    "projects": (
        "项目表（工作空间）",
        {
            "id": "主键，项目 ID",
            "owner_id": "所属用户 ID",
            "name": "项目名称",
            "description": "项目描述",
            "created_at": "创建时间（UTC）",
            "updated_at": "更新时间（UTC）",
        },
    ),
    "source_versions": (
        "源码版本表（每次上传的 ZIP 快照）",
        {
            "id": "主键，源码版本 ID",
            "project_id": "所属项目 ID",
            "filename": "上传的压缩包文件名",
            "sha256": "压缩包 SHA-256 校验值",
            "size_bytes": "压缩包大小（字节）",
            "storage_path": "原始压缩包存储路径",
            "extracted_path": "解压后源码目录路径",
            "file_count": "索引到的文件数量",
            "total_bytes": "解压后源码总字节数",
            "skipped": "被跳过的文件及原因",
            "languages": "编程语言分布统计",
            "created_by": "上传用户 ID",
            "created_at": "创建时间（UTC）",
        },
    ),
    "scans": (
        "安全审查任务表",
        {
            "id": "主键，审查任务 ID",
            "project_id": "所属项目 ID",
            "source_version_id": "关联的源码版本 ID（源码审查时使用）",
            "mode": "审查模式：web 网页 / source 源码",
            "target_url": "目标网址（网页审查时使用）",
            "objective": "用户用自然语言描述的任务目标",
            "status": "任务状态：queued/running/completed/failed/cancelled",
            "stage": "当前阶段说明",
            "progress": "进度百分比（0-100）",
            "authorization_confirmed": "是否已确认获得目标授权",
            "authorization_note": "授权说明",
            "options": "运行选项（步数、超时、工具开关等）",
            "snapshot": "目标网页快照数据",
            "coverage": "审查覆盖范围统计",
            "report_md": "生成的 Markdown 安全报告",
            "summary": "审查结论摘要",
            "stopped_reason": "提前停止的原因",
            "error": "错误信息",
            "model": "执行时使用的模型名称",
            "prompt_version": "执行时使用的提示词版本",
            "steps_used": "已执行的 Agent 步数",
            "tokens_in": "消耗的输入 token 数",
            "tokens_out": "消耗的输出 token 数",
            "attempts": "执行尝试次数",
            "worker_id": "执行该任务的 Worker 标识",
            "lease_until": "任务租约到期时间（UTC）",
            "idempotency_key": "幂等键（防止重复创建任务）",
            "created_by": "创建用户 ID",
            "created_at": "创建时间（UTC）",
            "started_at": "开始执行时间（UTC）",
            "finished_at": "结束时间（UTC）",
        },
    ),
    "scan_events": (
        "审查事件表（SSE 时间线）",
        {
            "id": "主键，事件 ID",
            "scan_id": "所属审查任务 ID",
            "seq": "事件序号（任务内递增）",
            "kind": "事件类型",
            "message": "事件文本",
            "payload": "事件附加数据",
            "created_at": "创建时间（UTC）",
        },
    ),
    "scan_steps": (
        "工具执行记录表",
        {
            "id": "主键，执行记录 ID",
            "scan_id": "所属审查任务 ID",
            "seq": "执行序号",
            "tool": "工具名称",
            "args": "工具参数",
            "command": "实际执行的命令",
            "status": "执行状态",
            "exit_code": "退出码",
            "output": "标准输出（可能被截断）",
            "stderr": "标准错误（可能被截断）",
            "duration_ms": "执行耗时（毫秒）",
            "created_at": "创建时间（UTC）",
        },
    ),
    "findings": (
        "安全问题表",
        {
            "id": "主键，问题 ID",
            "scan_id": "来源审查任务 ID",
            "project_id": "所属项目 ID",
            "title": "问题标题",
            "severity": "严重级别：critical/high/medium/low/info",
            "category": "问题分类",
            "status": "处理状态：open/deferred/accepted",
            "location": "问题位置（网址或文件路径）",
            "summary": "问题说明",
            "impact": "影响说明",
            "conditions": "触发条件",
            "remediation": "修复建议",
            "evidence": "证据列表（含核验结果）",
            "confidence": "置信度（0-1）",
            "verified": "证据是否已回查核验",
            "fingerprint": "问题指纹（用于去重）",
            "decision_note": "处理备注",
            "created_at": "创建时间（UTC）",
            "updated_at": "更新时间（UTC）",
        },
    ),
    "source_matches": (
        "源码定位关联表（问题与源码位置）",
        {
            "id": "主键，关联 ID",
            "finding_id": "问题 ID",
            "source_version_id": "源码版本 ID",
            "path": "文件相对路径",
            "line_start": "起始行号",
            "line_end": "结束行号",
            "snippet": "命中的代码片段",
            "method": "定位方式：auto 自动 / manual 手动",
            "confidence": "匹配置信度（0-1）",
            "created_at": "创建时间（UTC）",
        },
    ),
    "patches": (
        "修复补丁版本表",
        {
            "id": "主键，补丁 ID",
            "finding_id": "对应问题 ID",
            "version_no": "版本号（同一问题从 1 递增）",
            "source_version_id": "补丁基于的源码版本 ID",
            "status": "补丁状态：draft/accepted/discarded/superseded",
            "summary": "修复说明",
            "reason": "修复理由",
            "diff_text": "统一差异文本（unified diff）",
            "files_changed": "变更文件列表",
            "patch_path": ".patch 文件存储路径",
            "package_path": "修复包 ZIP 存储路径",
            "apply_check": "独立应用校验结果：passed/failed/skipped",
            "apply_check_log": "独立应用校验日志",
            "verification_state": "本地验证状态：pending/passed/failed",
            "model": "生成补丁所用模型",
            "tokens_in": "消耗的输入 token 数",
            "tokens_out": "消耗的输出 token 数",
            "created_by": "创建用户 ID",
            "created_at": "创建时间（UTC）",
            "accepted_at": "接受时间（UTC）",
            "decided_by": "决策用户 ID",
            "decision_note": "决策备注",
        },
    ),
    "verifications": (
        "补丁本地验证记录表",
        {
            "id": "主键，验证记录 ID",
            "patch_id": "补丁 ID",
            "finding_id": "问题 ID",
            "test_name": "测试用例名称",
            "base_result": "修复前测试结果",
            "patched_result": "修复后测试结果",
            "environment": "验证环境",
            "tester": "验证人",
            "log_excerpt": "日志摘录",
            "created_at": "创建时间（UTC）",
        },
    ),
    "provider_settings": (
        "模型服务配置表",
        {
            "id": "主键，配置 ID",
            "owner_id": "所属用户 ID（每用户一条）",
            "provider": "模型服务商",
            "base_url": "接口地址（OpenAI 兼容）",
            "model": "模型名称",
            "api_key_enc": "加密后的 API Key",
            "temperature": "采样温度",
            "max_tokens": "最大输出 token 数",
            "timeout_seconds": "请求超时秒数",
            "enable_exploitation": "是否允许使用利用类工具",
            "updated_at": "更新时间（UTC）",
        },
    ),
    "audit_logs": (
        "审计日志表",
        {
            "id": "主键，日志 ID",
            "actor_id": "操作者用户 ID",
            "action": "操作动作",
            "target": "操作对象标识",
            "detail": "操作详情",
            "created_at": "创建时间（UTC）",
        },
    ),
    "alembic_version": (
        "数据库迁移版本表（Alembic 自动维护）",
        {
            "version_num": "当前迁移版本号",
        },
    ),
}


def _literal(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def upgrade() -> None:
    # SQLite 不支持 COMMENT ON 语法，注释仅用于 PostgreSQL。
    if op.get_bind().dialect.name != "postgresql":
        return
    for table, (table_comment, columns) in COMMENTS.items():
        op.execute('COMMENT ON TABLE "{}" IS {}'.format(table, _literal(table_comment)))
        for column, comment in columns.items():
            op.execute(
                'COMMENT ON COLUMN "{}"."{}" IS {}'.format(table, column, _literal(comment))
            )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    for table, (_, columns) in COMMENTS.items():
        op.execute('COMMENT ON TABLE "{}" IS NULL'.format(table))
        for column in columns:
            op.execute('COMMENT ON COLUMN "{}"."{}" IS NULL'.format(table, column))
