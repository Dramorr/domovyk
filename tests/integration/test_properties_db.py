"""Модуль properties на справжньому Postgres + PostGIS: запити й обмеження схеми."""

from __future__ import annotations

from datetime import timedelta
from decimal import Decimal

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from domovyk.container import Services
from domovyk.core.clock import FixedClock
from domovyk.core.errors import DuplicateAddress
from domovyk.core.tx import SqlTx
from domovyk.domain.properties import OwnershipStatus, PropertyKind
from domovyk.interfaces.telegram.notifications import make_renderer
from domovyk.modules.properties.repository import SqlPropertiesRepository
from domovyk.modules.properties.schemas import AddressIn, PropertyCreate, RoomIn
from tests.fakes import ADMIN_TG, PRIVACY_V, TERMS_V
from tests.fakes_properties import PDF, FakeNotifier

pytestmark = pytest.mark.integration

OWNER, OTHER = 42, 43


async def _user(s: Services, tg: int) -> None:
    await s.users.register(tg, "Тарас", terms_version=TERMS_V, privacy_version=PRIVACY_V)
    await s.users.add_phone(tg, f"+38067{tg:07d}")


def _flat(house: str = "12", apt: str | None = "5", lat: float | None = 49.84) -> PropertyCreate:
    return PropertyCreate(
        kind=PropertyKind.APARTMENT,
        address=AddressIn(
            street="вулиця Тараса Шевченка",
            house_number=house,
            district="Шевченківський район",
            lat=lat,
            lon=24.03 if lat else None,
        ),
        apartment=apt,
        rooms=2,
        area=Decimal("54.5"),
    )


async def test_full_ownership_cycle(
    services: Services, engine: AsyncEngine, it_clock: FixedClock
) -> None:
    s = services
    for tg in (ADMIN_TG, OWNER, OTHER):
        await _user(s, tg)

    prop = await s.properties.create_property(OWNER, _flat())
    assert prop.has_location and prop.district == "Шевченківський район"
    assert prop.area == Decimal("54.5")
    # Друга квартира в тому ж будинку — той самий будинок і район.
    second = await s.properties.create_property(OWNER, _flat(apt="6", lat=None))
    assert second.has_location
    prop = await s.properties.add_room(OWNER, prop.id, RoomIn(name="Кімната з балконом"))
    assert len(prop.units) == 2

    # ADR 0024: неперевірений об'єкт адресу не тримає — інший може заявити ту саму квартиру.
    rival = await s.properties.create_property(OTHER, _flat(house="12"))

    await s.properties.upload_document(OWNER, prop.id, "довідка.pdf", PDF)
    await s.properties.upload_document(OWNER, prop.id, "довіреність.pdf", PDF)
    submitted = await s.properties.submit_ownership(OWNER, prop.id)
    assert submitted.verification is not None
    vid = submitted.verification.id

    queue = await s.properties.verification_queue(ADMIN_TG)
    assert [(q.verification_id, q.documents_count) for q in queue] == [(vid, 2)]
    assert queue[0].owner.properties_count == 2

    case = await s.properties.approve(ADMIN_TG, vid, "Шевченко Тарас Григорович")
    assert case.property.ownership_status is OwnershipStatus.VERIFIED
    # Підтвердили — заявку конкурента знято, а нова на ту саму адресу вже блокується.
    assert [p.id for p in await s.properties.list_mine(OTHER)] == []
    assert rival.id not in [p.id for p in await s.properties.list_mine(OWNER)]
    with pytest.raises(DuplicateAddress):
        await s.properties.create_property(OTHER, _flat(house="12"))

    notifier = FakeNotifier()
    sent = await s.notifications.send_pending(make_renderer("https://x.test/app/"), notifier)
    # модератору — черга й тривога про дубль, власнику — результат, конкуренту — «прибрано»
    assert sent == 4
    assert {m.chat_id for m in notifier.messages} == {ADMIN_TG, OWNER, OTHER}

    # Стрічка (дзвіночок): власник бачить своє доставлене, після відкриття — прочитане.
    feed = await s.notifications.feed(OWNER)
    assert [e.type for e in feed] == ["ownership_verified"] and not feed[0].read
    assert await s.notifications.unread_count(OWNER) == 1
    await s.notifications.mark_all_read(OWNER)
    assert await s.notifications.unread_count(OWNER) == 0
    assert await s.notifications.unread_count(ADMIN_TG) == 2

    assert all(d.deleted for d in case.verification.documents)  # ADR 0029: одразу
    assert await s.properties.purge_documents() == 0

    async with engine.connect() as conn:
        signals = (await conn.execute(text("SELECT signal_type FROM risk_signals"))).scalars()
        assert list(signals) == ["duplicate_address"]
        actions = list(
            (await conn.execute(text("SELECT action FROM audit_log ORDER BY id"))).scalars()
        )
        assert actions[-1] == "ownership.approve"
        deleted = await conn.scalar(
            text("SELECT count(*) FROM verification_documents WHERE deleted_at IS NOT NULL")
        )
        assert deleted == 2
        # Район з адреси геокодера — той самий рядок, що й з міграції 0018, без дубля.
        districts = await conn.scalar(
            text("SELECT count(*) FROM districts WHERE name = 'Шевченківський район'")
        )
        assert districts == 1


