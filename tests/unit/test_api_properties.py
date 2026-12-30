"""API об'єктів, власності й модерації (M2) через ASGI-транспорт на фейках."""

from __future__ import annotations

import httpx
import pytest

from domovyk.config import Settings
from domovyk.core.clock import FixedClock
from domovyk.interfaces.api.app import create_app
from tests.fakes import ADMIN_TG, PRIVACY_V, TERMS_V, FakeDb, make_fake_services, session_headers
from tests.fakes_properties import PDF

OWNER = 42


@pytest.fixture
def db() -> FakeDb:
    return FakeDb()


@pytest.fixture
async def client(settings: Settings, clock: FixedClock, db: FakeDb) -> httpx.AsyncClient:
    services, _ = make_fake_services(db, clock=clock)
    for tg in (ADMIN_TG, OWNER):
        await services.users.register(tg, "Тарас", terms_version=TERMS_V, privacy_version=PRIVACY_V)
        await services.users.add_phone(tg, f"+38067{tg:07d}")
    app = create_app(settings, clock=clock, services=services)
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://api.test")


FLAT = {
    "kind": "apartment",
    "address": {"street": "вул. Шевченка", "house_number": "12"},
    "apartment": "5",
    "rooms": 2,
    "area": "54",
}


async def test_property_lifecycle(client: httpx.AsyncClient, db: FakeDb) -> None:
    h = session_headers(db)
    r = await client.get("/api/v1/addresses", params={"q": "Шевченка 12"}, headers=h)
    assert r.status_code == 200 and r.json()[0]["house_number"] == "12"

    r = await client.post("/api/v1/properties", json=FLAT, headers=h)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    assert r.json()["units"][0]["kind"] == "entire"

    r = await client.post("/api/v1/properties", json=FLAT, headers=h)
    assert (r.status_code, r.json()["error"]) == (409, "property_already_yours")

    r = await client.put(
        f"/api/v1/properties/{pid}", json={"rooms": 3, "floor": 4, "entrance": "1"}, headers=h
    )
    assert r.json()["rooms"] == 3

    # Кімнати поки не здаємо (ADR 0013): ендпоїнта немає.
    r = await client.post(f"/api/v1/properties/{pid}/rooms", json={"name": "Мала"}, headers=h)
    assert r.status_code in (404, 405)

    assert len((await client.get("/api/v1/properties", headers=h)).json()) == 1
    r = await client.delete(f"/api/v1/properties/{pid}", headers=h)
    assert r.status_code == 204


async def test_ownership_flow_with_moderation(client: httpx.AsyncClient, db: FakeDb) -> None:
    h, admin = session_headers(db), session_headers(db, ADMIN_TG)
    pid = (await client.post("/api/v1/properties", json=FLAT, headers=h)).json()["id"]

    r = await client.post(
        f"/api/v1/properties/{pid}/ownership/documents",
        files={"file": ("довідка.pdf", PDF, "application/pdf")},
        headers=h,
    )
    assert r.status_code == 201, r.text
    assert r.json()["verification"]["status"] == "draft"

    r = await client.post(
        f"/api/v1/properties/{pid}/ownership/documents",
        files={"file": ("photo.jpg", b"\xff\xd8", "image/jpeg")},
        headers=h,
    )
    assert (r.status_code, r.json()) == (422, {"error": "invalid_input", "field": "file"})

    r = await client.post(f"/api/v1/properties/{pid}/ownership/submit", headers=h)
    assert r.json()["ownership_status"] == "pending"

    # Не модератор — без доступу до черги.
    r = await client.get("/api/v1/moderation/ownership", headers=h)
    assert (r.status_code, r.json()["error"]) == (403, "not_staff")

    assert (await client.get("/api/v1/moderation/summary", headers=admin)).json() == {
        "ownership_pending": 1,
        "signatures_pending": 0,
    }
    queue = (await client.get("/api/v1/moderation/ownership", headers=admin)).json()
    vid = queue[0]["verification_id"]
    assert queue[0]["owner"]["display_name"] == "Тарас"

    # Розбір довідки — лише модератору; заглушка PDF довідкою не є (ADR 0055).
    r = await client.get(f"/api/v1/moderation/ownership/{vid}/reading", headers=h)
    assert (r.status_code, r.json()["error"]) == (403, "not_staff")
    r = await client.get(f"/api/v1/moderation/ownership/{vid}/reading", headers=admin)
    assert [d["recognized"] for d in r.json()["documents"]] == [False]

    r = await client.post(f"/api/v1/moderation/ownership/{vid}/send-documents", headers=admin)
    assert r.json() == {"sent": 1}

    r = await client.post(
        f"/api/v1/moderation/ownership/{vid}/approve", json={"owner_name": "Т"}, headers=admin
    )
    assert (r.status_code, r.json()["field"]) == (422, "owner_name")
    r = await client.post(
        f"/api/v1/moderation/ownership/{vid}/approve",
        json={"owner_name": "Шевченко Тарас"},
        headers=admin,
    )
    assert r.json()["property"]["ownership_status"] == "verified"

    r = await client.get(f"/api/v1/properties/{pid}/ownership", headers=h)
    assert r.json()["ownership_status"] == "verified"


