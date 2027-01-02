"""«Як тут усе працює» до квартири і «Стан при заселенні» до оренди (ADR 0062)

Revision ID: 0042
Revises: 0041
Create Date: 2027-01-02
"""

from collections.abc import Sequence

from alembic import op

from domovyk.core.db import split_sql

revision: str = "0042"
down_revision: str | None = "0041"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UPGRADE = """
CREATE TYPE move_in_status AS ENUM ('draft', 'sent', 'confirmed');

-- Паролі Wi-Fi й коди дверей: увесь вміст — Fernet.
CREATE TABLE property_guides (
    property_id     uuid PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
    items_enc       text NOT NULL,
    updated_at      timestamptz NOT NULL
);

-- «Стан при заселенні» (ADR 0062): власник описує, орендар підтверджує, далі не змінюється.
CREATE TABLE lease_move_in (
    lease_id        uuid PRIMARY KEY REFERENCES leases(id) ON DELETE CASCADE,
    keys_note       text CHECK (char_length(keys_note) <= 1000),
    appliances_note text CHECK (char_length(appliances_note) <= 1000),
    damages_note    text CHECK (char_length(damages_note) <= 1000),
    status          move_in_status NOT NULL DEFAULT 'draft',
    revision        int NOT NULL DEFAULT 0 CHECK (revision >= 0),   -- росте з кожним надсиланням
    sent_at         timestamptz,
    confirmed_at    timestamptz,
    confirmed_by    uuid REFERENCES users(id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT lease_move_in_sent CHECK (
        (status = 'draft') = (sent_at IS NULL) AND (status = 'draft' OR revision > 0)
    ),
    CONSTRAINT lease_move_in_confirmed CHECK (
        (status = 'confirmed') = (confirmed_at IS NOT NULL)
        AND (confirmed_at IS NULL) = (confirmed_by IS NULL)
    )
);

CREATE TABLE lease_move_in_photos (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    lease_id        uuid NOT NULL REFERENCES lease_move_in(lease_id) ON DELETE CASCADE,
    storage_key     text NOT NULL UNIQUE,         -- JPEG без EXIF
    position        smallint NOT NULL CHECK (position >= 0),
    width           int NOT NULL CHECK (width > 0),
    height          int NOT NULL CHECK (height > 0),
    caption         text CHECK (char_length(caption) <= 40),
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_lease_move_in_photos_lease ON lease_move_in_photos(lease_id, position);
"""

DOWNGRADE = """
DROP TABLE lease_move_in_photos;
DROP TABLE lease_move_in;
DROP TYPE move_in_status;
DROP TABLE property_guides;
"""


def upgrade() -> None:
    for statement in split_sql(UPGRADE):
        op.execute(statement)


def downgrade() -> None:
    for statement in split_sql(DOWNGRADE):
        op.execute(statement)
