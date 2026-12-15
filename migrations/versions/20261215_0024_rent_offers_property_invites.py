"""Умови оренди квартири й запрошення від квартири (ADR 0027)

Умови (ціна, строк, оплата, правила) — властивість квартири: одні для всіх орендарів,
оголошення бере їх звідси, нова оренда — знімок. Запрошення може належати квартирі,
а не оренді: оренда з'являється, коли орендар його прийняв.

Revision ID: 0024
Revises: 0023
Create Date: 2026-12-15
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0024"
down_revision: str | None = "0023"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE rent_offers (
            property_id     uuid PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
            months          smallint NOT NULL CHECK (months BETWEEN 1 AND 35),
            rent_amount     integer NOT NULL CHECK (rent_amount > 0),
            rent_due_day    smallint NOT NULL CHECK (rent_due_day BETWEEN 1 AND 28),
            deposit_amount  integer CHECK (deposit_amount >= 0),
            available_from  date,
            pay_method      pay_method NOT NULL,
            pay_details     jsonb NOT NULL DEFAULT '{}',
            pay_details_enc text,
            terms           jsonb NOT NULL DEFAULT '{}',
            updated_at      timestamptz NOT NULL DEFAULT now()
        )
        """
    )
    op.execute("ALTER TABLE lease_invites ALTER COLUMN lease_id DROP NOT NULL")
    op.execute(
        "ALTER TABLE lease_invites ADD COLUMN property_id uuid "
        "REFERENCES properties(id) ON DELETE CASCADE"
    )
    op.execute(
        "ALTER TABLE lease_invites ADD CONSTRAINT lease_invites_target "
        "CHECK (lease_id IS NOT NULL OR property_id IS NOT NULL)"
    )
    op.execute(
        "CREATE INDEX ix_lease_invites_property ON lease_invites(property_id) "
        "WHERE property_id IS NOT NULL"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_lease_invites_property")
    op.execute("DELETE FROM lease_invites WHERE lease_id IS NULL")
    op.execute("ALTER TABLE lease_invites DROP CONSTRAINT IF EXISTS lease_invites_target")
    op.execute("ALTER TABLE lease_invites DROP COLUMN IF EXISTS property_id")
    op.execute("ALTER TABLE lease_invites ALTER COLUMN lease_id SET NOT NULL")
    op.execute("DROP TABLE IF EXISTS rent_offers")
