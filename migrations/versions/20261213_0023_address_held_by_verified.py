"""Адресу тримає лише підтверджена власність (ADR 0024)

Раніше будь-який живий об'єкт займав адресу, і неперевірений «дубль» блокував
справжнього власника. Тепер унікальна лише підтверджена власність на адресі,
а один власник не може мати два живі об'єкти на одній адресі.

Revision ID: 0023
Revises: 0022
Create Date: 2026-12-13
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0023"
down_revision: str | None = "0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("DROP INDEX IF EXISTS uq_property_address")
    op.execute(
        "CREATE UNIQUE INDEX uq_property_address "
        "ON properties(building_id, COALESCE(apartment_number_norm, '')) "
        "WHERE archived_at IS NULL AND ownership_status = 'verified'"
    )
    op.execute(
        "CREATE UNIQUE INDEX uq_property_owner_address "
        "ON properties(owner_user_id, building_id, COALESCE(apartment_number_norm, '')) "
        "WHERE archived_at IS NULL"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS uq_property_owner_address")
    op.execute("DROP INDEX IF EXISTS uq_property_address")
    op.execute(
        "CREATE UNIQUE INDEX uq_property_address "
        "ON properties(building_id, COALESCE(apartment_number_norm, '')) "
        "WHERE archived_at IS NULL"
    )
