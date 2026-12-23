"""Календар показів: без тривалості й місткості, пропозиції часу (FR-APP-4, ADR 0040)

showing_slots — лише час початку. Скільки людей приходить — один перемикач на квартиру
(showing_settings). applications.proposed_at — час, який пропонує орендар.

Revision ID: 0033
Revises: 0032
Create Date: 2026-12-24
"""

from collections.abc import Sequence

from alembic import op

from domovyk.core.db import split_sql

revision: str = "0033"
down_revision: str | None = "0032"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UPGRADE = """
CREATE TABLE showing_settings (
    property_id     uuid PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
    group_showings  boolean NOT NULL DEFAULT false,
    updated_at      timestamptz NOT NULL DEFAULT now()
);

INSERT INTO showing_settings (property_id, group_showings)
SELECT DISTINCT u.property_id, true
FROM showing_slots s
JOIN listings l ON l.id = s.listing_id
JOIN units u ON u.id = l.unit_id
WHERE s.status = 'open' AND s.capacity > 1 AND s.starts_at > now();

ALTER TABLE showing_slots DROP COLUMN ends_at, DROP COLUMN capacity;

CREATE UNIQUE INDEX uq_open_slot_time ON showing_slots(listing_id, starts_at)
    WHERE status = 'open';

ALTER TABLE applications ADD COLUMN proposed_at timestamptz;
ALTER TABLE applications ADD CONSTRAINT applications_proposal_status
    CHECK (proposed_at IS NULL OR status IN ('approved', 'showing_scheduled', 'showing_done'));
"""

DOWNGRADE = """
ALTER TABLE applications DROP CONSTRAINT applications_proposal_status;
ALTER TABLE applications DROP COLUMN proposed_at;
DROP INDEX uq_open_slot_time;
ALTER TABLE showing_slots
    ADD COLUMN ends_at timestamptz,
    ADD COLUMN capacity smallint NOT NULL DEFAULT 1 CHECK (capacity BETWEEN 1 AND 20);
UPDATE showing_slots SET ends_at = starts_at + interval '30 minutes';
ALTER TABLE showing_slots ALTER COLUMN ends_at SET NOT NULL;
ALTER TABLE showing_slots ADD CHECK (ends_at > starts_at);
DROP TABLE showing_settings;
"""


def upgrade() -> None:
    for statement in split_sql(UPGRADE):
        op.execute(statement)


def downgrade() -> None:
    for statement in split_sql(DOWNGRADE):
        op.execute(statement)
