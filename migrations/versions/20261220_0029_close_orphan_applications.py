"""Заявки, чию оренду скасували до активації: закрити разом з орендою (ADR 0020)

Revision ID: 0029
Revises: 0028
Create Date: 2026-12-20
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0029"
down_revision: str | None = "0028"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Оренди вже немає — її стерли одразу після відмови орендаря; скасована, але ще
    # в базі — скасував власник.
    op.execute(
        """
        WITH orphan AS (
            SELECT a.id,
                   CASE WHEN l.id IS NULL THEN 'withdrawn' ELSE 'declined' END
                       ::application_status AS target
            FROM applications a LEFT JOIN leases l ON l.id = a.lease_id
            WHERE a.status = 'lease_created' AND (l.id IS NULL OR l.status = 'cancelled')
        ), closed AS (
            UPDATE applications a
            SET status = o.target, lease_id = NULL, decided_at = now(),
                decline_reason = CASE WHEN o.target = 'declined' THEN 'other' END
            FROM orphan o WHERE a.id = o.id
            RETURNING a.id, a.status
        )
        INSERT INTO application_status_history (application_id, from_status, to_status)
        SELECT id, 'lease_created', status FROM closed
        """
    )


def downgrade() -> None:
    # Дані не повертаємо: скасованої оренди за цими заявками немає.
    pass
