"""Заявка: коли власник її переглянув («не переглянуто» → «чекає відповіді»)

Revision ID: 0027
Revises: 0026
Create Date: 2026-12-19
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0027"
down_revision: str | None = "0026"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("ALTER TABLE applications ADD COLUMN viewed_at timestamptz")


def downgrade() -> None:
    op.execute("ALTER TABLE applications DROP COLUMN viewed_at")
