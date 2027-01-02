"""«Як тут усе працює» і «Стан при заселенні» (ADR 0062). Лише вигадані дані."""

from __future__ import annotations

import dataclasses
import uuid
from datetime import UTC, date, datetime, timedelta

import httpx
import pytest

from domovyk.config import Settings
from domovyk.container import Services
from domovyk.core.clock import FixedClock
from domovyk.core.errors import (
    Conflict,
    InvalidInput,
    NotFound,
    PermissionDenied,
    ServiceUnavailable,
)
from domovyk.core.text import clean_text
from domovyk.domain.guide import ITEMS_MAX, TOPICS_WITH_CODE, GuideTopic
from domovyk.domain.leases import LeaseStatus, MemberRole
from domovyk.domain.movein import NOTE_MAX, MoveInStatus
from domovyk.interfaces.api.app import create_app
from domovyk.interfaces.telegram.notifications import make_renderer
from domovyk.modules.guide.service import GuideIn, GuideItem
from domovyk.modules.movein.service import MoveInConfig, MoveInIn
from domovyk.modules.notifications.service import PendingNotification
from domovyk.workers.jobs import purge_ownership_documents
from tests.fakes import PRIVACY_V, TERMS_V, FakeDb, make_fake_services, session_headers
from tests.unit.test_leases import (
    OWNER,
    ROOMMATE,
    STRANGER,
    TENANT,
    _active_lease,
    _joined,
)
from tests.unit.test_property_photos import picture

Env = tuple[Services, FakeDb]
T = GuideTopic
WIFI = GuideItem(topic=T.WIFI, text="Роутер у коридорі", code="secret-wifi-123")
TRASH = GuideItem(topic=T.TRASH, text="За будинком", code="4512")


async def _people(s: Services) -> None:
    for tg, name in ((OWNER, "Ірина"), (TENANT, "Андрій"), (ROOMMATE, "Оля"), (STRANGER, "Іван")):
        await s.users.register(tg, name, terms_version=TERMS_V, privacy_version=PRIVACY_V)
        await s.users.add_phone(tg, f"+38067{tg:07d}")


@pytest.fixture
async def env(clock: FixedClock) -> Env:
    s, db = make_fake_services(clock=clock, movein_config=MoveInConfig(max_photos=3))
    await _people(s)
    return s, db


async def _shared(s: Services, db: FakeDb) -> tuple[uuid.UUID, uuid.UUID]:
    """Чинна оренда зі співмешканцем (заїзд 1 грудня): оренда й квартира."""
    lease_id = await _active_lease(s, db)
    invite = await s.leases.new_invite(TENANT, lease_id, MemberRole.CO_TENANT)
    await s.leases.accept_invite(ROOMMATE, invite.token)
    return lease_id, (await s.leases.get(OWNER, lease_id)).property_id


def _status(db: FakeDb, lease_id: uuid.UUID, status: LeaseStatus, at: datetime) -> None:
    lease = db.lease.leases[lease_id]
    db.lease.leases[lease_id] = dataclasses.replace(lease, status=status, ended_at=at)


def _events(db: FakeDb, event: str) -> list[uuid.UUID]:
    return [n.user_id for n in db.prop.notifications if n.payload.get("event") == event]


async def _id(s: Services, tg: int) -> uuid.UUID:
    return (await s.users.require_active(tg)).id


# --------------------------------------------------------------- інструкція


async def test_guide_owner_writes_and_it_is_encrypted(env: Env, clock: FixedClock) -> None:
    s, db = env
    _, pid = await _shared(s, db)
    empty = await s.guide.for_property(OWNER, pid)
    assert (empty.items, empty.updated_at, empty.can_edit) == ([], None, True)
    out = await s.guide.save(OWNER, pid, GuideIn(items=[TRASH, WIFI]))
    assert out.items == [TRASH, WIFI] and out.updated_at == clock.now()
    record = db.guide.guides[pid]
    for secret in ("secret-wifi-123", "4512", "wifi", "Роутер"):
        assert secret not in record.items_enc
    assert record.items_enc not in repr(record)
    for other in (TENANT, STRANGER):
        with pytest.raises(NotFound):
            await s.guide.for_property(other, pid)
        with pytest.raises(NotFound):
            await s.guide.save(other, pid, GuideIn(items=[]))
    out = await s.guide.save(OWNER, pid, GuideIn(items=[GuideItem(topic=T.WIFI, text="  ")]))
    assert (out.items, out.updated_at) == ([], None) and pid not in db.guide.guides


