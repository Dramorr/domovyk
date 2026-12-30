"""Вхід на справжньому PostgreSQL (ADR 0054): реєстрація, сесії, спроби, прибирання."""

from __future__ import annotations

import asyncio
from datetime import date, timedelta

import pytest
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from domovyk.container import Services
from domovyk.core.clock import FixedClock
from domovyk.core.errors import BadCredentials, TooManyAttempts
from domovyk.domain.users import AppMode
from domovyk.modules.auth.schemas import LoginIn, NewPasswordIn, RegistrationIn
from tests.fakes import PRIVACY_V, TERMS_V

pytestmark = pytest.mark.integration

ME = 42
PHONE = "+380670000001"
PASSWORD = "тихий двір 7"


def _login(password: str = PASSWORD) -> LoginIn:
    return LoginIn(phone=PHONE, password=SecretStr(password))


async def _count(engine: AsyncEngine, table: str) -> int:
    async with engine.connect() as conn:
        return (await conn.scalar(text(f"SELECT count(*) FROM {table}"))) or 0  # noqa: S608


async def test_auth_cycle_db(services: Services, engine: AsyncEngine, it_clock: FixedClock) -> None:
    s = services
    await s.auth.share_phone(ME, "+380670000009")
    await s.auth.share_phone(ME, PHONE)  # передумав — лишається останній номер
    first = await s.auth.register(
        ME,
        RegistrationIn(
            last_name="Коваль",
            first_name="Ірина",
            birth_date=date(1995, 5, 12),
            password=SecretStr(PASSWORD),
            mode=AppMode.TENANT,
            city_code="lviv",
            terms_version=TERMS_V,
            privacy_version=PRIVACY_V,
        ),
    )
    assert await s.auth.authenticate(first.token) == ME
    assert (await s.auth.state(ME)).account == "password"
    assert await _count(engine, "phone_confirmations") == 0
    assert (await s.users.personal(ME)).phone == PHONE

    second = await s.auth.login(_login())
    await s.auth.logout(second.token)
    assert await s.auth.authenticate(second.token) is None
    # Паралельний підбір ліміт не обходить.
    tries = await asyncio.gather(
        *(s.auth.login(_login(f"хибний {i}")) for i in range(8)), return_exceptions=True
    )
    assert {type(e) for e in tries} <= {BadCredentials, TooManyAttempts}
    with pytest.raises(TooManyAttempts):
        await s.auth.login(_login())
    # Забутий пароль — через свій Telegram; старі сесії закриваються.
    new = await s.auth.reset_password(ME, NewPasswordIn(password=SecretStr("липа за вікном")))
    assert await s.auth.authenticate(first.token) is None
    assert await s.auth.authenticate(new.token) == ME

    assert await _count(engine, "user_sessions") == 1
    assert await _count(engine, "login_attempts") > 0
    it_clock.advance(timedelta(days=100))  # і сесія, і вікно спроб давно минули
    assert await s.auth.authenticate(new.token) is None
    assert await s.auth.purge() >= 2
    assert await _count(engine, "user_sessions") == await _count(engine, "login_attempts") == 0

    await s.auth.reset_password(ME, NewPasswordIn(password=SecretStr("липа за вікном")))
    await s.users.delete_account(ME)
    assert await _count(engine, "user_sessions") == await _count(engine, "user_credentials") == 0
