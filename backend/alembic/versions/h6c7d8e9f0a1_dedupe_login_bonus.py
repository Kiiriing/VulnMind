"""dedupe repeated login bonus rewards

Revision ID: h6c7d8e9f0a1
Revises: g5b6c7d8e9f0
Create Date: 2026-12-21
"""

from __future__ import annotations

from collections import defaultdict

import sqlalchemy as sa
from alembic import op

revision = "h6c7d8e9f0a1"
down_revision = "g5b6c7d8e9f0"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """登录奖励改为每用户一次后，清理历史上重复发放的流水、批次并扣回余额。"""
    bind = op.get_bind()
    tables = set(sa.inspect(bind).get_table_names())
    if not {"points_ledger", "points_grants", "points_accounts"} <= tables:
        return

    ledger = sa.table(
        "points_ledger",
        sa.column("id", sa.String),
        sa.column("owner_id", sa.String),
        sa.column("reason", sa.String),
        sa.column("ref_id", sa.String),
        sa.column("created_at", sa.DateTime),
    )
    grants = sa.table(
        "points_grants",
        sa.column("id", sa.String),
        sa.column("owner_id", sa.String),
        sa.column("reason", sa.String),
        sa.column("remaining", sa.Integer),
        sa.column("ref_id", sa.String),
        sa.column("granted_at", sa.DateTime),
    )
    accounts = sa.table(
        "points_accounts",
        sa.column("owner_id", sa.String),
        sa.column("balance", sa.Integer),
    )

    ledger_rows = (
        bind.execute(
            sa.select(ledger.c.id, ledger.c.owner_id, ledger.c.ref_id, ledger.c.created_at)
            .where(ledger.c.reason == "login_bonus")
            .order_by(ledger.c.owner_id, ledger.c.created_at.asc(), ledger.c.id.asc())
        )
        .mappings()
        .all()
    )
    grant_rows = (
        bind.execute(
            sa.select(
                grants.c.id,
                grants.c.owner_id,
                grants.c.remaining,
                grants.c.ref_id,
                grants.c.granted_at,
            )
            .where(grants.c.reason == "login_bonus")
            .order_by(grants.c.owner_id, grants.c.granted_at.asc(), grants.c.id.asc())
        )
        .mappings()
        .all()
    )

    ledger_by_owner: dict[str, list[dict]] = defaultdict(list)
    for row in ledger_rows:
        ledger_by_owner[row["owner_id"]].append(dict(row))
    grants_by_owner: dict[str, list[dict]] = defaultdict(list)
    for row in grant_rows:
        grants_by_owner[row["owner_id"]].append(dict(row))

    owners = set(ledger_by_owner) | set(grants_by_owner)
    for owner_id in owners:
        owned_ledgers = ledger_by_owner.get(owner_id, [])
        owned_grants = grants_by_owner.get(owner_id, [])
        if len(owned_ledgers) <= 1 and len(owned_grants) <= 1:
            continue

        keep_ref = owned_ledgers[0]["ref_id"] if owned_ledgers else None
        keep_grant = None
        if owned_grants:
            keep_grant = next((g for g in owned_grants if keep_ref and g["ref_id"] == keep_ref), owned_grants[0])
        extra_ledger_ids = [row["id"] for row in owned_ledgers[1:]]
        extra_grants = [row for row in owned_grants if keep_grant is None or row["id"] != keep_grant["id"]]

        if extra_ledger_ids:
            bind.execute(ledger.delete().where(ledger.c.id.in_(extra_ledger_ids)))
        if extra_grants:
            bind.execute(
                grants.delete().where(grants.c.id.in_([row["id"] for row in extra_grants]))
            )
            clawback = sum(max(0, int(row["remaining"] or 0)) for row in extra_grants)
            if clawback > 0:
                balance = bind.execute(
                    sa.select(accounts.c.balance).where(accounts.c.owner_id == owner_id)
                ).scalar()
                if balance is not None:
                    bind.execute(
                        accounts.update()
                        .where(accounts.c.owner_id == owner_id)
                        .values(balance=max(0, int(balance) - clawback))
                    )


def downgrade() -> None:
    # 重复发放属于缺陷数据，不做恢复。
    pass
