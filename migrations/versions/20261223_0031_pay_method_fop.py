"""Оплата на рахунок ФОП власника — окремий спосіб (ADR 0028)

Revision ID: 0031
Revises: 0030
Create Date: 2026-12-23
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0031"
down_revision: str | None = "0030"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("ALTER TYPE pay_method ADD VALUE IF NOT EXISTS 'fop' AFTER 'iban'")


def downgrade() -> None:
    # PostgreSQL не вміє прибирати значення з enum; зайве значення нікому не заважає.
    pass