async def test_chat_copies_db(
    services: Services, engine: AsyncEngine, it_clock: FixedClock
) -> None:
    """Копії документів у чаті: живі — лишаються, застарілі й осиротілі — прибираємо."""
    await _user(services, OWNER)
    prop = await services.properties.create_property(OWNER, _flat())
    out = await services.properties.upload_document(OWNER, prop.id, "довідка.pdf", PDF)
    assert out.verification is not None
    vid = out.verification.id
    now = it_clock.now()
    async with AsyncSession(engine) as session, session.begin():
        repo = SqlPropertiesRepository(SqlTx(session))
        await repo.add_chat_copy(vid, ADMIN_TG, 1, now)
        await repo.add_chat_copy(vid, ADMIN_TG, 2, now - timedelta(hours=30))
        stale = await repo.chat_copies_to_remove(now - timedelta(hours=24))
        assert [c.message_id for c in stale] == [2]
        await repo.delete_chat_copy(stale[0].id)
    await services.properties.delete_property(OWNER, prop.id)
    async with AsyncSession(engine) as session, session.begin():
        repo = SqlPropertiesRepository(SqlTx(session))
        orphans = await repo.chat_copies_to_remove(now - timedelta(hours=24))
        assert [c.message_id for c in orphans] == [1]


async def test_db_constraints(services: Services, engine: AsyncEngine) -> None:
    await _user(services, OWNER)
    await _user(services, OTHER)
    other_user = await services.users.find_by_telegram(OTHER)
    assert other_user is not None
    prop = await services.properties.create_property(OWNER, _flat())
    async with engine.connect() as conn:
        # Квартира без номера — CHECK.
        with pytest.raises(IntegrityError):
            await conn.execute(
                text(
                    "INSERT INTO properties (owner_user_id, kind, building_id, rooms) "
                    "SELECT owner_user_id, 'apartment', building_id, 1 FROM properties LIMIT 1"
                )
            )
        await conn.rollback()
        # Другий «весь об'єкт» — унікальний індекс.
        with pytest.raises(IntegrityError):
            await conn.execute(
                text("INSERT INTO units (property_id, kind, name) VALUES (:p, 'entire', '')"),
                {"p": prop.id},
            )
        await conn.rollback()
        # Дві відкриті перевірки одного об'єкта — унікальний індекс.
        insert = text(
            "INSERT INTO user_verifications (user_id, kind, status, property_id) "
            "VALUES (:u, 'ownership', 'draft', :p)"
        )
        await conn.execute(insert, {"u": prop.owner_user_id, "p": prop.id})
        with pytest.raises(IntegrityError):
            await conn.execute(insert, {"u": prop.owner_user_id, "p": prop.id})
        await conn.rollback()
        # ADR 0024: той самий власник на тій самій адресі двічі — унікальний індекс.
        copy = text(
            "INSERT INTO properties (owner_user_id, kind, building_id, apartment_number, "
            "apartment_number_norm, rooms, ownership_status) "
            "SELECT :owner, kind, building_id, apartment_number, apartment_number_norm, 1, "
            "CAST(:status AS ownership_status) FROM properties WHERE id = :p"
        )
        with pytest.raises(IntegrityError):
            await conn.execute(
                copy, {"owner": prop.owner_user_id, "status": "unverified", "p": prop.id}
            )
        await conn.rollback()
        # Чужий неперевірений на тій самій адресі — можна; дві підтверджені — ні.
        other = other_user.id
        await conn.execute(copy, {"owner": other, "status": "unverified", "p": prop.id})
        await conn.execute(
            text("UPDATE properties SET ownership_status = 'verified' WHERE id = :p"),
            {"p": prop.id},
        )
        with pytest.raises(IntegrityError):
            await conn.execute(
                text(
                    "UPDATE properties SET ownership_status = 'verified' WHERE owner_user_id = :o"
                ),
                {"o": other},
            )
        await conn.rollback()


