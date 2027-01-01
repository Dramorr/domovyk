"""Старі auto_ok — назад на перевірку: їх поставив розбір файлу, а не криптоперевірка (ADR 0057)

Відтепер auto_ok зараховує підпис без модератора, тож старі позначки мають зникнути.

Revision ID: 0040
Revises: 0039
Create Date: 2027-01-01
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0040"
down_revision: str | None = "0039"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "UPDATE contract_signatures SET check_status = 'not_checked' WHERE check_status = 'auto_ok'"
    )


def downgrade() -> None:
    pass  # які саме були auto_ok, уже не відомо; модератор однаково дивиться обидва стани
