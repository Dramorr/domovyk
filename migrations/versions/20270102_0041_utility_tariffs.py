"""Довідник тарифів постачальників і власні тарифи лічильників з датою (FR-UTL-4, ADR 0060)

Раніше в лічильника був один тариф на всі часи: змінив його — перерахувались і старі місяці.

Revision ID: 0041
Revises: 0040
Create Date: 2027-01-02
"""

from collections.abc import Sequence

from alembic import op

from domovyk.core.db import split_sql

revision: str = "0041"
down_revision: str | None = "0040"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UPGRADE = """
CREATE TABLE utility_tariffs (
    id              serial PRIMARY KEY,
    provider_id     int NOT NULL REFERENCES utility_providers(id) ON DELETE CASCADE,
    kind            meter_kind NOT NULL,
    rate            numeric(10,4) NOT NULL CHECK (rate > 0),
    valid_from      date NOT NULL,
    UNIQUE (provider_id, kind, valid_from)
);

CREATE TABLE meter_tariffs (
    meter_id        uuid NOT NULL REFERENCES meters(id) ON DELETE CASCADE,
    valid_from      date NOT NULL,
    rate            numeric(10,4) CHECK (rate > 0),
    PRIMARY KEY (meter_id, valid_from)
);

INSERT INTO meter_tariffs (meter_id, valid_from, rate)
SELECT id, DATE '2000-01-01', tariff FROM meters WHERE tariff IS NOT NULL;
ALTER TABLE meters DROP COLUMN tariff;

-- Населення, з ПДВ. Тепла й гарячої води немає: тариф залежить від будинку (ЦТП, ІТП, лічильник).
INSERT INTO utility_tariffs (provider_id, kind, rate, valid_from)
SELECT p.id, v.kind::meter_kind, v.rate, v.valid_from
FROM (VALUES
    -- Без зон доби й електроопалення, зафіксовано до 30.04.2027.
    ('lviv_energozbut', 'electricity', 4.32, DATE '2024-06-01'),
    -- «Фіксований» Нафтогазу без доставки, зафіксовано до 30.04.2027.
    ('gazmerezhi_lviv', 'gas', 7.96, DATE '2024-06-01'),
    -- Водопостачання разом з водовідведенням.
    ('lviv_vodokanal', 'water_cold', 56.38, DATE '2026-08-01'),
    ('lviv_vodokanal', 'water_cold', 76.43, DATE '2027-01-01')
) AS v(code, kind, rate, valid_from)
JOIN utility_providers p ON p.code = v.code;
"""

DOWNGRADE = """
ALTER TABLE meters ADD COLUMN tariff numeric(10,4) CHECK (tariff IS NULL OR tariff > 0);
UPDATE meters m SET tariff = (
    SELECT t.rate FROM meter_tariffs t WHERE t.meter_id = m.id ORDER BY t.valid_from DESC LIMIT 1
);
DROP TABLE meter_tariffs;
DROP TABLE utility_tariffs;
"""


def upgrade() -> None:
    for statement in split_sql(UPGRADE):
        op.execute(statement)


def downgrade() -> None:
    for statement in split_sql(DOWNGRADE):
        op.execute(statement)