async def test_guide_validation(env: Env) -> None:
    s, db = env
    _, pid = await _shared(s, db)

    async def fails(*items: GuideItem) -> tuple[object, object]:
        with pytest.raises(InvalidInput) as e:
            await s.guide.save(OWNER, pid, GuideIn(items=list(items)))
        assert "secret" not in str(e.value) + str(e.value.details)
        return e.value.details["field"], e.value.details["reason"]

    assert await fails(WIFI, WIFI) == ("topic", "duplicate")
    assert await fails(GuideItem(topic=T.OTHER, title=" ", text="х")) == ("title", "required")
    for topic in set(T) - TOPICS_WITH_CODE:
        item = GuideItem(topic=topic, code="secret")
        assert await fails(item) == ("code", "not_allowed")
    for field, limit in (("text", 500), ("code", 64), ("title", 60)):
        for size in (limit + 1, 5_000_000):
            long = {"topic": T.OTHER, "title": "Своє", "text": "х", field: "х" * size}
            assert await fails(GuideItem.model_validate(long)) == (field, "too_long")
    own = [GuideItem(topic=T.OTHER, title=f"Пункт {i}", text="х") for i in range(ITEMS_MAX + 1)]
    assert await fails(*own) == ("items", "too_many")
    assert pid not in db.guide.guides

    # Рівно межа, порожні не рахуються; пробіли обрізано, зайва назва теми зникає.
    blank = GuideItem(topic=T.WATER)
    wifi = GuideItem(topic=T.WIFI, title="Зайве", text=" дім ", code=" 1 ")
    out = await s.guide.save(OWNER, pid, GuideIn(items=[blank, blank, wifi, *own[2:]]))
    assert len(out.items) == ITEMS_MAX
    assert out.items[0] == GuideItem(topic=T.WIFI, text="дім", code="1")


async def test_guide_tenant_access_window(env: Env, clock: FixedClock) -> None:
    """Орендарі — від дня заїзду за Києвом і до завершення; власник — завжди."""
    s, db = env
    lease_id, pid = await _shared(s, db)
    assert await s.guide.updated_at(OWNER, lease_id) is None
    await s.guide.save(OWNER, pid, GuideIn(items=[WIFI]))
    saved = clock.now()

    async def closed() -> None:
        for tg in (TENANT, ROOMMATE):
            with pytest.raises(NotFound):
                await s.guide.for_lease(tg, lease_id)
            assert await s.guide.updated_at(tg, lease_id) is None
        assert (await s.guide.for_lease(OWNER, lease_id)).can_edit
        assert await s.guide.updated_at(OWNER, lease_id) == saved

    clock.advance(datetime(2026, 11, 30, 21, 59, tzinfo=UTC) - clock.now())
    await closed()  # у Києві ще 30 листопада, 23:59
    clock.advance(timedelta(minutes=1))
    for status in (LeaseStatus.ACTIVE, LeaseStatus.ENDING):
        _status(db, lease_id, status, clock.now())
        for tg in (TENANT, ROOMMATE):
            out = await s.guide.for_lease(tg, lease_id)
            assert (out.items, out.can_edit, out.property_id) == ([WIFI], False, pid)
            assert await s.guide.updated_at(tg, lease_id) == saved
    with pytest.raises(NotFound):
        await s.guide.for_lease(STRANGER, lease_id)
    assert await s.guide.updated_at(STRANGER, lease_id) is None
    assert await s.guide.updated_at(OWNER, uuid.uuid4()) is None
    for status in (LeaseStatus.ENDED, LeaseStatus.AWAITING_SIGNATURES, LeaseStatus.CANCELLED):
        _status(db, lease_id, status, clock.now())
        await closed()


