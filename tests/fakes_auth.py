"""Фейковий репозиторій модуля auth. Лише вигадані дані."""

from __future__ import annotations

import uuid
from dataclasses import replace
from datetime import datetime

from domovyk.modules.auth.repository import SessionRecord


class AuthDb:
    def __init__(self) -> None:
        self.passwords: dict[uuid.UUID, str] = {}
        self.sessions: dict[str, SessionRecord] = {}
        self.attempts: list[tuple[str, datetime]] = []
        self.phones: dict[int, tuple[str, datetime]] = {}


class FakeAuthRepository:
    def __init__(self, db: AuthDb) -> None:
        self.db = db

    async def password_hash(self, user_id: uuid.UUID) -> str | None:
        return self.db.passwords.get(user_id)

    async def set_password(self, user_id: uuid.UUID, value: str, at: datetime) -> None:
        self.db.passwords[user_id] = value

    async def delete_password(self, user_id: uuid.UUID) -> None:
        self.db.passwords.pop(user_id, None)

    async def add_session(
        self, user_id: uuid.UUID, token_hash: str, at: datetime, expires_at: datetime
    ) -> None:
        self.db.sessions[token_hash] = SessionRecord(user_id, at, expires_at)

    async def session(self, token_hash: str) -> SessionRecord | None:
        return self.db.sessions.get(token_hash)

    async def extend_session(self, token_hash: str, at: datetime, expires_at: datetime) -> None:
        old = self.db.sessions[token_hash]
        self.db.sessions[token_hash] = replace(old, last_used_at=at, expires_at=expires_at)

    async def delete_session(self, token_hash: str) -> None:
        self.db.sessions.pop(token_hash, None)

    async def delete_sessions(self, user_id: uuid.UUID, *, keep: str | None = None) -> None:
        for key, s in list(self.db.sessions.items()):
            if s.user_id == user_id and key != keep:
                del self.db.sessions[key]

    async def add_attempt(self, key_hash: str, at: datetime) -> None:
        self.db.attempts.append((key_hash, at))

    async def attempts(self, key_hash: str, since: datetime) -> int:
        return sum(1 for k, at in self.db.attempts if k == key_hash and at > since)

    async def clear_attempts(self, key_hash: str) -> None:
        self.db.attempts = [x for x in self.db.attempts if x[0] != key_hash]

    async def confirm_phone(self, telegram_uid: int, phone: str, at: datetime) -> None:
        self.db.phones[telegram_uid] = (phone, at)

    async def confirmed_phone(self, telegram_uid: int, since: datetime) -> str | None:
        phone, at = self.db.phones.get(telegram_uid, (None, since))
        return phone if at > since else None

    async def drop_confirmation(self, telegram_uid: int) -> None:
        self.db.phones.pop(telegram_uid, None)

    async def purge(
        self, *, now: datetime, attempts_before: datetime, phones_before: datetime
    ) -> int:
        before = len(self.db.sessions) + len(self.db.attempts) + len(self.db.phones)
        self.db.sessions = {k: s for k, s in self.db.sessions.items() if s.expires_at > now}
        self.db.attempts = [x for x in self.db.attempts if x[1] > attempts_before]
        self.db.phones = {k: v for k, v in self.db.phones.items() if v[1] > phones_before}
        return before - len(self.db.sessions) - len(self.db.attempts) - len(self.db.phones)
