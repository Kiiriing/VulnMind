"""add pet profiles and interactions

Revision ID: b7c8d9e0f1a2
Revises: a2b3c4d5e6f7
Create Date: 2026-12-19
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "b7c8d9e0f1a2"
down_revision = "a2b3c4d5e6f7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    existing = set(sa.inspect(bind).get_table_names())

    if "pet_profiles" not in existing:
        op.create_table(
            "pet_profiles",
            sa.Column("id", sa.String(length=32), primary_key=True),
            sa.Column("owner_id", sa.String(length=32), sa.ForeignKey("users.id"), nullable=False),
            sa.Column("nickname", sa.String(length=60), nullable=False, server_default="Pip"),
            sa.Column("speech_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("message_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("rest_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("roam_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("equipment", sa.JSON(), nullable=False),
            sa.Column("revision", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.UniqueConstraint("owner_id", name="uq_pet_profiles_owner"),
        )
        op.create_index("ix_pet_profiles_owner_id", "pet_profiles", ["owner_id"], unique=True)

    if "pet_interactions" not in existing:
        op.create_table(
            "pet_interactions",
            sa.Column("id", sa.String(length=32), primary_key=True),
            sa.Column("owner_id", sa.String(length=32), sa.ForeignKey("users.id"), nullable=False),
            sa.Column("event_id", sa.String(length=64), nullable=False),
            sa.Column("action", sa.String(length=12), nullable=False, server_default="pet"),
            sa.Column("reward_day", sa.String(length=10), nullable=False),
            sa.Column("base_delta", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("first_delta", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.UniqueConstraint("owner_id", "event_id", name="uq_pet_interactions_event"),
        )
        op.create_index("ix_pet_interactions_owner_id", "pet_interactions", ["owner_id"])
        op.create_index(
            "ix_pet_interactions_owner_day_action",
            "pet_interactions",
            ["owner_id", "reward_day", "action"],
        )


def downgrade() -> None:
    bind = op.get_bind()
    existing = set(sa.inspect(bind).get_table_names())
    if "pet_interactions" in existing:
        op.drop_table("pet_interactions")
    if "pet_profiles" in existing:
        op.drop_table("pet_profiles")
