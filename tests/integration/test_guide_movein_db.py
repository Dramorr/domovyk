"""Модулі guide і movein на справжньому Postgres: шифрування, обмеження, каскади, замки."""

from __future__ import annotations

import asyncio
import uuid
from datetime import timedelta

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from domovyk.container import Services
from domovyk.core.clock import FixedClock
from domovyk.core.errors import AccountInactive, Conflict, NotFound, NotRegistered
from domovyk.domain.guide import GuideTopic
from domovyk.domain.movein import MoveInStatus
from domovyk.modules.guide.service import GuideIn, GuideItem, GuideOut
from domovyk.modules.movein.service import MoveInIn
from domovyk.modules.properties.schemas import PropertyOut
from tests.integration.test_leases_db import OWNER, TENANT, _setup
from tests.unit.test_property_photos import picture

pytestmark = pytest.mark.integration


async def _live(s: Services, engine: AsyncEngine) -> tuple[uuid.UUID, uuid.UUID]:
    data = await _setup(s, engine)
    lease, invite = await s.leases.create_lease(OWNER, data)
    await s.leases.accept_invite(TENANT, invite.token)
    await _set(
        engine,
        lease.id,
        "status = 'active', start_date = '2026-11-01', end_date = '2027-10-31'",
    )
    return lease.id, data.property_id


async def _set(engine: AsyncEngine, lease_id: uuid.UUID, values: str) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(f"UPDATE leases SET {values} WHERE id = :i"),  # noqa: S608
            {"i": lease_id},
        )


async def _count(engine: AsyncEngine, table: str) -> int:
    async with engine.connect() as conn:
        return int(await conn.scalar(text(f"SELECT count(*) FROM {table}")) or 0)  # noqa: S608


async def test_guide_db(services: Services, engine: AsyncEngine, it_clock: FixedClock) -> None:
    s = services
    lease_id, pid = await _live(s, engine)
    items = [
        GuideItem(topic=GuideTopic.WIFI, text="Роутер у коридорі", code="secret-wifi-123"),
        GuideItem(topic=GuideTopic.OTHER, title="Ліфт", text="Тисни двічі"),
    ]
    await s.guide.save(OWNER, pid, GuideIn(items=items[:1]))
    it_clock.advance(timedelta(hours=1))
    await s.guide.save(OWNER, pid, GuideIn(items=items))
    seen = await s.guide.for_lease(TENANT, lease_id)
    assert seen.items == items and seen.updated_at == it_clock.now()
    async with engine.connect() as conn:
        row = await conn.scalar(text("SELECT g::text FROM property_guides g"))
    for secret in ("secret-wifi-123", "Роутер", "Ліфт", "wifi"):
        assert secret not in row

    await s.guide.save(OWNER, pid, GuideIn(items=[]))
    assert await _count(engine, "property_guides") == 0

    # Архівування (була завершена оренда) каскаду не дає — стирає хук.
    await s.guide.save(OWNER, pid, GuideIn(items=items))
    await _set(engine, lease_id, "status = 'ended', ended_at = now()")
    with pytest.raises(NotFound):
        await s.guide.for_lease(TENANT, lease_id)
    await s.properties.delete_property(OWNER, pid)
    assert await _count(engine, "properties") == 1
    assert await _count(engine, "property_guides") == 0


async def test_guide_cascades_with_property(services: Services, engine: AsyncEngine) -> None:
    data = await _setup(services, engine)
    item = GuideItem(topic=GuideTopic.TRASH, code="4512")
    await services.guide.save(OWNER, data.property_id, GuideIn(items=[item]))
    await services.properties.delete_property(OWNER, data.property_id)
    assert await _count(engine, "property_guides") == 0


async def test_deleted_owner_leaves_no_codes_db(services: Services, engine: AsyncEngine) -> None:
    """FR-USR-5: квартира із завершеною орендою лишається, інструкція — ні."""
    s = services
    lease_id, pid = await _live(s, engine)
    item = GuideItem(topic=GuideTopic.TRASH, code="4512")
    await s.guide.save(OWNER, pid, GuideIn(items=[item]))
    await _set(engine, lease_id, "status = 'ended', ended_at = now()")
    await s.users.delete_account(OWNER)
    assert await _count(engine, "properties") == 1
    assert await _count(engine, "property_guides") == 0
    assert await _count(engine, "user_sessions") == 0


