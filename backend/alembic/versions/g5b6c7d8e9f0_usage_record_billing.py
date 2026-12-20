"""add usage record source and points cost

Revision ID: g5b6c7d8e9f0
Revises: f4a5b6c7d8e9
Create Date: 2026-12-20
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "g5b6c7d8e9f0"
down_revision: Union[str, None] = "f4a5b6c7d8e9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 应用启动时 init_db 的补列逻辑可能已补过这两列，这里按列存在性跳过。
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("token_usage")}
    if "source" not in columns:
        op.add_column(
            "token_usage",
            sa.Column("source", sa.String(length=20), nullable=False, server_default=""),
        )
    if "points_cost" not in columns:
        op.add_column(
            "token_usage",
            sa.Column("points_cost", sa.Integer(), nullable=False, server_default="0"),
        )


def downgrade() -> None:
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("token_usage")}
    if "points_cost" in columns:
        op.drop_column("token_usage", "points_cost")
    if "source" in columns:
        op.drop_column("token_usage", "source")
