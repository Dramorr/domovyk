"""Фейки для модулів properties і notifications та адаптерів (сховище, Telegram).

Лише вигадані дані.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from domovyk.adapters.notifier.base import Button, NotifierError
from domovyk.adapters.storage.base import FileNotFoundInStorage
from domovyk.domain.properties import OwnershipStatus, PropertyKind, UnitKind, VerificationStatus
from domovyk.modules.notifications.repository import GIVE_UP_ATTEMPTS
from domovyk.modules.notifications.schemas import FeedEntry, PendingNotification
from domovyk.modules.properties.repository import (
    AddressClaim,
    ChatCopy,
    NewBuilding,
    NewProperty,
    PendingRow,
    StoredDocument,
    StoredPhoto,
    UnlocatedBuilding,
)
from domovyk.modules.properties.schemas import (
    CityOut,
    DistrictOut,
    DocumentOut,
    PropertyDetails,
    PropertyOut,
    UnitOut,
    VerificationOut,
)

_T0 = datetime(2026, 11, 5, 12, 0, tzinfo=UTC)


@dataclass
class _Building:
    id: uuid.UUID
    data: NewBuilding


@dataclass
class _Property:
    id: uuid.UUID
    data: NewProperty
    entrance: str | None
    floor: int | None
    rooms: int
    area: Decimal | None
    ownership: OwnershipStatus = OwnershipStatus.UNVERIFIED
    verified_at: datetime | None = None
    created_at: datetime = _T0
    details: dict[str, Any] = field(default_factory=dict)
    archived_at: datetime | None = None


@dataclass
class _Unit:
    id: uuid.UUID
    property_id: uuid.UUID
    kind: UnitKind
    name: str
    area: Decimal | None


@dataclass
class _Verification:
    id: uuid.UUID
    user_id: uuid.UUID
    property_id: uuid.UUID
    status: VerificationStatus
    is_dev_bypass: bool = False
    submitted_at: datetime | None = None
    decided_at: datetime | None = None
    reviewed_by: uuid.UUID | None = None
    reject_reason: str | None = None
    owner_name_in_doc: str | None = None
    created_at: datetime = _T0
    seq: int = 0


@dataclass
class _Notification:
    id: int
    user_id: uuid.UUID
    type: str
    payload: dict[str, Any]
    dedupe_key: str
    send_after: datetime
    sent_at: datetime | None = None
    attempts: int = 0
    last_error: str | None = None
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    read_at: datetime | None = None


LVIV = CityOut(
    code="lviv", name="Львів", region="Львівська область", status="active", lat=49.84, lon=24.03
)
SOON = CityOut(code="kyiv", name="Київ", region="м. Київ", status="soon")


@dataclass
class PropDb:
    cities: dict[str, CityOut] = field(default_factory=lambda: {c.code: c for c in (LVIV, SOON)})
    buildings: dict[str, _Building] = field(default_factory=dict)
    properties: dict[uuid.UUID, _Property] = field(default_factory=dict)
    units: dict[uuid.UUID, _Unit] = field(default_factory=dict)
    verifications: dict[uuid.UUID, _Verification] = field(default_factory=dict)
    documents: dict[uuid.UUID, StoredDocument] = field(default_factory=dict)
    chat_copies: dict[uuid.UUID, tuple[ChatCopy, uuid.UUID, datetime]] = field(default_factory=dict)
    photos: dict[uuid.UUID, StoredPhoto] = field(default_factory=dict)
    phashes: dict[uuid.UUID, int] = field(default_factory=dict)
    # «Зараз» для created_at в outbox: make_fake_services підставляє годинник тесту.
    now: Callable[[], datetime] = field(default=lambda: datetime.now(UTC))
    districts: dict[str, int] = field(
        default_factory=lambda: {"Галицький район": 1, "Шевченківський район": 2}
    )
    notifications: list[_Notification] = field(default_factory=list)
    prefs: dict[tuple[uuid.UUID, uuid.UUID, str], tuple[bool, dict[str, Any]]] = field(
        default_factory=dict
    )


class FakePropertiesRepository:
    def __init__(self, db: PropDb) -> None:
        self.db = db

    async def list_cities(self) -> list[CityOut]:
        return list(self.db.cities.values())

    async def get_city(self, code: str) -> CityOut | None:
        return self.db.cities.get(code)

    async def list_districts(self, city_code: str) -> list[DistrictOut]:
        for b in self.db.buildings.values():
            name = b.data.district
            if name and b.data.city_code == city_code and name not in self.db.districts:
                self.db.districts[name] = len(self.db.districts) + 1
        return [DistrictOut(id=i, name=n) for n, i in sorted(self.db.districts.items())]

    async def properties_by_ids(self, property_ids: list[uuid.UUID]) -> list[PropertyOut]:
        out = [await self.get_property(pid) for pid in property_ids]
        return [p for p in out if p is not None]

    async def property_ids_of_units(self, unit_ids: list[uuid.UUID]) -> dict[uuid.UUID, uuid.UUID]:
        return {u: self.db.units[u].property_id for u in unit_ids if u in self.db.units}

    async def find_building(self, normalized_key: str) -> uuid.UUID | None:
        b = self.db.buildings.get(normalized_key)
        return b.id if b else None

    async def create_building(self, building: NewBuilding) -> uuid.UUID:
        b = _Building(uuid.uuid4(), building)
        self.db.buildings[building.normalized_key] = b
        return b.id

    async def unlocated_buildings(self, limit: int) -> list[UnlocatedBuilding]:
        live = {p.data.building_id for p in self.db.properties.values() if p.archived_at is None}
        return [
            UnlocatedBuilding(
                b.id,
                b.data.city_code,
                self.db.cities[b.data.city_code].name,
                b.data.street,
                b.data.house_number,
                key,
            )
            for key, b in self.db.buildings.items()
            if b.data.lat is None and b.id in live
        ][:limit]

    async def set_location(
        self, building_id: uuid.UUID, lat: float, lon: float, district: str | None
    ) -> None:
        b = self._building(building_id)
        b.data = replace(b.data, lat=lat, lon=lon, district=b.data.district or district)

    def _building(self, building_id: uuid.UUID) -> _Building:
        return next(b for b in self.db.buildings.values() if b.id == building_id)

    async def claims_at(
        self, building_id: uuid.UUID, apartment_norm: str | None
    ) -> list[AddressClaim]:
        return [
            AddressClaim(p.id, p.data.owner_user_id, p.ownership)
            for p in sorted(self.db.properties.values(), key=lambda p: p.created_at)
            if p.data.building_id == building_id
            and p.data.apartment_norm == apartment_norm
            and p.archived_at is None
        ]

    async def rival_claims(self, property_id: uuid.UUID) -> list[AddressClaim]:
        me = self.db.properties.get(property_id)
        if me is None:
            return []
        claims = await self.claims_at(me.data.building_id, me.data.apartment_norm)
        return [c for c in claims if c.property_id != property_id]

    async def stale_unverified(self, before: datetime) -> list[uuid.UUID]:
        out = []
        for p in self.db.properties.values():
            if p.archived_at is not None:
                continue
            if p.ownership is OwnershipStatus.UNVERIFIED and p.created_at < before:
                out.append(p.id)
            elif p.ownership is OwnershipStatus.REJECTED:
                decided = [
                    v.decided_at
                    for v in self.db.verifications.values()
                    if v.property_id == p.id and v.decided_at is not None
                ]
                if max(decided, default=p.created_at) < before:
                    out.append(p.id)
        return out

    async def create_property(self, data: NewProperty) -> uuid.UUID:
        p = _Property(uuid.uuid4(), data, data.entrance, data.floor, data.rooms, data.area)
        self.db.properties[p.id] = p
        return p.id

    def _out(self, p: _Property) -> PropertyOut:
        b = self._building(p.data.building_id).data
        units = [
            UnitOut(id=u.id, kind=u.kind, name=u.name, area=u.area, is_active=True)
            for u in sorted(self.db.units.values(), key=lambda u: u.kind != UnitKind.ENTIRE)
            if u.property_id == p.id
        ]
        return PropertyOut(
            id=p.id,
            owner_user_id=p.data.owner_user_id,
            kind=p.data.kind,
            city_code=b.city_code,
            city=self.db.cities[b.city_code].name,
            street=b.street,
            house_number=b.house_number,
            district=b.district,
            apartment=p.data.apartment,
            entrance=p.entrance,
            floor=p.floor,
            rooms=p.rooms,
            area=p.area,
            has_location=b.lat is not None,
            lat=b.lat,
            lon=b.lon,
            ownership_status=p.ownership,
            ownership_verified_at=p.verified_at,
            units=units,
            created_at=p.created_at,
            details=PropertyDetails.model_validate(
                {k: v for k, v in p.details.items() if k != "v"}
            ),
        )

    async def get_property(
        self, property_id: uuid.UUID, include_archived: bool = False
    ) -> PropertyOut | None:
        p = self.db.properties.get(property_id)
        if p is None or (p.archived_at is not None and not include_archived):
            return None
        return self._out(p)

    async def list_by_owner(self, owner_user_id: uuid.UUID) -> list[PropertyOut]:
        return [
            self._out(p)
            for p in self.db.properties.values()
            if p.data.owner_user_id == owner_user_id and p.archived_at is None
        ]

    async def count_by_owner(self, owner_user_id: uuid.UUID) -> int:
        return len(await self.list_by_owner(owner_user_id))

    async def update_details(
        self,
        property_id: uuid.UUID,
        *,
        entrance: str | None,
        floor: int | None,
        rooms: int,
        area: Decimal | None,
    ) -> None:
        p = self.db.properties[property_id]
        p.entrance, p.floor, p.rooms, p.area = entrance, floor, rooms, area

    async def delete_property(self, property_id: uuid.UUID) -> None:
        self.db.properties.pop(property_id)
        for uid in [u.id for u in self.db.units.values() if u.property_id == property_id]:
            del self.db.units[uid]
        for v in [v for v in self.db.verifications.values() if v.property_id == property_id]:
            del self.db.verifications[v.id]
            for d in [d for d in self.db.documents.values() if d.verification_id == v.id]:
                del self.db.documents[d.id]
        for ph in [p for p in self.db.photos.values() if p.property_id == property_id]:
            del self.db.photos[ph.id]

    async def lock_owned(self, property_id: uuid.UUID, owner_user_id: uuid.UUID) -> bool:
        p = self.db.properties.get(property_id)
        return p is not None and p.archived_at is None and p.data.owner_user_id == owner_user_id

    async def archive_property(self, property_id: uuid.UUID, at: datetime) -> None:
        for v in [v for v in self.db.verifications.values() if v.property_id == property_id]:
            del self.db.verifications[v.id]
            for d in [d for d in self.db.documents.values() if d.verification_id == v.id]:
                del self.db.documents[d.id]
        for ph in [p for p in self.db.photos.values() if p.property_id == property_id]:
            del self.db.photos[ph.id]
        self.db.properties[property_id].archived_at = at

    async def property_id_of_unit(self, unit_id: uuid.UUID) -> uuid.UUID | None:
        u = self.db.units.get(unit_id)
        return u.property_id if u else None

    async def set_profile(self, property_id: uuid.UUID, details: dict[str, Any]) -> None:
        self.db.properties[property_id].details = dict(details)

    async def set_ownership(
        self, property_id: uuid.UUID, status: OwnershipStatus, verified_at: datetime | None
    ) -> None:
        p = self.db.properties[property_id]
        p.ownership, p.verified_at = status, verified_at

    async def add_unit(
        self, property_id: uuid.UUID, kind: UnitKind, name: str, area: Decimal | None
    ) -> uuid.UUID:
        if kind is UnitKind.ENTIRE and any(
            u.property_id == property_id and u.kind is UnitKind.ENTIRE
            for u in self.db.units.values()
        ):
            raise AssertionError("uq_one_entire_unit порушено")
        u = _Unit(uuid.uuid4(), property_id, kind, name, area)
        self.db.units[u.id] = u
        return u.id

    async def delete_room(self, property_id: uuid.UUID, unit_id: uuid.UUID) -> bool:
        u = self.db.units.get(unit_id)
        if u is None or u.property_id != property_id or u.kind is not UnitKind.ROOM:
            return False
        del self.db.units[unit_id]
        return True

    async def count_rooms(self, property_id: uuid.UUID) -> int:
        return sum(
            1
            for u in self.db.units.values()
            if u.property_id == property_id and u.kind is UnitKind.ROOM
        )

    def _v_out(self, v: _Verification) -> VerificationOut:
        docs = [d for d in self.db.documents.values() if d.verification_id == v.id]
        return VerificationOut(
            id=v.id,
            property_id=v.property_id,
            user_id=v.user_id,
            status=v.status,
            is_dev_bypass=v.is_dev_bypass,
            reject_reason=v.reject_reason,
            owner_name_in_doc=v.owner_name_in_doc,
            created_at=v.created_at,
            submitted_at=v.submitted_at,
            decided_at=v.decided_at,
            documents=[
                DocumentOut(
                    id=d.id,
                    filename=d.filename,
                    size_bytes=d.size_bytes,
                    uploaded_at=d.uploaded_at,
                    deleted=d.deleted_at is not None,
                )
                for d in docs
            ],
        )

    async def open_verification(self, property_id: uuid.UUID) -> VerificationOut | None:
        for v in self.db.verifications.values():
            if v.property_id == property_id and v.status in (
                VerificationStatus.DRAFT,
                VerificationStatus.PENDING,
            ):
                return self._v_out(v)
        return None

    async def latest_verification(self, property_id: uuid.UUID) -> VerificationOut | None:
        mine = [v for v in self.db.verifications.values() if v.property_id == property_id]
        return self._v_out(max(mine, key=lambda v: v.seq)) if mine else None

    async def get_verification(self, verification_id: uuid.UUID) -> VerificationOut | None:
        v = self.db.verifications.get(verification_id)
        return self._v_out(v) if v else None

    async def create_verification(
        self,
        user_id: uuid.UUID,
        property_id: uuid.UUID,
        status: VerificationStatus,
        *,
        is_dev_bypass: bool = False,
        submitted_at: datetime | None = None,
        decided_at: datetime | None = None,
    ) -> uuid.UUID:
        if status in (VerificationStatus.DRAFT, VerificationStatus.PENDING) and (
            await self.open_verification(property_id)
        ):
            raise AssertionError("uq_open_ownership_verification порушено")
        v = _Verification(
            uuid.uuid4(),
            user_id,
            property_id,
            status,
            is_dev_bypass=is_dev_bypass,
            submitted_at=submitted_at,
            decided_at=decided_at,
            seq=len(self.db.verifications),
        )
        self.db.verifications[v.id] = v
        return v.id

    async def update_verification(self, verification_id: uuid.UUID, **values: Any) -> None:
        v = self.db.verifications[verification_id]
        for k, val in values.items():
            setattr(v, k, val)

    async def list_pending(self, limit: int) -> list[PendingRow]:
        rows = [
            PendingRow(
                v.id,
                v.property_id,
                v.user_id,
                v.submitted_at,
                sum(1 for d in self.db.documents.values() if d.verification_id == v.id),
            )
            for v in self.db.verifications.values()
            if v.status is VerificationStatus.PENDING
        ]
        return sorted(rows, key=lambda r: r.submitted_at or _T0)[:limit]

    async def count_pending(self) -> int:
        return len(await self.list_pending(10_000))

    async def add_document(
        self,
        document_id: uuid.UUID,
        verification_id: uuid.UUID,
        storage_key: str,
        filename: str,
        size_bytes: int,
    ) -> None:
        self.db.documents[document_id] = StoredDocument(
            document_id, verification_id, storage_key, filename, size_bytes, _T0, None
        )

    async def get_document(self, document_id: uuid.UUID) -> StoredDocument | None:
        return self.db.documents.get(document_id)

    async def list_documents(self, verification_id: uuid.UUID) -> list[StoredDocument]:
        return [d for d in self.db.documents.values() if d.verification_id == verification_id]

    async def delete_document(self, document_id: uuid.UUID) -> None:
        self.db.documents.pop(document_id, None)

    async def mark_document_deleted(self, document_id: uuid.UUID, at: datetime) -> None:
        d = self.db.documents[document_id]
        self.db.documents[document_id] = StoredDocument(
            d.id, d.verification_id, d.storage_key, d.filename, d.size_bytes, d.uploaded_at, at
        )

    async def documents_to_purge(self) -> list[StoredDocument]:
        out = []
        for d in self.db.documents.values():
            v = self.db.verifications[d.verification_id]
            if d.deleted_at is None and v.decided_at is not None:
                out.append(d)
        return out

    async def add_chat_copy(
        self, verification_id: uuid.UUID, chat_id: int, message_id: int, at: datetime
    ) -> None:
        copy = ChatCopy(uuid.uuid4(), chat_id, message_id)
        self.db.chat_copies[copy.id] = (copy, verification_id, at)

    async def chat_copies_to_remove(self, sent_before: datetime) -> list[ChatCopy]:
        out = []
        for copy, verification_id, at in self.db.chat_copies.values():
            v = self.db.verifications.get(verification_id)
            if v is None or v.decided_at is not None or at < sent_before:
                out.append(copy)
        return out

    async def delete_chat_copy(self, copy_id: uuid.UUID) -> None:
        self.db.chat_copies.pop(copy_id, None)

    async def all_documents_of_property(self, property_id: uuid.UUID) -> list[StoredDocument]:
        ids = {v.id for v in self.db.verifications.values() if v.property_id == property_id}
        return [d for d in self.db.documents.values() if d.verification_id in ids]

    async def list_photos(self, property_id: uuid.UUID) -> list[StoredPhoto]:
        mine = [p for p in self.db.photos.values() if p.property_id == property_id]
        return sorted(mine, key=lambda p: p.position)

    async def get_photo(self, photo_id: uuid.UUID) -> StoredPhoto | None:
        return self.db.photos.get(photo_id)

    async def add_photo(self, photo: StoredPhoto, phash: int | None) -> None:
        self.db.photos[photo.id] = photo
        if phash is not None:
            self.db.phashes[photo.id] = phash

    async def delete_photo(self, photo_id: uuid.UUID) -> None:
        self.db.photos.pop(photo_id, None)

    async def set_photo_positions(self, order: list[uuid.UUID]) -> None:
        for position, photo_id in enumerate(order):
            ph = self.db.photos[photo_id]
            self.db.photos[photo_id] = StoredPhoto(
                ph.id, ph.property_id, ph.storage_key, position, ph.width, ph.height
            )

    async def photo_twins(self, property_id: uuid.UUID, max_distance: int) -> list[uuid.UUID]:
        owner = self.db.properties[property_id].data.owner_user_id
        mine = [
            h
            for pid, h in self.db.phashes.items()
            if self.db.photos[pid].property_id == property_id
        ]
        out: list[uuid.UUID] = []
        for pid, h in self.db.phashes.items():
            other = self.db.photos[pid].property_id
            if other == property_id or other in out:
                continue
            if self.db.properties[other].data.owner_user_id == owner:
                continue
            if any(bin((h ^ m) & (2**64 - 1)).count("1") <= max_distance for m in mine):
                out.append(other)
        return out


class FakeNotificationsRepository:
    def __init__(self, db: PropDb) -> None:
        self.db = db

    async def add(
        self,
        user_id: uuid.UUID,
        type_: str,
        payload: dict[str, Any],
        dedupe_key: str,
        send_after: datetime,
    ) -> bool:
        if any(n.dedupe_key == dedupe_key for n in self.db.notifications):
            return False
        self.db.notifications.append(
            _Notification(
                len(self.db.notifications) + 1,
                user_id,
                type_,
                payload,
                dedupe_key,
                send_after,
                created_at=self.db.now(),
            )
        )
        return True

    async def last_id(self, user_id: uuid.UUID) -> int:
        return max((n.id for n in self.db.notifications if n.user_id == user_id), default=0)

    async def count_since(self, user_id: uuid.UUID, type_: str, since: datetime) -> int:
        return sum(
            1
            for n in self.db.notifications
            if n.user_id == user_id and n.type == type_ and n.created_at >= since
        )

    async def count_recent(self, user_id: uuid.UUID, key_prefix: str, since: datetime) -> int:
        return sum(
            1
            for n in self.db.notifications
            if n.user_id == user_id and n.dedupe_key.startswith(key_prefix) and n.send_after > since
        )

    async def claim_next(self, now: datetime, max_attempts: int) -> PendingNotification | None:
        for n in self.db.notifications:
            if n.sent_at is None and n.send_after <= now and n.attempts < max_attempts:
                return PendingNotification(n.id, n.user_id, n.type, dict(n.payload))
        return None

    def _get(self, notification_id: int) -> _Notification:
        return next(n for n in self.db.notifications if n.id == notification_id)

    async def mark_sent(self, notification_id: int, at: datetime) -> None:
        n = self._get(notification_id)
        n.sent_at, n.attempts = at, n.attempts + 1

    async def prefs(
        self, user_id: uuid.UUID, lease_id: uuid.UUID
    ) -> dict[str, tuple[bool, dict[str, Any]]]:
        return {
            t: v for (u, lid, t), v in self.db.prefs.items() if u == user_id and lid == lease_id
        }

    async def set_pref(
        self,
        user_id: uuid.UUID,
        lease_id: uuid.UUID,
        type_: str,
        enabled: bool,
        params: dict[str, Any],
    ) -> None:
        self.db.prefs[(user_id, lease_id, type_)] = (enabled, dict(params))

    async def mark_failed(
        self, notification_id: int, error: str, *, retry_at: datetime | None
    ) -> None:
        n = self._get(notification_id)
        n.last_error = error
        if retry_at is None:
            n.attempts = GIVE_UP_ATTEMPTS
        else:
            n.attempts += 1
            n.send_after = retry_at

    def _delivered(self, user_id: uuid.UUID) -> list[_Notification]:
        return [n for n in self.db.notifications if n.user_id == user_id and n.sent_at]

    async def feed(self, user_id: uuid.UUID, limit: int) -> list[FeedEntry]:
        items = sorted(self._delivered(user_id), key=lambda n: (n.sent_at, n.id), reverse=True)
        return [
            FeedEntry(
                n.id, n.type, dict(n.payload), n.sent_at or n.created_at, n.read_at is not None
            )
            for n in items[:limit]
        ]

    async def unread_count(self, user_id: uuid.UUID) -> int:
        return sum(1 for n in self._delivered(user_id) if n.read_at is None)

    async def mark_all_read(self, user_id: uuid.UUID, at: datetime) -> None:
        for n in self._delivered(user_id):
            n.read_at = n.read_at or at


class FakePrefs:
    """Домішка до FakeNotificationsRepository: налаштування сповіщень."""


class MemoryStorage:
    def __init__(self) -> None:
        self.files: dict[str, bytes] = {}

    async def put(self, key: str, data: bytes) -> None:
        self.files[key] = data

    async def get(self, key: str) -> bytes:
        if key not in self.files:
            raise FileNotFoundInStorage(key)
        return self.files[key]

    async def delete(self, key: str) -> None:
        self.files.pop(key, None)


@dataclass
class SentMessage:
    chat_id: int
    text: str
    buttons: list[Button]
    silent: bool = False


class FakeNotifier:
    def __init__(self, fail: NotifierError | None = None) -> None:
        self.messages: list[SentMessage] = []
        self.documents: list[tuple[int, str, bytes]] = []
        self.deleted: list[tuple[int, int]] = []
        self.fail = fail

    async def send_message(
        self, chat_id: int, text: str, buttons: Sequence[Button] = (), *, silent: bool = False
    ) -> None:
        if self.fail:
            raise self.fail
        self.messages.append(SentMessage(chat_id, text, list(buttons), silent))

    async def send_document(
        self, chat_id: int, filename: str, data: bytes, caption: str | None = None
    ) -> int:
        if self.fail:
            raise self.fail
        self.documents.append((chat_id, filename, data))
        return len(self.documents)

    async def delete_message(self, chat_id: int, message_id: int) -> None:
        if self.fail:
            raise self.fail
        self.deleted.append((chat_id, message_id))


PDF = b"%PDF-1.4\n% fake test document\n%%EOF\n"
__all__ = [
    "PDF",
    "FakeNotificationsRepository",
    "FakeNotifier",
    "FakePropertiesRepository",
    "MemoryStorage",
    "PropDb",
    "PropertyKind",
]
