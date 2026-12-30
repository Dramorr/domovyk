"""Вхід у Домовик: реєстрація, пароль, сесії, ліміт спроб (FR-USR-9, ADR 0054).

Акаунт — Домовика, не Telegram: в застосунок пускає лише власна сесія. Telegram тут — доказ
номера під час реєстрації та спосіб поставити новий пароль, якщо старий забуто.
"""

from __future__ import annotations

import asyncio
import ipaddress
import secrets
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta

from domovyk.core.clock import Clock
from domovyk.core.crypto import normalize_phone, token_hash
from domovyk.core.errors import (
    BadCredentials,
    PhoneRequired,
    TooManyAttempts,
)
from domovyk.core.passwords import hash_password, verify_password
from domovyk.core.tx import Tx, TxManager
from domovyk.domain.passwords import check_password
from domovyk.domain.users import UserStatus
from domovyk.modules.auth.repository import AuthRepository
from domovyk.modules.auth.schemas import (
    AuthState,
    ChangePasswordIn,
    LoginIn,
    NewPasswordIn,
    RegistrationIn,
    SessionOut,
)
from domovyk.modules.users.service import UserOut, UsersService

__all__ = [
    "AuthConfig",
    "AuthService",
    "AuthState",
    "ChangePasswordIn",
    "LoginIn",
    "NewPasswordIn",
    "RegistrationIn",
    "SessionOut",
]


@dataclass(frozen=True)
class AuthConfig:
    hmac_secret: str
    password_min_length: int = 8
    # Сесія живе стільки днів без жодного відкриття застосунку.
    session_ttl_days: int = 90
    # Невдалі спроби за вікно: на один номер і на одну адресу мережі.
    login_max_attempts: int = 5
    login_ip_max_attempts: int = 50
    login_window_minutes: int = 15
    # Скільки підтверджений номер чекає, поки людина закінчить реєстрацію.
    phone_confirmation_hours: int = 24


