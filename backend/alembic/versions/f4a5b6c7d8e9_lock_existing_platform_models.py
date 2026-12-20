"""lock existing platform models

Revision ID: f4a5b6c7d8e9
Revises: e3f4a5b6c7d8
Create Date: 2026-12-19
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "f4a5b6c7d8e9"
down_revision = "e3f4a5b6c7d8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 应用启动时 init_db 的补列逻辑可能已加过 is_locked，这里按列存在性跳过。
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("platform_models")}
    if "is_locked" not in columns:
        with op.batch_alter_table("platform_models") as batch_op:
            batch_op.add_column(
                sa.Column(
                    "is_locked",
                    sa.Boolean(),
                    nullable=False,
                    server_default=sa.false(),
                )
            )
    # 迁移前已经配置好的内置模型全部锁定，后续新增模型仍可编辑与删除。
    op.execute("UPDATE platform_models SET is_locked = true")


def downgrade() -> None:
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("platform_models")}
    if "is_locked" in columns:
        with op.batch_alter_table("platform_models") as batch_op:
            batch_op.drop_column("is_locked")