async def test_foreign_property_is_404(client: httpx.AsyncClient, db: FakeDb) -> None:
    pid = (await client.post("/api/v1/properties", json=FLAT, headers=session_headers(db))).json()[
        "id"
    ]
    r = await client.get(f"/api/v1/properties/{pid}", headers=session_headers(db, ADMIN_TG))
    assert r.status_code == 404


async def test_dev_verify_disabled_by_default(client: httpx.AsyncClient, db: FakeDb) -> None:
    pid = (await client.post("/api/v1/properties", json=FLAT, headers=session_headers(db))).json()[
        "id"
    ]
    r = await client.post(
        f"/api/v1/properties/{pid}/ownership/dev-verify", headers=session_headers(db)
    )
    assert r.status_code == 403


async def test_profile_endpoint(client: httpx.AsyncClient, db: FakeDb) -> None:
    h = session_headers(db)
    pid = (await client.post("/api/v1/properties", json=FLAT, headers=h)).json()["id"]
    r = await client.put(
        f"/api/v1/properties/{pid}/details",
        json={"heating": "individual_gas", "pets": "cats", "utilities_winter_uah": 2500},
        headers=h,
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["details"]["heating"] == "individual_gas"
    assert body["completeness"]["level"] == "low"
    assert "heating" not in body["completeness"]["missing_important"]
    r = await client.put(f"/api/v1/properties/{pid}/details", json={"heating": "дрова"}, headers=h)
    assert r.status_code == 422


async def test_lease_endpoints(client: httpx.AsyncClient, db: FakeDb) -> None:
    from domovyk.domain.properties import OwnershipStatus

    h = session_headers(db)
    pid = (await client.post("/api/v1/properties", json=FLAT, headers=h)).json()["id"]
    lease_body = {
        "property_id": pid,
        "start_date": "2026-12-01",
        "months": 11,
        "rent_amount": 18000,
        "rent_due_day": 5,
        "pay_method": "cash",
    }
    r = await client.post("/api/v1/leases", json=lease_body, headers=h)
    assert (r.status_code, r.json()["error"]) == (403, "ownership_not_verified")

    import uuid as _uuid

    db.prop.properties[_uuid.UUID(pid)].ownership = OwnershipStatus.VERIFIED
    r = await client.post("/api/v1/leases", json=lease_body, headers=h)
    assert r.status_code == 201, r.text
    lease_id, token = r.json()["lease"]["id"], r.json()["invite"]["token"]

    tenant = session_headers(db, ADMIN_TG)
    r = await client.get(f"/api/v1/invites/{token}", headers=tenant)
    assert r.json()["valid"] is True
    r = await client.post(f"/api/v1/invites/{token}/accept", headers=tenant)
    assert r.json()["my_role"] == "responsible"
    r = await client.post(f"/api/v1/invites/{token}/accept", headers=tenant)
    assert (r.status_code, r.json()["error"], r.json()["reason"]) == (409, "invite_invalid", "used")

    r = await client.post(
        f"/api/v1/leases/{lease_id}/messages", json={"body": "Привіт!"}, headers=tenant
    )
    assert r.status_code == 201
    page = (await client.get(f"/api/v1/leases/{lease_id}/messages", headers=h)).json()
    assert page["messages"][-1]["body"] == "Привіт!"
    r = await client.post(f"/api/v1/leases/{lease_id}/accept-terms", headers=tenant)
    assert r.json()["status"] == "awaiting_signatures"
    r = await client.put(
        f"/api/v1/leases/{lease_id}/notifications",
        json={"chat_message": False, "lease_update": True, "quiet_from": 23, "quiet_to": 7},
        headers=tenant,
    )
    assert r.json()["quiet_from"] == 23
    assert len((await client.get("/api/v1/leases", headers=tenant)).json()) == 1
    r = await client.get("/api/v1/me/attention", headers=tenant)
    assert r.status_code == 200 and set(r.json()) == {"landlord", "tenant"}