async def test_archived_property_loses_guide_but_keeps_move_in(env: Env, clock: FixedClock) -> None:
    s, db = env
    lease_id, pid = await _shared(s, db)
    await s.guide.save(OWNER, pid, GuideIn(items=[WIFI]))
    await s.movein.add_photo(OWNER, lease_id, picture())
    await s.movein.send(OWNER, lease_id)
    _status(db, lease_id, LeaseStatus.ENDED, clock.now())
    await s.properties.delete_property(OWNER, pid)
    assert db.prop.properties[pid].archived_at is not None
    assert pid not in db.guide.guides
    assert await s.guide.updated_at(OWNER, lease_id) is None
    for tg in (OWNER, TENANT, ROOMMATE):
        out = await s.movein.get(tg, lease_id)
        assert len(out.photos) == 1
        assert await s.movein.photo_file(tg, lease_id, out.photos[0].id)


def test_clean_text() -> None:
    assert clean_text(None, "f", 3) is None and clean_text("  ", "f", 3) is None
    assert clean_text(" 🍳бв ", "f", 3) == "🍳бв"
    for bad, reason in (
        ("\ud83d", "bad_characters"),
        ("а\udc00", "bad_characters"),
        ("а\x00б", "bad_characters"),
        ("абвг", "too_long"),
    ):
        with pytest.raises(InvalidInput) as e:
            clean_text(bad, "f", 3)
        assert e.value.details == {"field": "f", "reason": reason}


async def test_deleted_owner_leaves_no_codes(env: Env, clock: FixedClock) -> None:
    """FR-USR-5: разом з акаунтом власника зникають паролі й коди, чужі інструкції — ні."""
    s, db = env
    lease_id, pid = await _shared(s, db)
    await s.guide.save(OWNER, pid, GuideIn(items=[WIFI]))
    other = uuid.uuid4()
    db.guide.guides[other] = dataclasses.replace(db.guide.guides[pid], property_id=other)
    owner = await _id(s, OWNER)
    session_headers(db, OWNER)
    _status(db, lease_id, LeaseStatus.ENDED, clock.now())
    await s.users.delete_account(TENANT)
    assert pid in db.guide.guides
    await s.users.delete_account(OWNER)
    assert list(db.guide.guides) == [other]
    assert all(x.user_id != owner for x in db.auth.sessions.values())  # auth.forget теж спрацював


# ------------------------------------------------------- стан при заселенні


async def test_move_in_draft_is_hidden_from_tenants(env: Env) -> None:
    s, db = env
    lease_id, _ = await _shared(s, db)
    out = await s.movein.get(OWNER, lease_id)
    assert out.can_edit and not out.can_send and lease_id not in db.movein.rows
    out = await s.movein.save(OWNER, lease_id, MoveInIn(keys=" 2 комплекти ", damages="  "))
    assert (out.keys, out.damages, out.can_send) == ("2 комплекти", None, True)
    out = await s.movein.add_photo(OWNER, lease_id, picture())
    photo = out.photos[0]
    out = await s.movein.set_caption(OWNER, lease_id, photo.id, " Кухня ")
    assert out.photos[0].caption == "Кухня"
    brief = await s.movein.brief(OWNER, lease_id)
    assert brief is not None and (brief.status, brief.photos) == (MoveInStatus.DRAFT, 1)

    for tg in (TENANT, ROOMMATE):
        seen = await s.movein.get(tg, lease_id)
        assert (seen.keys, seen.photos, seen.sent_at) == (None, [], None)
        assert seen.status is MoveInStatus.DRAFT
        assert not (seen.can_edit or seen.can_send or seen.can_reopen or seen.can_confirm)
        assert await s.movein.brief(tg, lease_id) is None
        with pytest.raises(NotFound):
            await s.movein.photo_file(tg, lease_id, photo.id)
    assert await s.movein.photo_file(OWNER, lease_id, photo.id)


