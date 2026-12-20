"""add points grants with expiry and backfill existing ledger

Revision ID: f1a2b3c4d5e6
Revises: d4e9a7b2c6f1
Create Date: 2026-12-19
"""
from __future__ import annotations

import calendar
from datetime import datetime
from uuid import uuid4

import sqlalchemy as sa
from alembic import op

revision = "f1a2b3c4d5e6"
down_revision = "d4e9a7b2c6f1"
branch_labels = None
depends_on = None

EXPIRING_REASONS = {"signup_bonus", "checkin"}
GRANT_REASONS = {"signup_bonus", "checkin", "login_bonus"}


def _add_one_month(value: datetime) -> datetime:
    year = value.year + (1 if value.month == 12 else 0)
    month = 1 if value.month == 12 else value.month + 1
    day = min(value.day, calendar.monthrange(year, month)[1])
    return value.replace(year=year, month=month, day=day)


def upgrade() -> None:
    bind = op.get_bind()
    existing_tables = set(sa.inspect(bind).get_table_names())
    if "points_grants" not in existing_tables:
        op.create_table(
            "points_grants",
            sa.Column("id", sa.String(length=32), primary_key=True),
            sa.Column("owner_id", sa.String(length=32), sa.ForeignKey("users.id"), nullable=False),
            sa.Column("reason", sa.String(length=30), nullable=False, server_default="checkin"),
            sa.Column("amount", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("remaining", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("ref_id", sa.String(length=120), nullable=True),
            sa.Column("note", sa.String(length=300), nullable=False, server_default=""),
            sa.Column("granted_at", sa.DateTime(), nullable=False),
            sa.Column("expires_at", sa.DateTime(), nullable=True),
            sa.Column("expired_at", sa.DateTime(), nullable=True),
            sa.UniqueConstraint("owner_id", "ref_id", name="uq_points_grants_ref"),
        )
        op.create_index("ix_points_grants_owner_id", "points_grants", ["owner_id"])
        op.create_index("ix_points_grants_granted_at", "points_grants", ["granted_at"])
        op.create_index(
            "ix_points_grants_owner_expires", "points_grants", ["owner_id", "expires_at"]
        )
        if bind.dialect.name == "postgresql":
            op.execute(
                "COMMENT ON TABLE \"points_grants\" IS "
                "'积分发放批次表（记录来源、到账与过期时间及剩余积分）'"
            )

    # 回填已有积分流水为发放批次，保证历史余额也能展示获取明细并参与过期扣除。
    already = int(bind.execute(sa.text("SELECT COUNT(*) FROM points_grants")).scalar() or 0)
    if already > 0:
        return

    accounts = sa.table(
        "points_accounts",
        sa.column("owner_id", sa.String),
        sa.column("balance", sa.Integer),
    )
    ledger = sa.table(
        "points_ledger",
        sa.column("id", sa.String),
        sa.column("owner_id", sa.String),
        sa.column("delta", sa.Integer),
        sa.column("reason", sa.String),
        sa.column("ref_id", sa.String),
        sa.column("note", sa.String),
        sa.column("created_at", sa.DateTime),
    )
    grants_table = sa.table(
        "points_grants",
        sa.column("id", sa.String),
        sa.column("owner_id", sa.String),
        sa.column("reason", sa.String),
        sa.column("amount", sa.Integer),
        sa.column("remaining", sa.Integer),
        sa.column("ref_id", sa.String),
        sa.column("note", sa.String),
        sa.column("granted_at", sa.DateTime),
        sa.column("expires_at", sa.DateTime),
        sa.column("expired_at", sa.DateTime),
    )

    account_rows = bind.execute(sa.select(accounts)).mappings().all()
    ledger_rows = (
        bind.execute(
            sa.select(ledger).order_by(
                ledger.c.owner_id, ledger.c.created_at.asc(), ledger.c.id.asc()
            )
        )
        .mappings()
        .all()
    )
    ledger_by_owner: dict[str, list[dict]] = {}
    for row in ledger_rows:
        ledger_by_owner.setdefault(row["owner_id"], []).append(dict(row))

    def consume(grants: list[dict], amount: int) -> None:
        left = int(amount)
        if left <= 0:
            return
        ordered = sorted(
            [g for g in grants if g["remaining"] > 0],
            key=lambda g: (
                1 if g["expires_at"] is None else 0,
                g["expires_at"] or datetime.max,
                g["granted_at"],
                g["id"],
            ),
        )
        for grant in ordered:
            if left <= 0:
                break
            take = min(grant["remaining"], left)
            grant["remaining"] -= take
            left -= take

    pending: list[dict] = []
    for account in account_rows:
        owner_id = account["owner_id"]
        balance = max(0, int(account["balance"] or 0))
        grants: list[dict] = []
        for row in ledger_by_owner.get(owner_id, []):
            delta = int(row["delta"] or 0)
            reason = row["reason"] or ""
            created_at = row["created_at"] or datetime.utcnow()
            if delta > 0 and reason in GRANT_REASONS:
                grants.append(
                    {
                        "id": uuid4().hex,
                        "owner_id": owner_id,
                        "reason": reason,
                        "amount": delta,
                        "remaining": delta,
                        "ref_id": row["ref_id"],
                        "note": row["note"] or "",
                        "granted_at": created_at,
                        "expires_at": _add_one_month(created_at)
                        if reason in EXPIRING_REASONS
                        else None,
                        "expired_at": None,
                    }
                )
            elif delta < 0:
                consume(grants, -delta)

        total_remaining = sum(int(g["remaining"] or 0) for g in grants)
        diff = balance - total_remaining
        if diff > 0:
            now = datetime.utcnow()
            grants.append(
                {
                    "id": uuid4().hex,
                    "owner_id": owner_id,
                    "reason": "legacy_balance",
                    "amount": diff,
                    "remaining": diff,
                    "ref_id": f"legacy:{owner_id}",
                    "note": "历史积分余额",
                    "granted_at": now,
                    "expires_at": None,
                    "expired_at": None,
                }
            )
        elif diff < 0:
            # 历史数据存在无法对应的负向变动时，按先到期先扣减收敛到当前余额。
            consume(grants, -diff)
        pending.extend(grants)

    if pending:
        bind.execute(grants_table.insert(), pending)


def downgrade() -> None:
    op.drop_index("ix_points_grants_owner_expires", table_name="points_grants")
    op.drop_index("ix_points_grants_granted_at", table_name="points_grants")
    op.drop_index("ix_points_grants_owner_id", table_name="points_grants")
    op.drop_table("points_grants")
