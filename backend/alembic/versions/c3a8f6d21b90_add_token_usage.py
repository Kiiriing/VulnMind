"""add token usage ledger table

Revision ID: c3a8f6d21b90
Revises: 9f3c2b1a7d45
Create Date: 2026-11-24
"""
from __future__ import annotations

import uuid

import sqlalchemy as sa
from alembic import op

revision = "c3a8f6d21b90"
down_revision = "9f3c2b1a7d45"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "token_usage",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column("owner_id", sa.String(length=32), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("scan_id", sa.String(length=32), nullable=True),
        sa.Column("kind", sa.String(length=20), nullable=False, server_default="scan"),
        sa.Column("model", sa.String(length=200), nullable=False, server_default=""),
        sa.Column("note", sa.String(length=300), nullable=False, server_default=""),
        sa.Column("tokens_in", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("tokens_out", sa.Integer(), nullable=False, server_default="0"),
        sa.Column(
            "created_at",
            sa.DateTime(),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
    )
    op.create_index("ix_token_usage_owner_id", "token_usage", ["owner_id"])
    op.create_index("ix_token_usage_scan_id", "token_usage", ["scan_id"])
    op.create_index("ix_token_usage_created_at", "token_usage", ["created_at"])
    op.create_index("ix_token_usage_owner_created", "token_usage", ["owner_id", "created_at"])

    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("COMMENT ON TABLE token_usage IS '模型 Token 消耗明细表（每次调用一条）'")
        for column, comment in {
            "id": "主键，记录 ID",
            "owner_id": "所属用户 ID",
            "scan_id": "关联审查任务 ID（补丁记录可为空）",
            "kind": "消耗来源：scan 审查 / patch 补丁生成",
            "model": "模型名称",
            "note": "使用记录说明",
            "tokens_in": "消耗的输入 token 数",
            "tokens_out": "消耗的输出 token 数",
            "created_at": "创建时间（UTC）",
        }.items():
            op.execute(
                'COMMENT ON COLUMN "token_usage"."{}" IS {}'.format(
                    column, "'" + comment.replace("'", "''") + "'"
                )
            )

    _backfill_history(bind)


def _backfill_history(bind: sa.engine.Connection) -> None:
    """把历史 scans / patches 的汇总 token 回填成明细，避免新页面首次打开全为 0。"""
    insert_sql = sa.text(
        """
        INSERT INTO token_usage
            (id, owner_id, scan_id, kind, model, note, tokens_in, tokens_out, created_at)
        VALUES
            (:id, :owner_id, :scan_id, :kind, :model, :note, :tokens_in, :tokens_out, :created_at)
        """
    )

    scans = bind.execute(
        sa.text(
            """
            SELECT s.id AS scan_id,
                   COALESCE(NULLIF(s.created_by, ''), p.owner_id) AS owner_id,
                   s.model AS model,
                   s.target_url AS target_url,
                   s.tokens_in AS tokens_in,
                   s.tokens_out AS tokens_out,
                   COALESCE(s.finished_at, s.started_at, s.created_at) AS happened_at
            FROM scans s
            JOIN projects p ON p.id = s.project_id
            WHERE s.tokens_in + s.tokens_out > 0
            """
        )
    ).fetchall()
    for row in scans:
        if not row.owner_id:
            continue
        target = (row.target_url or "源码审查").strip()
        bind.execute(
            insert_sql,
            {
                "id": uuid.uuid4().hex,
                "owner_id": row.owner_id,
                "scan_id": row.scan_id,
                "kind": "scan",
                "model": (row.model or "")[:200],
                "note": ("自主安全审查 · " + target)[:300],
                "tokens_in": int(row.tokens_in or 0),
                "tokens_out": int(row.tokens_out or 0),
                "created_at": row.happened_at,
            },
        )

    patches = bind.execute(
        sa.text(
            """
            SELECT pt.model AS model,
                   pt.tokens_in AS tokens_in,
                   pt.tokens_out AS tokens_out,
                   pt.created_at AS happened_at,
                   f.scan_id AS scan_id,
                   f.title AS title,
                   COALESCE(NULLIF(pt.created_by, ''), p.owner_id) AS owner_id
            FROM patches pt
            JOIN findings f ON f.id = pt.finding_id
            JOIN projects p ON p.id = f.project_id
            WHERE pt.tokens_in + pt.tokens_out > 0
            """
        )
    ).fetchall()
    for row in patches:
        if not row.owner_id:
            continue
        bind.execute(
            insert_sql,
            {
                "id": uuid.uuid4().hex,
                "owner_id": row.owner_id,
                "scan_id": row.scan_id,
                "kind": "patch",
                "model": (row.model or "")[:200],
                "note": ("补丁生成 · " + (row.title or "")).strip()[:300],
                "tokens_in": int(row.tokens_in or 0),
                "tokens_out": int(row.tokens_out or 0),
                "created_at": row.happened_at,
            },
        )


def downgrade() -> None:
    op.drop_index("ix_token_usage_owner_created", table_name="token_usage")
    op.drop_index("ix_token_usage_created_at", table_name="token_usage")
    op.drop_index("ix_token_usage_scan_id", table_name="token_usage")
    op.drop_index("ix_token_usage_owner_id", table_name="token_usage")
    op.drop_table("token_usage")