async def test_guide_save_races_with_deletion(services: Services, engine: AsyncEngine) -> None:
    """Збереження, що вже пройшло перевірку власника, не лишає кодів після видалення.

    Рядок людини чи квартири тримаємо самі: видалення й збереження стають у чергу за ним.
    """
    s = services
    data = GuideIn(items=[GuideItem(topic=GuideTopic.TRASH, code="4512")])
    for table, archive in (("users", False), ("properties", True)):
        lease_id, pid = await (_live(s, engine) if table == "users" else _again(s, engine))
        await s.guide.save(OWNER, pid, data)
        await _set(engine, lease_id, "status = 'ended', ended_at = now()")

        async def delete(pid: uuid.UUID = pid, archive: bool = archive) -> None:
            if archive:
                await s.properties.delete_property(OWNER, pid)
            else:
                await s.users.delete_account(OWNER)

        async with engine.connect() as conn:
            await conn.execute(text(f"SELECT 1 FROM {table} FOR UPDATE"))  # noqa: S608
            first = [asyncio.create_task(s.guide.save(OWNER, pid, data)) for _ in range(2)]
            await asyncio.sleep(0.5)
            gone = asyncio.create_task(delete())
            await asyncio.sleep(0.5)
            late = [asyncio.create_task(s.guide.save(OWNER, pid, data)) for _ in range(2)]
            await asyncio.sleep(0.5)
            assert not any(t.done() for t in [*first, gone, *late])
            await conn.rollback()
        async with asyncio.timeout(20):  # взаємне блокування Postgres показав би помилкою
            results = await asyncio.gather(*first, *late, return_exceptions=True)
            await gone
        assert all(isinstance(r, GuideOut | AccountInactive | NotFound) for r in results), results
        assert await _count(engine, "property_guides") == 0, table
        with pytest.raises((NotRegistered, NotFound)):
            await s.guide.save(OWNER, pid, data)


