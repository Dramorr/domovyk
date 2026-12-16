"""Умови квартири: мінімальний строк замість строку, без дня оплати (ADR 0028)

Строк оренди обирають з орендарем; у квартири — лише мінімальний, і він може бути
«не визначено». День оплати — день початку оренди, тож у квартири його немає.

Revision ID: 0025
Revises: 0024
Create Date: 2026-12-16
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0025"
down_revision: str | None = "0024"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("ALTER TABLE rent_offers RENAME COLUMN months TO min_months")
    op.execute("ALTER TABLE rent_offers ALTER COLUMN min_months DROP NOT NULL")
    op.execute("ALTER TABLE rent_offers DROP COLUMN rent_due_day")


def downgrade() -> None:
    op.execute(
        "ALTER TABLE rent_offers ADD COLUMN rent_due_day smallint NOT NULL DEFAULT 5 "
        "CHECK (rent_due_day BETWEEN 1 AND 28)"
    )
    op.execute("ALTER TABLE rent_offers ALTER COLUMN rent_due_day DROP DEFAULT")
    op.execute("UPDATE rent_offers SET min_months = 11 WHERE min_months IS NULL")
    op.execute("ALTER TABLE rent_offers ALTER COLUMN min_months SET NOT NULL")
    op.execute("ALTER TABLE rent_offers RENAME COLUMN min_months TO months")
