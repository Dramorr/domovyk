"""Власний вхід Домовика: пароль, сесії, спроби (FR-USR-9, ADR 0054). Лише вигадані дані."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from unittest.mock import AsyncMock

import pytest
from pydantic import SecretStr

from domovyk.container import Services
from domovyk.core.clock import FixedClock
from domovyk.core.errors import (
    AccountInactive,
    BadCredentials,
    Banned,
    Conflict,
    ConsentOutdated,
    PhoneRequired,
    TooManyAttempts,
    TooYoung,
    WeakPassword,
)
from domovyk.core.passwords import hash_password, verify_password
from domovyk.domain.passwords import check_password
from domovyk.domain.users import AppMode, UserStatus
from domovyk.interfaces.telegram.handlers import make_router
from domovyk.interfaces.telegram.texts import uk
from domovyk.modules.auth.schemas import (
    ChangePasswordIn,
    LoginIn,
    NewPasswordIn,
    RegistrationIn,
)
from tests.fakes import ADMIN_TG, PRIVACY_V, TERMS_V, FakeDb, make_fake_services

ME, OTHER = 42, 43
PHONE = "+380670000001"
PASSWORD = "тихий двір 7"
NEW = "липа за вікном"


def _reg(**kw: object) -> RegistrationIn:
    values: dict[str, object] = {
        "last_name": "Коваль",
        "first_name": "Ірина",
        "birth_date": date(1995, 5, 12),
        "password": PASSWORD,
        "mode": AppMode.TENANT,
        "city_code": "lviv",
        "terms_version": TERMS_V,
        "privacy_version": PRIVACY_V,
    }
    return RegistrationIn.model_validate(values | kw)


def _login(password: str = PASSWORD, phone: str = PHONE) -> LoginIn:
    return LoginIn(phone=phone, password=SecretStr(password))


@pytest.fixture
def clock() -> FixedClock:
    return FixedClock(datetime(2026, 11, 7, 10, tzinfo=UTC))


@pytest.fixture
def env(clock: FixedClock) -> tuple[Services, FakeDb]:
    return make_fake_services(clock=clock)


async def _joined(s: Services, tg: int = ME, phone: str = PHONE) -> str:
    await s.auth.share_phone(tg, phone)
    return (await s.auth.register(tg, _reg())).token


# ------------------------------------------------------------------ пароль


@pytest.mark.real_hash
def test_hash_is_salted_and_verifies() -> None:
    one, two = hash_password(PASSWORD), hash_password(PASSWORD)
    assert one != two and PASSWORD not in one
    assert verify_password(PASSWORD, one) and not verify_password(PASSWORD + " ", one)
    assert not verify_password(PASSWORD, "сміття")


@pytest.mark.parametrize(
    ("bad", "reason"),
    [
        ("коротк7", "short"),
        ("a" * 129, "long"),
        ("11111111", "common"),
        ("12345678", "common"),
        ("qwer1234", None),
        ("12341234", "common"),
        ("Password1!", "common"),
        ("йцукенгшщз", "common"),
        ("Львів2026", "common"),
        ("0670000001", "personal"),
        ("380670000001", "personal"),
        ("Коваль1995", "personal"),
        ("тихий двір 7", None),
        ("correct horse", None),
    ],
)
def test_password_rules(bad: str, reason: str | None) -> None:
    if reason is None:
        assert check_password(bad, min_length=8, personal=(PHONE, "Коваль", None)) == bad
        return
    with pytest.raises(WeakPassword) as e:
        check_password(bad, min_length=8, personal=(PHONE, "Коваль", None))
    assert e.value.details["reason"] == reason


# -------------------------------------------------------------- реєстрація


async def test_registration_needs_confirmed_phone(
    env: tuple[Services, FakeDb], clock: FixedClock
) -> None:
    s, db = env
    with pytest.raises(PhoneRequired):
        await s.auth.register(ME, _reg())
    assert await s.auth.share_phone(ME, "380 67 000 00 01") is None  # акаунта ще немає
    state = await s.auth.state(ME)
    assert (state.account, state.phone, state.phone_taken) == ("none", PHONE, False)
    clock.advance(timedelta(hours=25))  # закинув і повернувся за добу — номер треба ще раз
    assert (await s.auth.state(ME)).phone is None
    with pytest.raises(PhoneRequired):
        await s.auth.register(ME, _reg())
    assert not db.users


async def test_registration_creates_whole_account(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    token = await _joined(s)
    assert await s.auth.authenticate(token) == ME
    user = await s.users.require_active(ME)
    assert user.has_phone and user.has_name and user.mode is AppMode.TENANT
    assert user.display_name == "Ірина"
    me = await s.users.personal(ME)
    assert (me.middle_name, me.city_code, me.phone) == (None, "lviv", PHONE)
    assert (await s.auth.state(ME)).account == "password"
    assert not db.auth.phones  # підтвердження відпрацювало
    assert PASSWORD not in str(db.auth.passwords) and token not in str(db.auth.sessions)


async def test_registration_errors_leave_nothing(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    await s.auth.share_phone(ME, PHONE)
    for error, data in (
        (WeakPassword, _reg(password="12345678")),
        (TooYoung, _reg(birth_date=date(2015, 1, 1))),
        (ConsentOutdated, _reg(terms_version="old")),
    ):
        with pytest.raises(error):
            await s.auth.register(ME, data)
    assert not db.users and not db.auth.passwords
    assert (await s.auth.state(ME)).phone == PHONE  # номер підтверджувати вдруге не треба


async def test_taken_phone_leads_to_login(env: tuple[Services, FakeDb]) -> None:
    s, _ = env
    await _joined(s)
    await s.auth.share_phone(OTHER, PHONE)  # той самий номер з іншого Telegram
    assert (await s.auth.state(OTHER)).phone_taken
    with pytest.raises(Conflict):
        await s.auth.register(OTHER, _reg())
    # Увійти в наявний акаунт можна з будь-якого Telegram: акаунт — Домовика.
    assert await s.auth.authenticate((await s.auth.login(_login())).token) == ME


async def test_banned_phone_cannot_register(env: tuple[Services, FakeDb]) -> None:
    """FR-USR-2: забанений номер під новим Telegram — акаунта не буде, новий Telegram теж у бані."""
    s, db = env
    await _joined(s)
    await s.users.register(ADMIN_TG, "Адмін", terms_version=TERMS_V, privacy_version=PRIVACY_V)
    await s.users.ban(ADMIN_TG, ME, "посередник")
    await s.auth.share_phone(OTHER, PHONE)
    assert (await s.auth.state(OTHER)).banned
    for _ in range(2):
        with pytest.raises(Banned):
            await s.auth.register(OTHER, _reg())
    assert [b.reason for b in db.bans] == ["посередник", "reregistration_attempt"]
    assert await s.users.is_banned(OTHER, None)


# -------------------------------------------------------------------- вхід


async def test_login_same_error_for_unknown_phone_and_bad_password(
    env: tuple[Services, FakeDb],
) -> None:
    s, _ = env
    await _joined(s)
    for data in (_login("хибний пароль"), _login(phone="+380670000009"), _login(phone="щось")):
        with pytest.raises(BadCredentials) as e:
            await s.auth.login(data)
        assert e.value.details == {}


async def test_attempts_limit_and_window(env: tuple[Services, FakeDb], clock: FixedClock) -> None:
    s, _ = env
    await _joined(s)
    for _ in range(5):
        with pytest.raises(BadCredentials):
            await s.auth.login(_login("хибний пароль"))
    with pytest.raises(TooManyAttempts):  # правильний пароль теж зачекає
        await s.auth.login(_login())
    clock.advance(timedelta(minutes=16))
    await s.auth.login(_login())
    for _ in range(4):  # успішний вхід обнулив лічильник
        with pytest.raises(BadCredentials):
            await s.auth.login(_login("хибний пароль"))
    await s.auth.login(_login())


async def test_ip_limit_ignores_proxy_address(env: tuple[Services, FakeDb]) -> None:
    s, _ = env
    for i in range(50):
        with pytest.raises(BadCredentials):
            await s.auth.login(_login(phone=f"+3806700{i:05d}"), "8.8.8.8")
    with pytest.raises(TooManyAttempts):
        await s.auth.login(_login(phone="+380679999999"), "8.8.8.8")
    for ip in ("172.18.0.5", "testclient", None):  # адреса проксі спільна для всіх
        with pytest.raises(BadCredentials):
            await s.auth.login(_login(phone="+380679999998"), ip)


# ------------------------------------------------------------------ сесії


async def test_session_slides_and_expires(env: tuple[Services, FakeDb], clock: FixedClock) -> None:
    s, _ = env
    token = await _joined(s)
    for _ in range(3):  # відкриває раз на два місяці — лишається всередині
        clock.advance(timedelta(days=60))
        assert await s.auth.authenticate(token) == ME
    clock.advance(timedelta(days=91))
    assert await s.auth.authenticate(token) is None
    assert await s.auth.purge() == 1


async def test_logout_closes_only_this_device(env: tuple[Services, FakeDb]) -> None:
    s, _ = env
    phone, laptop = await _joined(s), (await s.auth.login(_login())).token
    await s.auth.logout(laptop)
    assert await s.auth.authenticate(laptop) is None
    assert await s.auth.authenticate(phone) == ME


async def test_change_password(env: tuple[Services, FakeDb]) -> None:
    s, _ = env
    here, there = await _joined(s), (await s.auth.login(_login())).token
    wrong = ChangePasswordIn(current=SecretStr("хибний пароль"), password=SecretStr(NEW))
    with pytest.raises(BadCredentials) as e:
        await s.auth.change_password(ME, here, wrong)
    assert e.value.details["field"] == "current"
    good = ChangePasswordIn(current=SecretStr(PASSWORD), password=SecretStr(NEW))
    await s.auth.change_password(ME, here, good)
    assert await s.auth.authenticate(here) == ME
    assert await s.auth.authenticate(there) is None  # інші пристрої вийшли
    with pytest.raises(BadCredentials):
        await s.auth.login(_login())
    await s.auth.login(_login(NEW))


async def test_forgotten_password_through_own_telegram(env: tuple[Services, FakeDb]) -> None:
    s, _ = env
    old = await _joined(s)
    new = await s.auth.reset_password(ME, NewPasswordIn(password=SecretStr(NEW)))
    assert await s.auth.authenticate(new.token) == ME
    assert await s.auth.authenticate(old) is None
    await s.auth.login(_login(NEW))


async def test_old_account_sets_first_password(env: tuple[Services, FakeDb]) -> None:
    """Акаунти, створені до власного входу: пароля ще немає — ставлять один раз."""
    s, _ = env
    await s.users.register(ME, "Ірина", terms_version=TERMS_V, privacy_version=PRIVACY_V)
    await s.users.add_phone(ME, PHONE)
    assert (await s.auth.state(ME)).account == "no_password"
    with pytest.raises(BadCredentials):
        await s.auth.login(_login())
    await s.auth.reset_password(ME, NewPasswordIn(password=SecretStr(PASSWORD)))
    assert (await s.auth.state(ME)).account == "password"
    await s.auth.login(_login())


async def test_deleted_account_leaves_no_way_in(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    token = await _joined(s)
    await s.users.delete_account(ME)
    assert await s.auth.authenticate(token) is None
    assert not db.auth.passwords and not db.auth.sessions
    assert next(iter(db.users.values())).status is UserStatus.DELETED
    with pytest.raises(BadCredentials):
        await s.auth.login(_login())


# --------------------------------------------------------------------- бот


@pytest.mark.parametrize(
    ("result", "answer"),
    [
        (None, uk.PHONE_SAVED),
        (Banned(), uk.ACCOUNT_BANNED),
        (AccountInactive(), uk.ACCOUNT_INACTIVE),
        (Conflict(), uk.PHONE_TAKEN),
    ],
)
async def test_bot_takes_contact_before_registration(result: Exception | None, answer: str) -> None:
    router = make_router("https://example.test/")
    contact = next(h.callback for h in router.message.handlers if h.callback.__name__ == "contact")
    message, auth = AsyncMock(), AsyncMock()
    message.from_user.id = message.contact.user_id = ME
    message.contact.phone_number = PHONE
    auth.share_phone.side_effect = result
    await contact(message, auth)
    auth.share_phone.assert_awaited_once_with(ME, PHONE)
    assert message.answer.await_args_list[0].args[0] == answer
