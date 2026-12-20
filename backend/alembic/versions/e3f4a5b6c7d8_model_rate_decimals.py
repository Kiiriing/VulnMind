"""allow decimal model points rate

Revision ID: e3f4a5b6c7d8
Revises: b7c8d9e0f1a2
Create Date: 2026-12-19
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "e3f4a5b6c7d8"
down_revision = "b7c8d9e0f1a2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("platform_models") as batch_op:
        batch_op.alter_column(
            "points_per_1k",
            existing_type=sa.Integer(),
            type_=sa.Float(),
            existing_nullable=False,
            existing_server_default="1",
            server_default="1",
        )


def downgrade() -> None:
    with op.batch_alter_table("platform_models") as batch_op:
        batch_op.alter_column(
            "points_per_1k",
            existing_type=sa.Float(),
            type_=sa.Integer(),
            existing_nullable=False,
            existing_server_default="1",
            server_default="1",
            postgresql_using="points_per_1k::integer",
        )
