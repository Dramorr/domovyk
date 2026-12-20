"""Оголошення: сховане на час підписання, причина блокування; анкета версії 5

Revision ID: 0028
Revises: 0027
Create Date: 2026-12-20
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0028"
down_revision: str | None = "0027"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("ALTER TABLE listings ADD COLUMN held_at timestamptz")
    op.execute(
        "ALTER TABLE listings ADD COLUMN block_reason text "
        "CHECK (char_length(block_reason) BETWEEN 1 AND 300)"
    )
    op.execute("ALTER TABLE applications DROP CONSTRAINT applications_decline_reason_check")
    op.execute(
        "ALTER TABLE applications ADD CONSTRAINT applications_decline_reason_check "
        "CHECK (decline_reason IS NULL "
        "OR decline_reason IN ('rented', 'terms', 'other', 'removed'))"
    )
    # Оголошення вже забанених людей: раніше бан їх не знімав (FR-CMP-4).
    op.execute(
        "UPDATE listings SET status = 'blocked', closed_at = now() "
        "WHERE status IN ('active', 'paused') "
        "AND created_by IN (SELECT id FROM users WHERE status = 'banned')"
    )
    # «Гаряча вода» стала зручностями. Старий ключ лишаємо: застосунок його не читає.
    op.execute(
        """
        UPDATE properties p SET details = jsonb_set(
            p.details, '{comfort}',
            COALESCE(p.details -> 'comfort', '[]'::jsonb) || to_jsonb(m.new_key)
        )
        FROM (VALUES ('heating_boiler', 'heating_boiler'),
                     ('electric_boiler', 'water_heater'),
                     ('gas_heater', 'gas_water_heater')) AS m(old_key, new_key)
        WHERE p.details ->> 'hot_water' = m.old_key
        """
    )


def downgrade() -> None:
    # Нові зручності стара версія анкети не прочитає.
    op.execute(
        """
        UPDATE properties SET details = jsonb_set(
            details, '{comfort}',
            (details -> 'comfort') - ARRAY['heating_boiler', 'water_heater', 'gas_water_heater',
                                           'towel_warmer', 'fireplace', 'mosquito_nets']
        )
        WHERE jsonb_typeof(details -> 'comfort') = 'array'
        """
    )
    op.execute("UPDATE applications SET decline_reason = 'other' WHERE decline_reason = 'removed'")
    op.execute("ALTER TABLE applications DROP CONSTRAINT applications_decline_reason_check")
    op.execute(
        "ALTER TABLE applications ADD CONSTRAINT applications_decline_reason_check "
        "CHECK (decline_reason IS NULL OR decline_reason IN ('rented', 'terms', 'other'))"
    )
    op.execute("ALTER TABLE listings DROP COLUMN block_reason")
    op.execute("ALTER TABLE listings DROP COLUMN held_at")
