"""Власний вхід Домовика: пароль, сесії, номер до реєстрації; ПІБ трьома полями (FR-USR-9)

Revision ID: 0039
Revises: 0038
Create Date: 2026-12-30
"""

import re
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0039"
down_revision: str | None = "0038"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PATRONYMIC = re.compile(r"(?:ович|евич|євич|йович|івна|ївна|ілліч|кузьмич|лукич)$")


def split_name(legal: str, shown: str) -> tuple[str | None, str, str | None]:
    """ПІБ одним рядком → (прізвище, ім'я, по батькові). `shown` — ім'я, яке бачать інші.

    Порядок слів буває різний, тож ім'я — це слово перед по батькові або те, що вже показуємо.
    Інакше — «Прізвище Ім'я По батькові».
    """
    words = legal.split()
    if len(words) == 1:
        return None, words[0], None
    middle = next(
        (i for i, w in enumerate(words) if i > 0 and _PATRONYMIC.search(w.casefold())), None
    )
    if middle is not None and len(words) > 2:
        first = middle - 1
    else:
        middle = None
        same = [i for i, w in enumerate(words) if w.casefold() == shown.casefold()]
        first = same[0] if same else 1
        if len(words) == 3 and first == 1:
            middle = 2  # по батькові без звичного закінчення
    last = " ".join(w for i, w in enumerate(words) if i not in (first, middle))
    return last or None, words[first], words[middle] if middle is not None else None


def upgrade() -> None:
    for column in ("last_name", "first_name", "middle_name", "recovery_email"):
        op.add_column("users", sa.Column(column, sa.Text()))
    conn = op.get_bind()
    rows = conn.execute(
        sa.text("SELECT id, legal_name, display_name FROM users WHERE legal_name IS NOT NULL")
    ).all()
    for user_id, legal, shown in rows:
        last, first, middle = split_name(legal, shown)
        conn.execute(
            sa.text(
                "UPDATE users SET last_name = :last, first_name = :first, middle_name = :middle "
                "WHERE id = :id"
            ),
            {"last": last, "first": first, "middle": middle, "id": user_id},
        )
    op.drop_column("users", "legal_name")

    op.execute(
        """
        CREATE TABLE user_credentials (
            user_id         uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            password_hash   text NOT NULL,
            updated_at      timestamptz NOT NULL
        )
        """
    )
    op.execute(
        """
        CREATE TABLE user_sessions (
            id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            token_hash      text NOT NULL UNIQUE,
            created_at      timestamptz NOT NULL DEFAULT now(),
            last_used_at    timestamptz NOT NULL,
            expires_at      timestamptz NOT NULL
        )
        """
    )
    op.execute("CREATE INDEX idx_user_sessions_user ON user_sessions(user_id)")
    op.execute(
        """
        CREATE TABLE login_attempts (
            id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            key_hash        text NOT NULL,
            at              timestamptz NOT NULL
        )
        """
    )
    op.execute("CREATE INDEX idx_login_attempts_key ON login_attempts(key_hash, at)")
    op.execute(
        """
        CREATE TABLE phone_confirmations (
            telegram_uid    bigint PRIMARY KEY,
            phone           text NOT NULL,
            confirmed_at    timestamptz NOT NULL
        )
        """
    )


def downgrade() -> None:
    for table in ("phone_confirmations", "login_attempts", "user_sessions", "user_credentials"):
        op.execute(f"DROP TABLE {table}")
    op.execute(
        "ALTER TABLE users ADD COLUMN legal_name text "
        "CHECK (legal_name IS NULL OR length(legal_name) BETWEEN 3 AND 150)"
    )
    op.execute(
        "UPDATE users "
        "SET legal_name = left(concat_ws(' ', last_name, first_name, middle_name), 150) "
        "WHERE first_name IS NOT NULL AND last_name IS NOT NULL"
    )
    for column in ("last_name", "first_name", "middle_name", "recovery_email"):
        op.drop_column("users", column)
