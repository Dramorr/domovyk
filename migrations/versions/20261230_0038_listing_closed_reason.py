"""Причина відмови «власник зняв оголошення» (FR-LST-3)

Revision ID: 0038
Revises: 0037
Create Date: 2026-12-30
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0038"
down_revision: str | None = "0037"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _reasons(*values: str) -> None:
    allowed = ", ".join(f"'{v}'" for v in values)
    op.execute("ALTER TABLE applications DROP CONSTRAINT applications_decline_reason_check")
    op.execute(
        "ALTER TABLE applications ADD CONSTRAINT applications_decline_reason_check "
        f"CHECK (decline_reason IS NULL OR decline_reason IN ({allowed}))"
    )


def upgrade() -> None:
    _reasons("rented", "terms", "other", "removed", "closed")


def downgrade() -> None:
    op.execute("UPDATE applications SET decline_reason = 'other' WHERE decline_reason = 'closed'")
    _reasons("rented", "terms", "other", "removed")
