"""У чаті заявки лише люди: системні рядки ховаємо (FR-CHT-2)

Що сталося із заявкою, видно на аркуші й приходить сповіщенням; у чаті ці рядки лише
заважали й лічились непрочитаними. Нових сервіс не пише, старі позначаємо видаленими.
Чат оренди не чіпаємо.

Revision ID: 0036
Revises: 0035
Create Date: 2026-12-26
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0036"
down_revision: str | None = "0035"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UPGRADE = """
UPDATE messages SET deleted_at = now()
WHERE deleted_at IS NULL AND sender_id IS NULL
  AND system_code IN ('application_approved', 'terms_proposed', 'terms_updated',
                      'terms_accepted', 'proposal_accepted', 'proposal_declined')
  AND conversation_id IN (SELECT id FROM conversations WHERE application_id IS NOT NULL)
"""

DOWNGRADE = """
UPDATE messages SET deleted_at = NULL
WHERE sender_id IS NULL
  AND system_code IN ('application_approved', 'terms_proposed', 'terms_updated',
                      'terms_accepted', 'proposal_accepted', 'proposal_declined')
  AND conversation_id IN (SELECT id FROM conversations WHERE application_id IS NOT NULL)
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
