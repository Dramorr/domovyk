"""Доступ до паролів, сесій, спроб входу й підтверджених номерів. Лише всередині модуля."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert

from domovyk.core.tx import Tx, session_of
from domovyk.modules.auth.models import (
    CredentialRow,
    LoginAttemptRow,
    PhoneConfirmationRow,
    SessionRow,
)


@dataclass(frozen=True)
class SessionRecord:
    user_id: uuid.UUID
    last_used_at: datetime
    expires_at: datetime


class AuthRepository(Protocol):
    async def password_hash(self, user_id: uuid.UUID) -> str | None: ...
    async def set_password(self, user_id: uuid.UUID, value: str, at: datetime) -> None: ...
    async def delete_password(self, user_id: uuid.UUID) -> None: ...
    async def add_session(
        self, user_id: uuid.UUID, token_hash: str, at: datetime, expires_at: datetime
    ) -> None: ...
    async def session(self, token_hash: str) -> SessionRecord | None: ...
    async def extend_session(self, token_hash: str, at: datetime, expires_at: datetime) -> None: ...
    async def delete_session(self, token_hash: str) -> None: ...
    async def delete_sessions(self, user_id: uuid.UUID, *, keep: str | None = None) -> None: ...
    async def add_attempt(self, key_hash: str, at: datetime) -> None: ...
    async def attempts(self, key_hash: str, since: datetime) -> int: ...
    async def clear_attempts(self, key_hash: str) -> None: ...
    async def confirm_phone(self, telegram_uid: int, phone: str, at: datetime) -> None: ...
    async def confirmed_phone(self, telegram_uid: int, since: datetime) -> str | None: ...
    async def drop_confirmation(self, telegram_uid: int) -> None: ...
    async def purge(
        self, *, now: datetime, attempts_before: datetime, phones_before: datetime
    ) -> int: ...


class SqlAuthRepository:
    def __init__(self, tx: Tx) -> None:
        self._s = session_of(tx)

    async def password_hash(self, user_id: uuid.UUID) -> str | None:
        return await self._s.scalar(
            select(CredentialRow.password_hash).where(CredentialRow.user_id == user_id)
        )

    async def set_password(self, user_id: uuid.UUID, value: str, at: datetime) -> None:
        stmt = insert(CredentialRow).values(user_id=user_id, password_hash=value, updated_at=at)
        await self._s.execute(
            stmt.on_conflict_do_update(
                index_elements=[CredentialRow.user_id],
                set_={"password_hash": value, "updated_at": at},
            )
        )

    async def delete_password(self, user_id: uuid.UUID) -> None:
        await self._s.execute(delete(CredentialRow).where(CredentialRow.user_id == user_id))

    async def add_session(
        self, user_id: uuid.UUID, token_hash: str, at: datetime, expires_at: datetime
    ) -> None:
        self._s.add(
            SessionRow(
                user_id=user_id,
                token_hash=token_hash,
                created_at=at,
                last_used_at=at,
                expires_at=expires_at,
            )
        )
        await self._s.flush()

    async def session(self, token_hash: str) -> SessionRecord | None:
        row = (
            await self._s.execute(
                select(SessionRow.user_id, SessionRow.last_used_at, SessionRow.expires_at).where(
                    SessionRow.token_hash == token_hash
                )
            )
        ).first()
        return SessionRecord(*row) if row else None

    async def extend_session(self, token_hash: str, at: datetime, expires_at: datetime) -> None:
        await self._s.execute(
            update(SessionRow)
            .where(SessionRow.token_hash == token_hash)
            .values(last_used_at=at, expires_at=expires_at)
        )

    async def delete_session(self, token_hash: str) -> None:
        await self._s.execute(delete(SessionRow).where(SessionRow.token_hash == token_hash))

    async def delete_sessions(self, user_id: uuid.UUID, *, keep: str | None = None) -> None:
        stmt = delete(SessionRow).where(SessionRow.user_id == user_id)
        if keep is not None:
            stmt = stmt.where(SessionRow.token_hash != keep)
        await self._s.execute(stmt)

    async def add_attempt(self, key_hash: str, at: datetime) -> None:
        self._s.add(LoginAttemptRow(key_hash=key_hash, at=at))
        await self._s.flush()

    async def attempts(self, key_hash: str, since: datetime) -> int:
        return (
            await self._s.scalar(
                select(func.count())
                .select_from(LoginAttemptRow)
                .where(LoginAttemptRow.key_hash == key_hash, LoginAttemptRow.at > since)
            )
            or 0
        )

    async def clear_attempts(self, key_hash: str) -> None:
        await self._s.execute(delete(LoginAttemptRow).where(LoginAttemptRow.key_hash == key_hash))

    async def confirm_phone(self, telegram_uid: int, phone: str, at: datetime) -> None:
        stmt = insert(PhoneConfirmationRow).values(
            telegram_uid=telegram_uid, phone=phone, confirmed_at=at
        )
        await self._s.execute(
            stmt.on_conflict_do_update(
                index_elements=[PhoneConfirmationRow.telegram_uid],
                set_={"phone": phone, "confirmed_at": at},
            )
        )

    async def confirmed_phone(self, telegram_uid: int, since: datetime) -> str | None:
        return await self._s.scalar(
            select(PhoneConfirmationRow.phone).where(
                PhoneConfirmationRow.telegram_uid == telegram_uid,
                PhoneConfirmationRow.confirmed_at > since,
            )
        )

    async def drop_confirmation(self, telegram_uid: int) -> None:
        await self._s.execute(
            delete(PhoneConfirmationRow).where(PhoneConfirmationRow.telegram_uid == telegram_uid)
        )

    async def purge(
        self, *, now: datetime, attempts_before: datetime, phones_before: datetime
    ) -> int:
        gone = 0
        for ids in (
            delete(SessionRow).where(SessionRow.expires_at <= now).returning(SessionRow.id),
            delete(LoginAttemptRow)
            .where(LoginAttemptRow.at <= attempts_before)
            .returning(LoginAttemptRow.id),
            delete(PhoneConfirmationRow)
            .where(PhoneConfirmationRow.confirmed_at <= phones_before)
            .returning(PhoneConfirmationRow.telegram_uid),
        ):
            gone += len((await self._s.scalars(ids)).all())
        return gone
