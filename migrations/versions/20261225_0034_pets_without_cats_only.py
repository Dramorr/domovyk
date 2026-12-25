"""Домашні улюбленці: варіанта «лише котів» більше немає (ADR 0042)

Анкети й умови квартир переходять на «котик чи песик до 10 кг». Оренди й договори не чіпаємо:
сторони погодили саме той текст.

Revision ID: 0034
Revises: 0033
Create Date: 2026-12-25
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0034"
down_revision: str | None = "0033"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "UPDATE properties SET details = jsonb_set(details, '{pets}', '\"small_dogs\"') "
        "WHERE details ->> 'pets' = 'cats'"
    )
    op.execute(
        "UPDATE rent_offers SET terms = jsonb_set(terms, '{pets}', '\"small_dogs\"') "
        "WHERE terms ->> 'pets' = 'cats'"
    )


def downgrade() -> None:
    """Назад не розрізнити, хто обрав котів, а хто — малих собак."""
