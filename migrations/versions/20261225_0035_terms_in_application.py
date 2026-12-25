"""Умови оренди погоджують у заявці, огляд — будь-коли до підписання (ADR 0043)

applications.deal — умови майбутньої оренди (NULL — чинні умови квартири), tenant_agreed_at —
згода орендаря, deal_proposal — зміни, які він пропонує. Пропонувати час огляду можна й тоді,
коли оренду вже створено, а договір ще не підписано.

Індекс notifications(user_id, id) — для «пульсу» відкритого екрана (FR-NTF-5).
Питання «перша здача» й фільтр «не перший поверх» прибрано: старі відповіді стираємо.

Revision ID: 0035
Revises: 0034
Create Date: 2026-12-25
"""

from collections.abc import Sequence

from alembic import op

from domovyk.core.db import split_sql

revision: str = "0035"
down_revision: str | None = "0034"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UPGRADE = """
ALTER TABLE applications
    ADD COLUMN deal jsonb,
    ADD COLUMN tenant_agreed_at timestamptz,
    ADD COLUMN deal_proposal jsonb,
    ADD COLUMN deal_proposed_at timestamptz;
ALTER TABLE applications ADD CONSTRAINT applications_deal_agreed
    CHECK (tenant_agreed_at IS NULL OR (deal IS NOT NULL AND deal_proposal IS NULL));
ALTER TABLE applications ADD CONSTRAINT applications_deal_proposal
    CHECK ((deal_proposal IS NULL) = (deal_proposed_at IS NULL));

ALTER TABLE applications DROP CONSTRAINT applications_proposal_status;
ALTER TABLE applications ADD CONSTRAINT applications_proposal_status
    CHECK (proposed_at IS NULL
           OR status IN ('approved', 'showing_scheduled', 'showing_done', 'lease_created'));

-- Записи заявок, з яких оренду вже створено, досі нікому не показували: не оживляємо їх.
UPDATE applications SET slot_id = NULL WHERE status = 'lease_created' AND slot_id IS NOT NULL;

CREATE INDEX idx_notifications_user ON notifications(user_id, id);

UPDATE properties SET details = details - 'first_rental' WHERE details ? 'first_rental';
UPDATE search_filters SET criteria = criteria - 'floor_not_first'
    WHERE criteria ? 'floor_not_first';
"""

DOWNGRADE = """
DROP INDEX idx_notifications_user;
UPDATE applications SET proposed_at = NULL WHERE status = 'lease_created';
ALTER TABLE applications DROP CONSTRAINT applications_proposal_status;
ALTER TABLE applications ADD CONSTRAINT applications_proposal_status
    CHECK (proposed_at IS NULL OR status IN ('approved', 'showing_scheduled', 'showing_done'));
ALTER TABLE applications DROP CONSTRAINT applications_deal_proposal;
ALTER TABLE applications DROP CONSTRAINT applications_deal_agreed;
ALTER TABLE applications
    DROP COLUMN deal,
    DROP COLUMN tenant_agreed_at,
    DROP COLUMN deal_proposal,
    DROP COLUMN deal_proposed_at;
"""


def upgrade() -> None:
    for statement in split_sql(UPGRADE):
        op.execute(statement)


def downgrade() -> None:
    for statement in split_sql(DOWNGRADE):
        op.execute(statement)
