"""remove login bonus and normalize signup bonus to 75

Revision ID: i7d8e9f0a1b2
Revises: h6c7d8e9f0a1
Create Date: 2026-12-21
"""

from __future__ import annotations

from collections import defaultdict

import sqlalchemy as sa
from alembic import op

revision = "i7d8e9f0a1b2"
down_revision = "h6c7d8e9f0a1"
branch_labels = None
depends_on = None

SIGNUP_BONUS = 75


def upgrade() -> None:
    """删除登录奖励的全部流水与批次，并把历史注册赠送统一收敛为 75 积分。"""
    bind = op.get_bind()
    tables = set(sa.inspect(bind).get_table_names())
    if not {"points_ledger", "points_grants", "points_accounts"} <= tables:
        return

    ledger = sa.table(
        "points_ledger",
        sa.column("id", sa.String),
        sa.column("owner_id", sa.String),
        sa.column("reason", sa.String),
    )
    grants = sa.table(
        "points_grants",
        sa.column("id", sa.String),
        sa.column("owner_id", sa.String),
        sa.column("reason", sa.String),
        sa.column("amount", sa.Integer),
        sa.column("remaining", sa.Integer),
    )
    accounts = sa.table(
        "points_accounts",
        sa.column("owner_id", sa.String),
        sa.column("balance", sa.Integer),
    )

    # 1) 删除登录奖励及其未使用额度
    login_grants = (
        bind.execute(
            sa.select(grants.c.id, grants.c.owner_id, grants.c.remaining).where(
                grants.c.reason == "login_bonus"
            )
        )
        .mappings()
        .all()
    )
    clawback: dict[str, int] = defaultdict(int)
    for row in login_grants:
        clawback[row["owner_id"]] += max(0, int(row["remaining"] or 0))
    if login_grants:
        bind.execute(grants.delete().where(grants.c.reason == "login_bonus"))
    bind.execute(ledger.delete().where(ledger.c.reason == "login_bonus"))

    # 2) 历史注册赠送（原 200）统一调整为 75，按已消耗金额收敛剩余额度
    signup_grants = (
        bind.execute(
            sa.select(
                grants.c.id,
                grants.c.owner_id,
                grants.c.amount,
                grants.c.remaining,
            ).where(grants.c.reason == "signup_bonus")
        )
        .mappings()
        .all()
    )
    for row in signup_grants:
        amount = max(0, int(row["amount"] or 0))
        remaining = max(0, int(row["remaining"] or 0))
        if amount <= SIGNUP_BONUS and remaining <= SIGNUP_BONUS:
            continue
        consumed = max(0, amount - remaining)
        new_remaining = max(0, SIGNUP_BONUS - consumed)
        excess = max(0, remaining - new_remaining)
        bind.execute(
            grants.update()
            .where(grants.c.id == row["id"])
            .values(amount=min(amount, SIGNUP_BONUS), remaining=new_remaining)
        )
        if excess:
            clawback[row["owner_id"]] += excess

    # 3) 扣回被删除/收敛的未使用额度，余额不为负
    for owner_id, amount in clawback.items():
        if amount <= 0:
            continue
        balance = bind.execute(
            sa.select(accounts.c.balance).where(accounts.c.owner_id == owner_id)
        ).scalar()
        if balance is None:
            continue
        bind.execute(
            accounts.update()
            .where(accounts.c.owner_id == owner_id)
            .values(balance=max(0, int(balance) - amount))
        )


def downgrade() -> None:
    # 登录奖励已下线，历史数据清理不做恢复。
    pass
