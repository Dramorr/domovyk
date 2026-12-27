"""Умови до змін власника: орендар бачить «було» й «стало» (ADR 0046)

Revision ID: 0037
Revises: 0036
Create Date: 2026-12-27
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "0037"
down_revision: str | None = "0036"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("applications", sa.Column("deal_before", JSONB, nullable=True))
    op.add_column("leases", sa.Column("terms_before", JSONB, nullable=True))


def downgrade() -> None:
    op.drop_column("leases", "terms_before")
    op.drop_column("applications", "deal_before")