async def test_guide_save_refused_after_check(
    services: Services, engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Точний порядок: перевірка власника → акаунт видалено повністю → запис."""
    s = services
    lease_id, pid = await _live(s, engine)
    await _set(engine, lease_id, "status = 'ended', ended_at = now()")
    get_mine = s.properties.get_mine

    async def then_deleted(uid: int, property_id: uuid.UUID) -> PropertyOut:
        prop = await get_mine(uid, property_id)
        await s.users.delete_account(OWNER)
        return prop

    monkeypatch.setattr(s.properties, "get_mine", then_deleted)
    with pytest.raises(AccountInactive):
        item = GuideItem(topic=GuideTopic.TRASH, code="4512")
        await s.guide.save(OWNER, pid, GuideIn(items=[item]))
    assert await _count(engine, "property_guides") == 0


async def _again(s: Services, engine: AsyncEngine) -> tuple[uuid.UUID, uuid.UUID]:
    """Чиста база для другого проходу в тому самому тесті."""
    async with engine.begin() as conn:
        await conn.execute(text("TRUNCATE leases, properties, buildings, users CASCADE"))
    return await _live(s, engine)


async def test_move_in_db(services: Services, engine: AsyncEngine, it_clock: FixedClock) -> None:
    s = services
    lease_id, pid = await _live(s, engine)
    await s.movein.save(OWNER, lease_id, MoveInIn(keys="2 комплекти"))
    for _ in range(3):
        out = await s.movein.add_photo(OWNER, lease_id, picture())
    first, second, third = [p.id for p in out.photos]
    await s.movein.set_caption(OWNER, lease_id, second, "Кухня")
    out = await s.movein.delete_photo(OWNER, lease_id, first)
    assert [(p.id, p.caption) for p in out.photos] == [(second, "Кухня"), (third, None)]
    await s.movein.send(OWNER, lease_id)
    await s.movein.reopen(OWNER, lease_id)
    assert (await s.movein.get(TENANT, lease_id)).photos == []
    assert (await s.movein.send(OWNER, lease_id)).revision == 2
    with pytest.raises(Conflict):
        await s.movein.confirm(TENANT, lease_id, 1)
    out = await s.movein.confirm(TENANT, lease_id, 2)
    assert out.status is MoveInStatus.CONFIRMED and out.confirmed_at == it_clock.now()
    brief = await s.movein.brief(OWNER, lease_id)
    assert brief is not None and brief.photos == 2

    async with engine.connect() as conn:
        for bad in (
            "UPDATE lease_move_in SET status = 'draft'",  # чернетка з датами
            "UPDATE lease_move_in SET status = 'sent'",  # надіслано, але підтверджено
            "UPDATE lease_move_in SET confirmed_by = NULL",
            "UPDATE lease_move_in SET sent_at = NULL",
            "UPDATE lease_move_in SET revision = 0",
            "UPDATE lease_move_in SET keys_note = repeat('х', 1001)",
            "UPDATE lease_move_in_photos SET position = -1",
            "UPDATE lease_move_in_photos SET caption = repeat('х', 41)",
            "UPDATE lease_move_in_photos SET storage_key = 'однаковий'",
        ):
            with pytest.raises(IntegrityError):
                await conn.execute(text(bad))
            await conn.rollback()

    # Завершена оренда: акаунт і квартиру видаляють, а доказ лишається.
    await _set(engine, lease_id, "status = 'ended', ended_at = '2026-11-05'")
    await s.users.delete_account(TENANT)
    await s.properties.delete_property(OWNER, pid)
    assert len((await s.movein.get(OWNER, lease_id)).photos) == 2
    assert await s.movein.purge_ended() == 0
    it_clock.advance(timedelta(days=200))
    assert await s.movein.purge_ended() == 1
    assert await s.movein.purge_ended() == 0
    assert await _count(engine, "lease_move_in_photos") == 0


async def test_cancelled_lease_cascades(services: Services, engine: AsyncEngine) -> None:
    s = services
    lease_id, _ = await _live(s, engine)
    await s.movein.add_photo(OWNER, lease_id, picture())
    storage = s.movein._storage
    assert len(storage.files) == 1  # type: ignore[attr-defined]
    await _set(engine, lease_id, "status = 'cancelled', cancelled_at = '2026-01-01'")
    assert await s.leases.purge_cancelled() == 1
    assert storage.files == {}  # type: ignore[attr-defined]
    assert await _count(engine, "lease_move_in") == 0
    assert await _count(engine, "lease_move_in_photos") == 0


async def test_edits_do_not_slip_past_send_and_confirm(
    services: Services, engine: AsyncEngine
) -> None:
    """Правка чекає на замок рядка й бачить уже новий стан, а не той, що був до очікування."""
    s = services
    lease_id, _ = await _live(s, engine)
    await s.movein.save(OWNER, lease_id, MoveInIn(keys="було"))
    async with engine.connect() as conn:
        await conn.execute(text("SELECT 1 FROM lease_move_in FOR UPDATE"))
        edits = [
            asyncio.create_task(s.movein.save(OWNER, lease_id, MoveInIn(keys="стало"))),
            asyncio.create_task(s.movein.add_photo(OWNER, lease_id, picture())),
        ]
        await asyncio.sleep(1)
        assert not any(t.done() for t in edits)
        await conn.execute(
            text("UPDATE lease_move_in SET status = 'sent', revision = 1, sent_at = now()")
        )
        await conn.commit()
    results = await asyncio.gather(*edits, return_exceptions=True)
    assert all(isinstance(r, Conflict) for r in results), results
    assert s.movein._storage.files == {}  # type: ignore[attr-defined]
    assert (await s.movein.get(TENANT, lease_id)).keys == "було"

    # Повернення й підтвердження водночас: виграє рівно одне.
    both = await asyncio.gather(
        s.movein.reopen(OWNER, lease_id),
        s.movein.confirm(TENANT, lease_id, 1),
        return_exceptions=True,
    )
    assert sum(isinstance(r, Conflict) for r in both) == 1, both


async def test_parallel_first_writes(services: Services, engine: AsyncEngine) -> None:
    """Перше збереження й перші фото разом: рядок один, місця не збігаються."""
    s = services
    lease_id, _ = await _live(s, engine)
    await asyncio.gather(
        s.movein.save(OWNER, lease_id, MoveInIn(keys="2")),
        *(s.movein.add_photo(OWNER, lease_id, picture()) for _ in range(3)),
    )
    assert len((await s.movein.get(OWNER, lease_id)).photos) == 3
    async with engine.connect() as conn:
        rows = await conn.scalars(text("SELECT position FROM lease_move_in_photos ORDER BY 1"))
        assert list(rows) == [0, 1, 2]


def test_migration_0042_down_and_up(migrated_url: str, pg_url: str) -> None:
    cfg = Config("alembic.ini")
    cfg.attributes["database_url"] = migrated_url
    engine = create_engine(pg_url)
    names = "('property_guides', 'lease_move_in', 'lease_move_in_photos', 'move_in_status')"
    query = text(f"SELECT count(*) FROM pg_type WHERE typname IN {names}")  # noqa: S608
    command.downgrade(cfg, "0041")
    with engine.connect() as conn:
        assert conn.scalar(query) == 0
    command.upgrade(cfg, "head")
    with engine.connect() as conn:
        assert conn.scalar(query) == 4
    engine.dispose()