async def test_move_in_rights(env: Env) -> None:
    s, db = env
    lease_id, _ = await _shared(s, db)
    pid = (await s.movein.add_photo(OWNER, lease_id, picture())).photos[0].id
    for tg, error in (
        (TENANT, PermissionDenied),
        (ROOMMATE, PermissionDenied),
        (STRANGER, NotFound),
    ):
        for call in (
            s.movein.save(tg, lease_id, MoveInIn(keys="х")),
            s.movein.add_photo(tg, lease_id, picture()),
            s.movein.set_caption(tg, lease_id, pid, "х"),
            s.movein.delete_photo(tg, lease_id, pid),
            s.movein.send(tg, lease_id),
            s.movein.reopen(tg, lease_id),
        ):
            with pytest.raises(error):
                await call
    for call in (s.movein.get(STRANGER, lease_id), s.movein.brief(STRANGER, lease_id)):
        with pytest.raises(NotFound):
            await call
    await s.movein.send(OWNER, lease_id)
    for tg, error in (
        (OWNER, PermissionDenied),
        (ROOMMATE, PermissionDenied),
        (STRANGER, NotFound),
    ):
        with pytest.raises(error):
            await s.movein.confirm(tg, lease_id, 1)
    seen = await s.movein.get(ROOMMATE, lease_id)
    assert len(seen.photos) == 1 and not seen.can_confirm


async def test_move_in_send_reopen_confirm(env: Env, clock: FixedClock) -> None:
    s, db = env
    lease_id, _ = await _shared(s, db)
    for values in (None, MoveInIn()):  # рядка немає або він порожній
        if values:
            await s.movein.save(OWNER, lease_id, values)
            assert await s.movein.brief(OWNER, lease_id) is None
        with pytest.raises(InvalidInput) as empty:
            await s.movein.send(OWNER, lease_id)
        assert empty.value.details["reason"] == "empty"
    with pytest.raises(Conflict):  # ще нічого не надіслано
        await s.movein.confirm(TENANT, lease_id, 0)

    await s.movein.save(OWNER, lease_id, MoveInIn(appliances="Пральна машина"))
    out = await s.movein.send(OWNER, lease_id)
    assert (out.status, out.revision, out.sent_at) == (MoveInStatus.SENT, 1, clock.now())
    assert out.can_reopen and not (out.can_edit or out.can_send)
    assert (await s.movein.get(TENANT, lease_id)).can_confirm
    for call in (
        s.movein.save(OWNER, lease_id, MoveInIn(keys="інше")),
        s.movein.add_photo(OWNER, lease_id, picture()),
        s.movein.send(OWNER, lease_id),
    ):
        with pytest.raises(Conflict):
            await call

    out = await s.movein.reopen(OWNER, lease_id)
    assert (out.status, out.sent_at, out.can_edit) == (MoveInStatus.DRAFT, None, True)
    assert (await s.movein.get(TENANT, lease_id)).appliances is None
    with pytest.raises(Conflict) as stale:
        await s.movein.confirm(TENANT, lease_id, 1)
    assert stale.value.details["field"] == "status"
    await s.movein.save(OWNER, lease_id, MoveInIn(damages="Подряпина на дверях"))
    clock.advance(timedelta(hours=1))
    assert (await s.movein.send(OWNER, lease_id)).revision == 2
    with pytest.raises(Conflict) as stale:  # орендар дивився на попереднє
        await s.movein.confirm(TENANT, lease_id, 1)
    assert stale.value.details["field"] == "revision"

    out = await s.movein.confirm(TENANT, lease_id, 2)
    assert (out.status, out.confirmed_at) == (MoveInStatus.CONFIRMED, clock.now())
    assert out.damages == "Подряпина на дверях" and not out.can_confirm
    tenant = await _id(s, TENANT)
    assert db.movein.rows[lease_id].confirmed_by == tenant
    assert _events(db, "move_in_sent") == [tenant, tenant]
    assert _events(db, "move_in_confirmed") == [await _id(s, OWNER)]
    brief = await s.movein.brief(TENANT, lease_id)
    assert brief is not None and (brief.status, brief.at) == (out.status, clock.now())