async def test_profile_jsonb_roundtrip(services: Services) -> None:
    from domovyk.modules.properties.schemas import PropertyDetails

    await _user(services, OWNER)
    prop = await services.properties.create_property(OWNER, _flat())
    details = PropertyDetails(
        heating="individual_gas",
        area_kitchen=Decimal("9.75"),
        appliances=["fridge", "dishwasher"],
        building_features=[],
    )
    saved = await services.properties.update_profile(OWNER, prop.id, details)
    again = await services.properties.get_mine(OWNER, prop.id)
    assert again.details == saved.details
    assert again.details.area_kitchen == Decimal("9.75")
    assert again.details.building_features == []  # «нічого з переліку» — теж відповідь
    assert again.completeness is not None and again.completeness.percent > 0


async def test_cities(services: Services, engine: AsyncEngine) -> None:
    """ADR 0008: довідник міст; будинок посилається на місто, ключ починається з коду."""
    from domovyk.core.errors import InvalidInput

    await _user(services, OWNER)
    assert [(c.code, c.status) for c in await services.properties.cities()] == [("lviv", "active")]
    prop = await services.properties.create_property(OWNER, _flat())
    assert (prop.city_code, prop.city, prop.district) == ("lviv", "Львів", "Шевченківський район")
    async with engine.begin() as conn:
        key = await conn.scalar(text("SELECT normalized_key FROM buildings"))
        assert key.startswith("lviv|")
        await conn.execute(
            text("INSERT INTO cities (code, name, region) VALUES ('kyiv', 'Київ', 'м. Київ')")
        )
    data = _flat(house="14")
    data.address.city_code = "kyiv"  # статус soon — ще не працюємо
    with pytest.raises(InvalidInput):
        await services.properties.create_property(OWNER, data)
    async with engine.connect() as conn:
        with pytest.raises(IntegrityError):  # будинок у місті, якого немає в довіднику
            await conn.execute(text("UPDATE buildings SET city_code = 'atlantis'"))


async def test_building_point_is_found_later(services: Services, engine: AsyncEngine) -> None:
    """ADR 0038: будинок без точки потрапляє в чергу, а з точкою — віддає координати."""
    await _user(services, OWNER)
    prop = await services.properties.create_property(OWNER, _flat(lat=None))
    assert (prop.has_location, prop.lat, prop.lon) == (False, None, None)
    async with AsyncSession(engine) as session, session.begin():
        repo = SqlPropertiesRepository(SqlTx(session))
        [b] = await repo.unlocated_buildings(10)
        assert (b.city, b.house_number) == ("Львів", "12")
        await repo.set_location(b.id, 49.84, 24.03, "Галицький район")
        assert await repo.unlocated_buildings(10) == []
        city = await repo.get_city("lviv")
        assert city is not None and city.lat is not None and city.lon is not None
    found = await services.properties.get_mine(OWNER, prop.id)
    assert found.has_location and found.lat == pytest.approx(49.84)
    assert found.lon == pytest.approx(24.03)
    assert found.district == "Шевченківський район"  # район, який уже був, не міняємо
