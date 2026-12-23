"""Центр міста: куди дивиться карта пошуку, поки в місті немає оголошень (ADR 0038)

Revision ID: 0030
Revises: 0029
Create Date: 2026-12-23
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0030"
down_revision: str | None = "0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("ALTER TABLE cities ADD COLUMN center_lat double precision")
    op.execute("ALTER TABLE cities ADD COLUMN center_lon double precision")
    op.execute(
        "ALTER TABLE cities ADD CONSTRAINT cities_center_check "
        "CHECK ((center_lat IS NULL) = (center_lon IS NULL))"
    )
    op.execute("UPDATE cities SET center_lat = 49.8397, center_lon = 24.0297 WHERE code = 'lviv'")


def downgrade() -> None:
    op.execute("ALTER TABLE cities DROP CONSTRAINT cities_center_check")
    op.execute("ALTER TABLE cities DROP COLUMN center_lon")
    op.execute("ALTER TABLE cities DROP COLUMN center_lat")
