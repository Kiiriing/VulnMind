"""link finding to source version

Revision ID: a7d41e9c52f0
Revises: c3a8f6d21b90
Create Date: 2026-11-25
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "a7d41e9c52f0"
down_revision = "c3a8f6d21b90"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "findings", sa.Column("source_version_id", sa.String(length=32), nullable=True)
    )
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute(
            "COMMENT ON COLUMN \"findings\".\"source_version_id\" IS "
            "'关联的源码版本 ID（仅关联版本、未定位到具体文件时使用）'"
        )


def downgrade() -> None:
    op.drop_column("findings", "source_version_id")
