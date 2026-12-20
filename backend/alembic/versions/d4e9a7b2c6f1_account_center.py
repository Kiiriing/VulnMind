"""account center: preferences, points, platform models, announcements, feedback

Revision ID: d4e9a7b2c6f1
Revises: a7d41e9c52f0
Create Date: 2026-12-18 21:30:00.000000
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "d4e9a7b2c6f1"
down_revision = "a7d41e9c52f0"
branch_labels = None
depends_on = None


def _existing_tables() -> set:
    bind = op.get_bind()
    return set(sa.inspect(bind).get_table_names())


def upgrade() -> None:
    existing = _existing_tables()

    if "user_preferences" not in existing:
        op.create_table(
            "user_preferences",
            sa.Column("id", sa.String(length=32), nullable=False),
            sa.Column("owner_id", sa.String(length=32), nullable=False),
            sa.Column("language", sa.String(length=10), nullable=False, server_default="zh"),
            sa.Column("theme", sa.String(length=10), nullable=False, server_default=""),
            sa.Column("pet_visible", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("pet_interactive", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("reduce_motion", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("restore_last_page", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("notify_system", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("notify_feedback", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("member_tier", sa.String(length=10), nullable=False, server_default="free"),
            sa.Column("model_source", sa.String(length=20), nullable=False, server_default=""),
            sa.Column("builtin_model_id", sa.String(length=32), nullable=True),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["owner_id"], ["users.id"]),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index(
            "ix_user_preferences_owner_id", "user_preferences", ["owner_id"], unique=True
        )

    if "points_accounts" not in existing:
        op.create_table(
            "points_accounts",
            sa.Column("id", sa.String(length=32), nullable=False),
            sa.Column("owner_id", sa.String(length=32), nullable=False),
            sa.Column("balance", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["owner_id"], ["users.id"]),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index(
            "ix_points_accounts_owner_id", "points_accounts", ["owner_id"], unique=True
        )

    if "points_ledger" not in existing:
        op.create_table(
            "points_ledger",
            sa.Column("id", sa.String(length=32), nullable=False),
            sa.Column("owner_id", sa.String(length=32), nullable=False),
            sa.Column("delta", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("balance_after", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("reason", sa.String(length=30), nullable=False, server_default="builtin_usage"),
            sa.Column("ref_id", sa.String(length=120), nullable=True),
            sa.Column("model", sa.String(length=200), nullable=False, server_default=""),
            sa.Column("note", sa.String(length=300), nullable=False, server_default=""),
            sa.Column("tokens_in", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("tokens_out", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["owner_id"], ["users.id"]),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("owner_id", "ref_id", name="uq_points_ledger_ref"),
        )
        op.create_index("ix_points_ledger_owner_id", "points_ledger", ["owner_id"])
        op.create_index("ix_points_ledger_created_at", "points_ledger", ["created_at"])
        op.create_index(
            "ix_points_ledger_owner_created", "points_ledger", ["owner_id", "created_at"]
        )

    if "check_ins" not in existing:
        op.create_table(
            "check_ins",
            sa.Column("id", sa.String(length=32), nullable=False),
            sa.Column("owner_id", sa.String(length=32), nullable=False),
            sa.Column("checkin_date", sa.String(length=10), nullable=False),
            sa.Column("points", sa.Integer(), nullable=False, server_default="10"),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["owner_id"], ["users.id"]),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("owner_id", "checkin_date", name="uq_checkin_owner_date"),
        )
        op.create_index("ix_check_ins_owner_id", "check_ins", ["owner_id"])

    if "platform_models" not in existing:
        op.create_table(
            "platform_models",
            sa.Column("id", sa.String(length=32), nullable=False),
            sa.Column("display_name", sa.String(length=120), nullable=False),
            sa.Column("model_id", sa.String(length=200), nullable=False),
            sa.Column("base_url", sa.String(length=500), nullable=False, server_default="https://api.openai.com/v1"),
            sa.Column("api_key_enc", sa.Text(), nullable=True),
            sa.Column("min_tier", sa.String(length=10), nullable=False, server_default="free"),
            sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("description", sa.Text(), nullable=False, server_default=""),
            sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.PrimaryKeyConstraint("id"),
        )

    if "announcements" not in existing:
        op.create_table(
            "announcements",
            sa.Column("id", sa.String(length=32), nullable=False),
            sa.Column("title", sa.String(length=200), nullable=False),
            sa.Column("body", sa.Text(), nullable=False, server_default=""),
            sa.Column("status", sa.String(length=20), nullable=False, server_default="draft"),
            sa.Column("created_by", sa.String(length=32), nullable=False, server_default=""),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.Column("published_at", sa.DateTime(), nullable=True),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_announcements_status", "announcements", ["status"])

    if "announcement_reads" not in existing:
        op.create_table(
            "announcement_reads",
            sa.Column("id", sa.String(length=32), nullable=False),
            sa.Column("announcement_id", sa.String(length=32), nullable=False),
            sa.Column("owner_id", sa.String(length=32), nullable=False),
            sa.Column("read_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["announcement_id"], ["announcements.id"]),
            sa.ForeignKeyConstraint(["owner_id"], ["users.id"]),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("announcement_id", "owner_id", name="uq_announcement_read"),
        )
        op.create_index(
            "ix_announcement_reads_announcement_id", "announcement_reads", ["announcement_id"]
        )
        op.create_index("ix_announcement_reads_owner_id", "announcement_reads", ["owner_id"])

    if "feedbacks" not in existing:
        op.create_table(
            "feedbacks",
            sa.Column("id", sa.String(length=32), nullable=False),
            sa.Column("owner_id", sa.String(length=32), nullable=False),
            sa.Column("kind", sa.String(length=30), nullable=False, server_default="bug"),
            sa.Column("title", sa.String(length=200), nullable=False),
            sa.Column("body", sa.Text(), nullable=False, server_default=""),
            sa.Column("page_path", sa.String(length=300), nullable=False, server_default=""),
            sa.Column("status", sa.String(length=20), nullable=False, server_default="pending"),
            sa.Column("owner_unread", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["owner_id"], ["users.id"]),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_feedbacks_owner_id", "feedbacks", ["owner_id"])
        op.create_index("ix_feedbacks_status", "feedbacks", ["status"])

    if "feedback_replies" not in existing:
        op.create_table(
            "feedback_replies",
            sa.Column("id", sa.String(length=32), nullable=False),
            sa.Column("feedback_id", sa.String(length=32), nullable=False),
            sa.Column("author_id", sa.String(length=32), nullable=False, server_default=""),
            sa.Column("author_role", sa.String(length=10), nullable=False, server_default="admin"),
            sa.Column("body", sa.Text(), nullable=False, server_default=""),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["feedback_id"], ["feedbacks.id"]),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_feedback_replies_feedback_id", "feedback_replies", ["feedback_id"])


def downgrade() -> None:
    existing = _existing_tables()
    for table in (
        "feedback_replies",
        "feedbacks",
        "announcement_reads",
        "announcements",
        "platform_models",
        "check_ins",
        "points_ledger",
        "points_accounts",
        "user_preferences",
    ):
        if table in existing:
            op.drop_table(table)