async def test_move_in_confirmed_is_final(env: Env) -> None:
    s, db = env
    lease_id, _ = await _shared(s, db)
    photo = (await s.movein.add_photo(OWNER, lease_id, picture())).photos[0].id
    await s.movein.send(OWNER, lease_id)
    await s.movein.confirm(TENANT, lease_id, 1)
    before, files = db.movein.rows[lease_id], dict(db.storage.files)
    for call in (
        s.movein.save(OWNER, lease_id, MoveInIn(keys="інше")),
        s.movein.add_photo(OWNER, lease_id, picture()),
        s.movein.set_caption(OWNER, lease_id, photo, "інше"),
        s.movein.delete_photo(OWNER, lease_id, photo),
        s.movein.send(OWNER, lease_id),
        s.movein.reopen(OWNER, lease_id),
        s.movein.confirm(TENANT, lease_id, 1),
    ):
        with pytest.raises(Conflict):
            await call
    assert db.movein.rows[lease_id] == before and db.storage.files == files
    view = await s.movein.get(OWNER, lease_id)
    assert not (view.can_edit or view.can_send or view.can_reopen)


async def test_move_in_only_while_lease_is_live(env: Env, clock: FixedClock) -> None:
    s, db = env
    lease_id = await _joined(s, db)  # договір ще не підписано
    view = await s.movein.get(OWNER, lease_id)
    assert not view.can_edit
    with pytest.raises(Conflict):
        await s.movein.save(OWNER, lease_id, MoveInIn(keys="2"))
    _status(db, lease_id, LeaseStatus.ENDING, clock.now())
    await s.movein.save(OWNER, lease_id, MoveInIn(keys="2"))
    await s.movein.send(OWNER, lease_id)
    _status(db, lease_id, LeaseStatus.ENDED, clock.now())
    for call in (s.movein.reopen(OWNER, lease_id), s.movein.confirm(TENANT, lease_id, 1)):
        with pytest.raises(Conflict):
            await call
    for tg in (OWNER, TENANT):  # доказ щодо депозиту читають і після завершення
        view = await s.movein.get(tg, lease_id)
        assert view.keys == "2" and not (view.can_reopen or view.can_confirm)


async def test_move_in_photo_limits_and_files(env: Env) -> None:
    s, db = env
    lease_id, _ = await _shared(s, db)
    for data, reason in ((b"x" * (15 * 1024 * 1024 + 1), "too_big"), (b"not a photo", None)):
        with pytest.raises(InvalidInput) as e:
            await s.movein.add_photo(OWNER, lease_id, data)
        assert reason is None or e.value.details["reason"] == reason
    for _ in range(3):
        out = await s.movein.add_photo(OWNER, lease_id, picture())
    with pytest.raises(InvalidInput) as e:
        await s.movein.add_photo(OWNER, lease_id, picture())
    assert e.value.details["reason"] == "too_many"
    keys = {f"movein/{lease_id}/{p.id}.jpg" for p in out.photos}
    assert keys == set(db.storage.files)

    first, *rest = [p.id for p in out.photos]
    out = await s.movein.delete_photo(OWNER, lease_id, first)
    assert [p.id for p in out.photos] == rest and len(db.storage.files) == 2
    assert sorted(p.position for p in db.movein.photos.values()) == [0, 1]
    with pytest.raises(NotFound):
        await s.movein.delete_photo(OWNER, lease_id, first)

    async def broken(key: str) -> None:
        raise OSError("диск")

    delete, db.storage.delete = db.storage.delete, broken  # type: ignore[method-assign]
    with pytest.raises(ServiceUnavailable):
        await s.movein.delete_photo(OWNER, lease_id, rest[0])
    db.storage.delete = delete  # type: ignore[method-assign]
    assert len((await s.movein.get(OWNER, lease_id)).photos) == 2  # не сирота: можна повторити

    db.movein.fail_on_add = True
    with pytest.raises(RuntimeError):
        await s.movein.add_photo(OWNER, lease_id, picture())
    assert len(db.storage.files) == 2  # файл без рядка не лишився

    with pytest.raises(InvalidInput):
        await s.movein.save(OWNER, lease_id, MoveInIn.model_construct(keys="х" * (NOTE_MAX + 1)))
    with pytest.raises(InvalidInput):
        await s.movein.set_caption(OWNER, lease_id, rest[0], "х" * 41)


