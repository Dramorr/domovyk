"""Строки зберігання документів (ADR 0029)

Довідка про власність стирається одразу після рішення. Копії довідки, договору й підпису
в чаті модератора бот теж прибирає: для цього пам'ятаємо його повідомлення.
Договори завершених оренд стираються за строком.

Revision ID: 0026
Revises: 0025
Create Date: 2026-12-19
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0026"
down_revision: str | None = "0025"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE document_chat_copies (
            id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            verification_id uuid REFERENCES user_verifications(id) ON DELETE SET NULL,
            chat_id         bigint NOT NULL,
            message_id      bigint NOT NULL,
            sent_at         timestamptz NOT NULL
        )
        """
    )
    op.execute(
        "CREATE INDEX idx_document_chat_copies_verification "
        "ON document_chat_copies(verification_id)"
    )
    op.execute(
        """
        CREATE TABLE signature_chat_copies (
            id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            signature_id    uuid REFERENCES contract_signatures(id) ON DELETE SET NULL,
            chat_id         bigint NOT NULL,
            message_id      bigint NOT NULL,
            sent_at         timestamptz NOT NULL
        )
        """
    )
    op.execute(
        "CREATE INDEX idx_signature_chat_copies_signature ON signature_chat_copies(signature_id)"
    )
    op.execute("ALTER TABLE contracts ADD COLUMN files_deleted_at timestamptz")


def downgrade() -> None:
    op.execute("ALTER TABLE contracts DROP COLUMN files_deleted_at")
    op.execute("DROP TABLE signature_chat_copies")
    op.execute("DROP TABLE document_chat_copies")
