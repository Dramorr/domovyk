from __future__ import annotations

from datetime import datetime, timedelta

import httpx
import pytest

from domovyk.config import Settings
from domovyk.core.clock import FixedClock
from domovyk.interfaces.api.app import create_app
from tests.conftest import make_init_data
from tests.fakes import (
    ADMIN_TG,
    PRIVACY_V,
    TERMS_V,
    FakeDb,
    make_fake_services,
    session_headers,
)


@pytest.fixture
def db() -> FakeDb:
    return FakeDb()


@pytest.fixture
def client(settings: Settings, clock: FixedClock, db: FakeDb) -> httpx.AsyncClient:
    services, _ = make_fake_services(db)
    app = create_app(settings, clock=clock, services=services)
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://api.test")


def _tma(now: datetime, user_id: int = 42) -> dict[str, str]:
    """Доказ Telegram — лише для реєстрації й нового пароля."""
    return {"Authorization": f"tma {make_init_data(now - timedelta(seconds=30), user_id=user_id)}"}


async def _join(db: FakeDb, tg: int = 42, name: str = "Соломія") -> dict[str, str]:
    """Готовий акаунт з відкритою сесією."""
    services, _ = make_fake_services(db)
    await services.users.register(tg, name, terms_version=TERMS_V, privacy_version=PRIVACY_V)
    return session_headers(db, tg)