async def test_move_in_notifications_render(env: Env) -> None:
    s, db = env
    lease_id, _ = await _shared(s, db)
    await s.movein.save(OWNER, lease_id, MoveInIn(keys="2"))
    await s.movein.send(OWNER, lease_id)
    await s.movein.confirm(TENANT, lease_id, 1)
    render = make_renderer("https://example.test/app/")
    items = [n for n in db.prop.notifications if "move_in" in str(n.payload.get("event"))]
    assert len(items) == 2
    for item, word in zip(items, ("Переглянь і підтверди", "підтвердив"), strict=True):
        message = render(PendingNotification(1, item.user_id, item.type, item.payload))
        assert message is not None and word in message.text and "Шевченка, 12" in message.text
        assert f"lease_{lease_id}" in (message.buttons[0].web_app_url or "")


async def test_move_in_purge(env: Env, clock: FixedClock) -> None:
    """Строк — як у договорів; збій сховища лишає рядки до наступної ночі."""
    s, db = env
    lease_id, _ = await _shared(s, db)
    await s.movein.add_photo(OWNER, lease_id, picture())
    await s.movein.send(OWNER, lease_id)
    _status(db, lease_id, LeaseStatus.ENDED, clock.now())
    clock.advance(timedelta(days=180))  # ще не минуло 6 місяців
    assert await s.movein.purge_ended() == 0
    clock.advance(timedelta(days=3))

    delete = db.storage.delete

    async def broken(key: str) -> None:
        raise OSError("диск")

    db.storage.delete = broken  # type: ignore[method-assign]
    assert await s.movein.purge_ended() == 0 and lease_id in db.movein.rows
    db.storage.delete = delete  # type: ignore[method-assign]
    await purge_ownership_documents(s)
    assert not (db.movein.rows or db.movein.photos or db.storage.files)
    assert (await s.movein.get(TENANT, lease_id)).photos == []


async def test_cancelled_lease_purge_runs_both_hooks(env: Env, clock: FixedClock) -> None:
    """Стирання скасованої оренди прибирає файли і договору, і стану при заселенні."""
    s, db = env
    lease_id, _ = await _shared(s, db)
    await s.movein.add_photo(OWNER, lease_id, picture())
    called: list[uuid.UUID] = []
    original = s.contracts.delete_files_for_lease

    async def spy(lid: uuid.UUID) -> None:
        called.append(lid)
        await original(lid)

    s.contracts.delete_files_for_lease = spy  # type: ignore[method-assign]
    _status(db, lease_id, LeaseStatus.CANCELLED, clock.now())
    db.lease.cancelled_at[lease_id] = clock.now() - timedelta(days=31)
    assert await s.leases.purge_cancelled() == 1
    assert called == [lease_id] and db.storage.files == {}


async def test_deleted_account_keeps_evidence(env: Env, clock: FixedClock) -> None:
    """FR-USR-5: орендар видалив акаунт — підтверджений стан власникові лишається."""
    s, db = env
    lease_id, _ = await _shared(s, db)
    await s.movein.save(OWNER, lease_id, MoveInIn(keys="2"))
    await s.movein.send(OWNER, lease_id)
    await s.movein.confirm(TENANT, lease_id, 1)
    _status(db, lease_id, LeaseStatus.ENDED, clock.now())
    await s.users.delete_account(TENANT)
    view = await s.movein.get(OWNER, lease_id)
    assert view.status is MoveInStatus.CONFIRMED and view.keys == "2"


# --------------------------------------------------------------------- API


