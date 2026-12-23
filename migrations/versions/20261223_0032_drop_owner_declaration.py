"""Публікація без галочки «я власник»: власність підтверджує документ (FR-LST-2, ADR 0039)

Revision ID: 0032
Revises: 0031
Create Date: 2026-12-23
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0032"
down_revision: str | None = "0031"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Обмеження безіменне: шукаємо за змістом, а не за згенерованою назвою.
DROP_CHECK = """
DO $$
DECLARE c record;
BEGIN
    FOR c IN
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'listings'::regclass AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%owner_declaration_at%'
    LOOP
        EXECUTE format('ALTER TABLE listings DROP CONSTRAINT %I', c.conname);
    END LOOP;
END $$
"""


def upgrade() -> None:
    # Стовпець лишається: у старих оголошеннях там справжні дати згоди.
    op.execute(DROP_CHECK)


def downgrade() -> None:
    op.execute(
        "UPDATE listings SET owner_declaration_at = coalesce(published_at, created_at) "
        "WHERE status <> 'draft' AND owner_declaration_at IS NULL"
    )
    op.execute(
        "ALTER TABLE listings ADD CHECK (status = 'draft' OR owner_declaration_at IS NOT NULL)"
    )