class AuthService:
    def __init__(
        self,
        tx: TxManager,
        repo: Callable[[Tx], AuthRepository],
        users: UsersService,
        clock: Clock,
        config: AuthConfig,
    ) -> None:
        self._tx = tx
        self._repo = repo
        self._users = users
        self._clock = clock
        self._config = config

    # ---------------------------------------------------------- до входу (Telegram)

    async def state(self, telegram_uid: int) -> AuthState:
        """Чи є акаунт у людини, яка відкрила застосунок зі свого Telegram."""
        user = await self._users.find_by_telegram(telegram_uid)
        consent = self._users.consent_info()
        if user is not None:
            phone = await self._users.contact_phone(user.id)
            async with self._tx.begin() as tx:
                known = await self._repo(tx).password_hash(user.id) is not None
            return AuthState(
                account="password" if known else "no_password",
                banned=user.status is UserStatus.BANNED,
                phone=phone,
                consent=consent,
            )
        phone = await self._confirmed_phone(telegram_uid)
        owner = await self._users.find_by_phone(phone) if phone else None
        return AuthState(
            account="none",
            banned=await self._users.is_banned(telegram_uid, phone),
            phone=phone,
            phone_taken=owner is not None,
            consent=consent,
        )

    async def share_phone(self, telegram_uid: int, phone: str) -> UserOut | None:
        """Контакт від Telegram. Ще без акаунта — номер чекає на кінець реєстрації (None)."""
        if await self._users.find_by_telegram(telegram_uid) is not None:
            return await self._users.add_phone(telegram_uid, phone)
        e164 = self._users.clean_phone(phone)
        async with self._tx.begin() as tx:
            await self._repo(tx).confirm_phone(telegram_uid, e164, self._clock.now())
        return None

    async def register(self, telegram_uid: int, data: RegistrationIn) -> SessionOut:
        """Реєстрація одним запитом: номер уже підтверджено, решту людина щойно ввела."""
        phone = await self._confirmed_phone(telegram_uid)
        if phone is None:
            raise PhoneRequired("Спершу підтверди номер", field="phone")
        password = self._check(
            data.password.get_secret_value(), phone, data.last_name, data.first_name
        )
        hashed = await asyncio.to_thread(hash_password, password)
        user = await self._users.register(
            telegram_uid,
            last_name=data.last_name,
            first_name=data.first_name,
            middle_name=data.middle_name,
            terms_version=data.terms_version,
            privacy_version=data.privacy_version,
            birth_date=data.birth_date,
            phone=phone,
            mode=data.mode,
            city_code=data.city_code,
        )
        # Окрема транзакція: обірветься тут — акаунт є без пароля, і вхід попросить його поставити.
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await repo.set_password(user.id, hashed, self._clock.now())
            await repo.drop_confirmation(telegram_uid)
            return await self._open(repo, user.id)

    async def reset_password(self, telegram_uid: int, data: NewPasswordIn) -> SessionOut:
        """Перший пароль старого акаунта або новий замість забутого: доказ — свій Telegram."""
        user = await self._users.require_active(telegram_uid)
        hashed = await self._new_hash(user, telegram_uid, data.password.get_secret_value())
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await repo.set_password(user.id, hashed, self._clock.now())
            await repo.delete_sessions(user.id)
            return await self._open(repo, user.id)

    # ------------------------------------------------------------------------- вхід

    async def login(self, data: LoginIn, ip: str | None = None) -> SessionOut:
        """Номер і пароль. Чужий номер і хибний пароль — та сама відповідь і той самий час."""
        phone = "+" + normalize_phone(data.phone)
        key = self._key("phone", phone)
        await self._count_attempt((key, self._config.login_max_attempts), self._ip_limit(ip))
        user = await self._users.find_by_phone(phone)
        stored = None
        if user is not None:
            async with self._tx.begin() as tx:
                stored = await self._repo(tx).password_hash(user.id)
        ok = await asyncio.to_thread(
            verify_password, data.password.get_secret_value(), stored or _DUMMY
        )
        if user is None or stored is None or not ok:
            raise BadCredentials("Номер або пароль не підходить")
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await repo.clear_attempts(key)
            return await self._open(repo, user.id)

    async def authenticate(self, token: str) -> int | None:
        """Telegram ID акаунта цієї сесії або None. Активна сесія сама продовжується."""
        now = self._clock.now()
        hashed = self._token(token)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            session = await repo.session(hashed)
            if session is None or session.expires_at <= now:
                return None
            if now - session.last_used_at > timedelta(days=1):
                await repo.extend_session(hashed, now, self._expires(now))
        user = await self._users.get_by_id(session.user_id)
        return user.telegram_uid if user else None

    async def logout(self, token: str) -> None:
        async with self._tx.begin() as tx:
            await self._repo(tx).delete_session(self._token(token))

    async def change_password(self, telegram_uid: int, token: str, data: ChangePasswordIn) -> None:
        """Зміна в налаштуваннях: інші пристрої виходять, цей лишається."""
        user = await self._users.require_active(telegram_uid)
        key = self._key("user", str(user.id))
        await self._count_attempt((key, self._config.login_max_attempts))
        async with self._tx.begin() as tx:
            stored = await self._repo(tx).password_hash(user.id)
        current = data.current.get_secret_value()
        if not await asyncio.to_thread(verify_password, current, stored or _DUMMY):
            raise BadCredentials("Поточний пароль не підходить", field="current")
        hashed = await self._new_hash(user, telegram_uid, data.password.get_secret_value())
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await repo.set_password(user.id, hashed, self._clock.now())
            await repo.delete_sessions(user.id, keep=self._token(token))
            await repo.clear_attempts(key)

    # -------------------------------------------------------------------- прибирання

    async def forget(self, tx: Tx, user_id: uuid.UUID) -> None:
        """Акаунт видалено (FR-USR-5): пароль і сесії теж."""
        repo = self._repo(tx)
        await repo.delete_password(user_id)
        await repo.delete_sessions(user_id)

    async def purge(self) -> int:
        now = self._clock.now()
        async with self._tx.begin() as tx:
            return await self._repo(tx).purge(
                now=now,
                attempts_before=self._window_start(now),
                phones_before=self._phones_since(now),
            )

    # ---------------------------------------------------------------------- службове

    async def _confirmed_phone(self, telegram_uid: int) -> str | None:
        async with self._tx.begin() as tx:
            return await self._repo(tx).confirmed_phone(
                telegram_uid, self._phones_since(self._clock.now())
            )

    def _check(self, password: str, *personal: str | None) -> str:
        return check_password(
            password, min_length=self._config.password_min_length, personal=personal
        )

    async def _new_hash(self, user: UserOut, telegram_uid: int, password: str) -> str:
        me = await self._users.personal(telegram_uid)
        self._check(password, me.phone, me.last_name, me.first_name, user.display_name)
        return await asyncio.to_thread(hash_password, password)

    async def _open(self, repo: AuthRepository, user_id: uuid.UUID) -> SessionOut:
        now = self._clock.now()
        token = secrets.token_urlsafe(32)
        expires = self._expires(now)
        await repo.add_session(user_id, self._token(token), now, expires)
        return SessionOut(token=token, expires_at=expires)

    async def _count_attempt(self, *limits: tuple[str, int] | None) -> None:
        """Спершу записуємо спробу, тоді рахуємо: паралельні запити ліміт не обійдуть."""
        now = self._clock.now()
        active = [x for x in limits if x is not None]
        async with self._tx.begin() as tx:
            for key, _ in active:
                await self._repo(tx).add_attempt(key, now)
        async with self._tx.begin() as tx:
            for key, limit in active:
                if await self._repo(tx).attempts(key, self._window_start(now)) > limit:
                    raise TooManyAttempts("Забагато спроб")

    def _ip_limit(self, ip: str | None) -> tuple[str, int] | None:
        """Приватна адреса — це проксі, а не людина: за нею не рахуємо, бо закрили б вхід усім."""
        try:
            if ip is None or not ipaddress.ip_address(ip).is_global:
                return None
        except ValueError:
            return None
        return self._key("ip", ip), self._config.login_ip_max_attempts

    def _key(self, kind: str, value: str) -> str:
        return token_hash(f"attempt:{kind}:{value}", self._config.hmac_secret)

    def _token(self, token: str) -> str:
        return token_hash(f"session:{token}", self._config.hmac_secret)

    def _expires(self, now: datetime) -> datetime:
        return now + timedelta(days=self._config.session_ttl_days)

    def _window_start(self, now: datetime) -> datetime:
        return now - timedelta(minutes=self._config.login_window_minutes)

    def _phones_since(self, now: datetime) -> datetime:
        return now - timedelta(hours=self._config.phone_confirmation_hours)


# Хеш випадкового пароля: щоб неіснуючий номер перевірявся так само довго, як справжній.
_DUMMY = hash_password(secrets.token_urlsafe(16))