async def test_api(settings: Settings, env: Env, clock: FixedClock) -> None:
    s, db = env
    lease_id, pid = await _shared(s, db)
    clock.advance(timedelta(days=(date(2026, 12, 1) - clock.now().date()).days))
    owner, tenant = session_headers(db, OWNER), session_headers(db, TENANT)
    app = create_app(settings, clock=clock, services=s)
    guide, base = f"/api/v1/properties/{pid}/guide", f"/api/v1/leases/{lease_id}"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://api.test"
    ) as c:
        body = {"items": [{"topic": "wifi", "code": "secret-wifi-123"}]}
        r = await c.put(guide, json=body, headers=owner)
        assert r.status_code == 200 and r.json()["items"][0]["code"] == "secret-wifi-123"
        assert (await c.get(guide, headers=owner)).json()["can_edit"] is True
        assert (await c.get(guide, headers=tenant)).status_code == 404
        r = await c.get(f"{base}/guide", headers=tenant)
        assert r.status_code == 200 and r.json()["can_edit"] is False
        r = await c.put(guide, json={"items": body["items"] * 2}, headers=owner)
        assert (r.status_code, r.json()["reason"]) == (422, "duplicate")

        secret = "SECRET" * 20
        for bad in (
            {"topic": "wifi", "code": secret},  # задовгий
            {"code": secret},  # без теми
            {"topic": "wifi", "code": [secret]},  # не рядок
            {"topic": "wifi", "text": secret * 9},
            {"topic": "other", "text": "х", "title": secret},
        ):
            r = await c.put(guide, json={"items": [bad]}, headers=owner)
            assert r.status_code == 422 and "SECRET" not in r.text

        half = b'"\\ud83d"'  # половинка емодзі: JSON її пропускає, а UTF-8 — ні
        as_json = {**owner, "Content-Type": "application/json"}
        for field in (b"text", b"code", b"title"):
            raw = b'{"items":[{"topic":"other","title":"a","text":"b","%s":%s}]}' % (field, half)
            r = await c.put(guide, content=raw, headers=as_json)
            assert r.status_code == 422, (field, r.text)

        move = f"{base}/move-in"
        for field in (b"keys", b"appliances", b"damages"):
            r = await c.put(move, content=b'{"%s":%s}' % (field, half), headers=as_json)
            assert r.status_code == 422, (field, r.text)
        r = await c.put(move, json={"keys": "2 комплекти"}, headers=owner)
        assert r.status_code == 200 and r.json()["can_send"] is True
        assert (await c.put(move, json={"keys": "1"}, headers=tenant)).status_code == 403
        files = {"file": ("a.jpg", picture(), "image/jpeg")}
        r = await c.post(f"{move}/photos", files=files, headers=owner)
        assert r.status_code == 201
        photo = f"{move}/photos/{r.json()['photos'][0]['id']}"
        r = await c.put(photo, content=b'{"caption":%s}' % half, headers=as_json)
        assert r.status_code == 422
        r = await c.put(photo, json={"caption": "Кухня 🍳"}, headers=owner)
        assert r.json()["photos"][0]["caption"] == "Кухня 🍳"
        assert (await c.get(photo, headers=tenant)).status_code == 404
        assert (await c.post(f"{move}/send", headers=owner)).json()["revision"] == 1
        r = await c.get(photo, headers=tenant)
        assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg"
        assert (await c.delete(photo, headers=owner)).status_code == 409
        assert (await c.post(f"{move}/reopen", headers=owner)).json()["status"] == "draft"
        assert (await c.delete(photo, headers=owner)).json()["photos"] == []
        await c.post(f"{move}/send", headers=owner)
        r = await c.post(f"{move}/confirm", json={"revision": 1}, headers=tenant)
        assert (r.status_code, r.json()["field"]) == (409, "revision")
        r = await c.post(f"{move}/confirm", json={"revision": 2}, headers=tenant)
        assert r.status_code == 200 and r.json()["status"] == "confirmed"
        assert (await c.get(move, headers=tenant)).json()["keys"] == "2 комплекти"
        r = await c.get(f"{base}/overview", headers=tenant)
        assert r.status_code == 200, r.text
        assert r.json()["move_in"]["status"] == "confirmed" and r.json()["guide_at"]