async def test_health(client: httpx.AsyncClient) -> None:
    r = await client.get("/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


REG = {
    "last_name": "Коваль",
    "first_name": "Соломія",
    "birth_date": "1995-06-01",
    "password": "тихий двір 7",
    "mode": "tenant",
    "city_code": "lviv",
    "terms_version": TERMS_V,
    "privacy_version": PRIVACY_V,
}
PHONE = "+380670000001"


async def test_telegram_alone_does_not_let_in(
    client: httpx.AsyncClient, now: datetime, db: FakeDb
) -> None:
    """ADR 0054: у застосунок пускає сесія Домовика, а не підпис Telegram."""
    await _join(db)
    for headers in ({}, _tma(now), {"Authorization": "Bearer nope"}):
        assert (await client.get("/api/v1/me", headers=headers)).status_code == 401
    assert (await client.get("/api/v1/leases", headers=_tma(now))).status_code == 401
    r = await client.get("/api/v1/me", headers=session_headers(db))
    assert r.status_code == 200 and r.json()["user"]["display_name"] == "Соломія"


async def test_auth_state_rejects_bad_signature(client: httpx.AsyncClient, now: datetime) -> None:
    data = make_init_data(now, bot_token="999:other")
    r = await client.get("/api/v1/auth/state", headers={"Authorization": f"tma {data}"})
    assert (r.status_code, r.json()["detail"]) == (401, "bad_signature")


async def test_register_login_logout(client: httpx.AsyncClient, now: datetime, db: FakeDb) -> None:
    r = await client.get("/api/v1/auth/state", headers=_tma(now))
    assert r.json()["account"] == "none" and r.json()["consent"]["terms_version"] == TERMS_V
    assert (await client.get("/api/v1/cities")).status_code == 200  # місто обирають до входу
    r = await client.post("/api/v1/auth/register", json=REG, headers=_tma(now))
    assert (r.status_code, r.json()["error"]) == (403, "phone_required")

    services, _ = make_fake_services(db)
    await services.auth.share_phone(42, PHONE)
    r = await client.post(
        "/api/v1/auth/register", json={**REG, "password": "12345678"}, headers=_tma(now)
    )
    assert (r.status_code, r.json()) == (
        422,
        {"error": "weak_password", "field": "password", "reason": "common"},
    )
    r = await client.post("/api/v1/auth/register", json=REG, headers=_tma(now))
    assert r.status_code == 201, r.text
    first = {"Authorization": f"Bearer {r.json()['token']}"}
    me = (await client.get("/api/v1/me", headers=first)).json()["user"]
    assert me["has_phone"] and me["has_name"] and me["mode"] == "tenant"
    assert (await client.get("/api/v1/me/personal", headers=first)).json()["city_code"] == "lviv"

    # Вхід без жодного Telegram: номер і пароль, номер можна писати як звик.
    r = await client.post(
        "/api/v1/auth/login", json={"phone": "067 000 00 01", "password": REG["password"]}
    )
    second = {"Authorization": f"Bearer {r.json()['token']}"}
    assert r.status_code == 200 and (await client.get("/api/v1/me", headers=second)).is_success
    assert (await client.post("/api/v1/auth/logout", headers=second)).status_code == 204
    assert (await client.get("/api/v1/me", headers=second)).status_code == 401
    assert (await client.get("/api/v1/me", headers=first)).is_success


async def test_login_attempts_are_limited(client: httpx.AsyncClient) -> None:
    body = {"phone": PHONE, "password": "не той пароль"}
    for _ in range(5):
        r = await client.post("/api/v1/auth/login", json=body)
        assert (r.status_code, r.json()["error"]) == (403, "bad_credentials")
    r = await client.post("/api/v1/auth/login", json=body)
    assert (r.status_code, r.json()["error"]) == (429, "too_many_attempts")


async def test_profile_endpoints(client: httpx.AsyncClient, db: FakeDb) -> None:
    h = await _join(db)
    r = await client.put(
        "/api/v1/me/tenant-profile",
        json={"about": "Студентка", "household_size": 1, "has_pets": True, "pets_details": "кіт"},
        headers=h,
    )
    assert r.status_code == 200
    r = await client.get("/api/v1/me/tenant-profile", headers=h)
    assert r.json()["pets_details"] == "кіт"
    r = await client.put("/api/v1/me/tenant-profile", json={"household_size": 50}, headers=h)
    assert r.status_code == 422
    r = await client.patch("/api/v1/me", json={"display_name": "Соля"}, headers=h)
    assert r.json()["display_name"] == "Соля"


async def test_feedback_endpoint(client: httpx.AsyncClient, db: FakeDb) -> None:
    h = await _join(db)
    r = await client.post("/api/v1/feedback", json={"text": "Привіт"}, headers=h)
    assert r.status_code == 503  # адміна ще немає — не вдаємо, що передали
    await _join(db, ADMIN_TG, "Модератор")
    r = await client.post("/api/v1/feedback", json={"text": "Привіт"}, headers=h)
    assert r.status_code == 204
    r = await client.post("/api/v1/feedback", json={"text": " "}, headers=h)
    assert (r.status_code, r.json()["field"]) == (422, "text")


async def test_delete_account(client: httpx.AsyncClient, now: datetime, db: FakeDb) -> None:
    h = await _join(db)
    assert (await client.delete("/api/v1/me", headers=h)).status_code == 204
    assert (await client.get("/api/v1/me", headers=h)).status_code == 401
    state = (await client.get("/api/v1/auth/state", headers=_tma(now))).json()
    assert state["account"] == "none"


async def test_banned_user_gets_403(client: httpx.AsyncClient, now: datetime, db: FakeDb) -> None:
    h = await _join(db)
    await _join(db, ADMIN_TG, "Модератор")
    services, _ = make_fake_services(db)
    await services.users.ban(ADMIN_TG, 42, "посередник")

    assert (await client.get("/api/v1/me", headers=h)).json()["user"]["status"] == "banned"
    assert (await client.get("/api/v1/auth/state", headers=_tma(now))).json()["banned"] is True
    r = await client.get("/api/v1/me/tenant-profile", headers=h)
    assert (r.status_code, r.json()["error"]) == (403, "banned")


async def test_cors_allows_only_configured_origin(client: httpx.AsyncClient) -> None:
    ok = await client.options(
        "/api/v1/me",
        headers={"Origin": "https://example.test", "Access-Control-Request-Method": "GET"},
    )
    assert ok.headers.get("access-control-allow-origin") == "https://example.test"
    bad = await client.options(
        "/api/v1/me",
        headers={"Origin": "https://evil.test", "Access-Control-Request-Method": "GET"},
    )
    assert "access-control-allow-origin" not in bad.headers


async def test_personal_data_and_avatar_api(client: httpx.AsyncClient, db: FakeDb) -> None:
    """ADR 0016: персональні дані (лише свої) і аватар, який бачать інші."""
    import io

    from PIL import Image

    h = await _join(db)
    r = await client.put(
        "/api/v1/me/personal",
        json={"last_name": "Шевченко", "first_name": "Соломія", "birth_date": "2012-01-01"},
        headers=h,
    )
    assert (r.status_code, r.json()["error"]) == (422, "too_young")
    r = await client.put(
        "/api/v1/me/personal",
        json={
            "last_name": "Шевченко",
            "first_name": "Соломія",
            "birth_date": "1995-06-01",
            "city_code": "lviv",
        },
        headers=h,
    )
    assert r.status_code == 200 and r.json()["city_code"] == "lviv"

    img = io.BytesIO()
    Image.new("RGB", (600, 600), (30, 77, 59)).save(img, "JPEG")
    r = await client.put(
        "/api/v1/me/avatar", files={"file": ("me.jpg", img.getvalue(), "image/jpeg")}, headers=h
    )
    assert r.status_code == 200 and r.json()["avatar_version"]
    me_id = r.json()["id"]

    other = await _join(db, 77, "Ірина")
    r = await client.get(f"/api/v1/users/{me_id}/avatar", headers=other)
    assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg"

    assert (await client.delete("/api/v1/me/avatar", headers=h)).json()["avatar_version"] is None
    assert (await client.get(f"/api/v1/users/{me_id}/avatar", headers=other)).status_code == 404
