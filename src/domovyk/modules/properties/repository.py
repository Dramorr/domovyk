"""Доступ до districts, buildings, properties, units, user_verifications (ownership),
verification_documents, document_chat_copies. Лише всередині модуля properties."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any, Protocol

from sqlalchemy import Row, delete, func, literal_column, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert

from domovyk.core.tx import Tx, session_of
from domovyk.domain.properties import OwnershipStatus, PropertyKind, UnitKind, VerificationStatus
from domovyk.domain.property_profile import upgrade_details
from domovyk.modules.properties.models import (
    BuildingRow,
    CityRow,
    DistrictRow,
    DocumentChatCopyRow,
    PropertyPhotoRow,
    PropertyRow,
    UnitRow,
    VerificationDocumentRow,
    VerificationRow,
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

OWNERSHIP_KIND = "ownership"


@dataclass(frozen=True)
class NewBuilding:
    city_code: str
    street: str
    house_number: str
    normalized_key: str
    district: str | None
    lat: float | None
    lon: float | None
    place_id: str | None


@dataclass(frozen=True)
class UnlocatedBuilding:
    """Будинок без точки на карті: шукаємо її ще раз у фоні."""

    id: uuid.UUID
    city_code: str
    city: str
    street: str
    house_number: str
    normalized_key: str


@dataclass(frozen=True)
class NewProperty:
    owner_user_id: uuid.UUID
    kind: PropertyKind
    building_id: uuid.UUID
    apartment: str | None
    apartment_norm: str | None
    entrance: str | None
    floor: int | None
    rooms: int
    area: Decimal | None


@dataclass(frozen=True)
class StoredDocument:
    id: uuid.UUID
    verification_id: uuid.UUID
    storage_key: str
    filename: str
    size_bytes: int
    uploaded_at: datetime
    deleted_at: datetime | None


@dataclass(frozen=True)
class ChatCopy:
    """Повідомлення з документом у чаті модератора."""

    id: uuid.UUID
    chat_id: int
    message_id: int


@dataclass(frozen=True)
class StoredPhoto:
    id: uuid.UUID
    property_id: uuid.UUID
    storage_key: str
    position: int
    width: int
    height: int


@dataclass(frozen=True)
class AddressClaim:
    """Живий об'єкт на адресі: хто на неї претендує і чи підтвердив власність (ADR 0024)."""

    property_id: uuid.UUID
    owner_user_id: uuid.UUID
    ownership_status: OwnershipStatus


@dataclass(frozen=True)
class PendingRow:
    verification_id: uuid.UUID
    property_id: uuid.UUID
    user_id: uuid.UUID
    submitted_at: datetime | None
    documents_count: int


class PropertiesRepository(Protocol):
    async def list_cities(self) -> list[CityOut]: ...
    async def get_city(self, code: str) -> CityOut | None: ...
    async def list_districts(self, city_code: str) -> list[DistrictOut]: ...
    async def properties_by_ids(self, property_ids: list[uuid.UUID]) -> list[PropertyOut]:
        """Неархівовані об'єкти з юнітами — пакетом (пошук, M6)."""
        ...

    async def property_ids_of_units(
        self, unit_ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, uuid.UUID]: ...
    async def find_building(self, normalized_key: str) -> uuid.UUID | None: ...
    async def create_building(self, building: NewBuilding) -> uuid.UUID: ...
    async def unlocated_buildings(self, limit: int) -> list[UnlocatedBuilding]:
        """Будинки з живими об'єктами, але без точки. Порядок випадковий: безнадійні
        адреси не займають чергу щоразу."""
        ...

    async def set_location(
        self, building_id: uuid.UUID, lat: float, lon: float, district: str | None
    ) -> None:
        """Точка на карті; район — лише якщо його ще не було."""
        ...

    async def claims_at(
        self, building_id: uuid.UUID, apartment_norm: str | None
    ) -> list[AddressClaim]:
        """Усі живі об'єкти на цій адресі (неперевірених може бути кілька, ADR 0024)."""
        ...

    async def rival_claims(self, property_id: uuid.UUID) -> list[AddressClaim]:
        """Інші живі об'єкти на тій самій адресі, що й цей."""
        ...

    async def stale_unverified(self, before: datetime) -> list[uuid.UUID]:
        """Неперевірені, створені до `before`, і відхилені з рішенням до `before`."""
        ...

    async def create_property(self, data: NewProperty) -> uuid.UUID: ...
    async def get_property(
        self, property_id: uuid.UUID, include_archived: bool = False
    ) -> PropertyOut | None: ...
    async def list_by_owner(self, owner_user_id: uuid.UUID) -> list[PropertyOut]: ...
    async def count_by_owner(self, owner_user_id: uuid.UUID) -> int: ...
    async def lock_owned(self, property_id: uuid.UUID, owner_user_id: uuid.UUID) -> bool:
        """Замкнути рядок не архівованої квартири цього власника; False — такої вже немає."""
        ...

    async def update_details(
        self,
        property_id: uuid.UUID,
        *,
        entrance: str | None,
        floor: int | None,
        rooms: int,
        area: Decimal | None,
    ) -> None: ...
    async def delete_property(self, property_id: uuid.UUID) -> None: ...
    async def archive_property(self, property_id: uuid.UUID, at: datetime) -> None: ...
    async def property_id_of_unit(self, unit_id: uuid.UUID) -> uuid.UUID | None: ...
    async def set_profile(self, property_id: uuid.UUID, details: dict[str, Any]) -> None: ...
    async def set_ownership(
        self, property_id: uuid.UUID, status: OwnershipStatus, verified_at: datetime | None
    ) -> None: ...

    async def add_unit(
        self, property_id: uuid.UUID, kind: UnitKind, name: str, area: Decimal | None
    ) -> uuid.UUID: ...
    async def delete_room(self, property_id: uuid.UUID, unit_id: uuid.UUID) -> bool: ...
    async def count_rooms(self, property_id: uuid.UUID) -> int: ...

    async def open_verification(self, property_id: uuid.UUID) -> VerificationOut | None: ...
    async def latest_verification(self, property_id: uuid.UUID) -> VerificationOut | None: ...
    async def get_verification(self, verification_id: uuid.UUID) -> VerificationOut | None: ...
    async def create_verification(
        self,
        user_id: uuid.UUID,
        property_id: uuid.UUID,
        status: VerificationStatus,
        *,
        is_dev_bypass: bool = False,
        submitted_at: datetime | None = None,
        decided_at: datetime | None = None,
    ) -> uuid.UUID: ...
    async def update_verification(self, verification_id: uuid.UUID, **values: Any) -> None: ...
    async def list_pending(self, limit: int) -> list[PendingRow]: ...
    async def count_pending(self) -> int: ...

    async def add_document(
        self,
        document_id: uuid.UUID,
        verification_id: uuid.UUID,
        storage_key: str,
        filename: str,
        size_bytes: int,
    ) -> None: ...
    async def get_document(self, document_id: uuid.UUID) -> StoredDocument | None: ...
    async def list_documents(self, verification_id: uuid.UUID) -> list[StoredDocument]: ...
    async def delete_document(self, document_id: uuid.UUID) -> None: ...
    async def mark_document_deleted(self, document_id: uuid.UUID, at: datetime) -> None: ...
    async def documents_to_purge(self) -> list[StoredDocument]: ...
    async def add_chat_copy(
        self, verification_id: uuid.UUID, chat_id: int, message_id: int, at: datetime
    ) -> None: ...
    async def chat_copies_to_remove(self, sent_before: datetime) -> list[ChatCopy]: ...
    async def delete_chat_copy(self, copy_id: uuid.UUID) -> None: ...
    async def all_documents_of_property(self, property_id: uuid.UUID) -> list[StoredDocument]: ...

    async def list_photos(self, property_id: uuid.UUID) -> list[StoredPhoto]: ...
    async def get_photo(self, photo_id: uuid.UUID) -> StoredPhoto | None: ...
    async def add_photo(self, photo: StoredPhoto, phash: int | None) -> None: ...
    async def delete_photo(self, photo_id: uuid.UUID) -> None: ...
    async def set_photo_positions(self, order: list[uuid.UUID]) -> None:
        """Позиції 0..n-1 у порядку списку (0 — обкладинка)."""
        ...

    async def photo_twins(self, property_id: uuid.UUID, max_distance: int) -> list[uuid.UUID]:
        """Об'єкти інших власників, де є фото з pHash не далі max_distance біт (FR-LST-5)."""
        ...


_PROPERTY_COLUMNS: tuple[Any, ...] = (
    PropertyRow,
    BuildingRow.city_code,
    CityRow.name.label("city"),
    BuildingRow.street,
    BuildingRow.house_number,
    DistrictRow.name.label("district"),
    literal_column("ST_Y(buildings.location::geometry)").label("lat"),
    literal_column("ST_X(buildings.location::geometry)").label("lon"),
)


def _property_query() -> Any:
    return (
        select(*_PROPERTY_COLUMNS)
        .join(BuildingRow, BuildingRow.id == PropertyRow.building_id)
        .join(CityRow, CityRow.code == BuildingRow.city_code)
        .outerjoin(DistrictRow, DistrictRow.id == BuildingRow.district_id)
    )


def _city(row: CityRow) -> CityOut:
    return CityOut(
        code=row.code,
        name=row.name,
        region=row.region,
        status=row.status,
        lat=row.center_lat,
        lon=row.center_lon,
    )


def _details(raw: dict[str, Any] | None) -> PropertyDetails:
    """Анкета з БД. Невідомі (старі) ключі ігноруються, "v" — службове.

    Старі версії анкети спершу доводяться до поточної (`upgrade_details`).
    """
    data = {k: v for k, v in upgrade_details(raw).items() if k in PropertyDetails.model_fields}
    return PropertyDetails.model_validate(data)


class SqlPropertiesRepository:
    def __init__(self, tx: Tx) -> None:
        self._s = session_of(tx)

    # -------------------------------------------------------------- міста

    async def list_cities(self) -> list[CityOut]:
        rows = await self._s.scalars(select(CityRow).order_by(CityRow.sort_order, CityRow.name))
        return [_city(r) for r in rows]

    async def get_city(self, code: str) -> CityOut | None:
        row = await self._s.get(CityRow, code)
        return _city(row) if row else None

    async def list_districts(self, city_code: str) -> list[DistrictOut]:
        rows = await self._s.scalars(
            select(DistrictRow)
            .where(DistrictRow.city_code == city_code, DistrictRow.parent_id.is_(None))
            .order_by(DistrictRow.name)
        )
        return [DistrictOut(id=r.id, name=r.name) for r in rows]

    async def properties_by_ids(self, property_ids: list[uuid.UUID]) -> list[PropertyOut]:
        if not property_ids:
            return []
        rows = (
            await self._s.execute(
                _property_query()
                .where(PropertyRow.id.in_(property_ids))
                .where(PropertyRow.archived_at.is_(None))
                .execution_options(populate_existing=True)
            )
        ).all()
        units = await self._units([r[0].id for r in rows])
        return [self._to_out(r, units[r[0].id]) for r in rows]

    async def property_ids_of_units(self, unit_ids: list[uuid.UUID]) -> dict[uuid.UUID, uuid.UUID]:
        if not unit_ids:
            return {}
        rows = await self._s.execute(
            select(UnitRow.id, UnitRow.property_id).where(UnitRow.id.in_(unit_ids))
        )
        return {r[0]: r[1] for r in rows}

    # -------------------------------------------------------------- будинки

    async def find_building(self, normalized_key: str) -> uuid.UUID | None:
        return await self._s.scalar(
            select(BuildingRow.id).where(BuildingRow.normalized_key == normalized_key)
        )

    async def _district_id(self, city_code: str, name: str) -> int:
        stmt = (
            insert(DistrictRow)
            .values(city_code=city_code, name=name)
            .on_conflict_do_nothing(index_elements=[DistrictRow.city_code, DistrictRow.name])
            .returning(DistrictRow.id)
        )
        district_id = await self._s.scalar(stmt)
        if district_id is None:
            district_id = await self._s.scalar(
                select(DistrictRow.id).where(
                    DistrictRow.city_code == city_code, DistrictRow.name == name
                )
            )
        if district_id is None:
            raise RuntimeError("Район не знайдено після вставки")
        return int(district_id)

    async def create_building(self, building: NewBuilding) -> uuid.UUID:
        district_id = (
            await self._district_id(building.city_code, building.district)
            if building.district
            else None
        )
        stmt = (
            insert(BuildingRow)
            .values(
                city_code=building.city_code,
                street=building.street,
                house_number=building.house_number,
                normalized_key=building.normalized_key,
                district_id=district_id,
                geocoder_place_id=building.place_id,
            )
            .on_conflict_do_nothing(index_elements=[BuildingRow.normalized_key])
            .returning(BuildingRow.id)
        )
        building_id = await self._s.scalar(stmt)
        if building_id is None:  # паралельно створили той самий будинок
            found = await self.find_building(building.normalized_key)
            if found is None:
                raise RuntimeError("Будинок зник під час створення")
            return found
        if building.lat is not None and building.lon is not None:
            await self._set_point(building_id, building.lat, building.lon)
        return building_id

    async def _set_point(self, building_id: uuid.UUID, lat: float, lon: float) -> None:
        await self._s.execute(
            text(
                "UPDATE buildings SET location = "
                "ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)::geography WHERE id = :id"
            ),
            {"lon": lon, "lat": lat, "id": building_id},
        )

    async def unlocated_buildings(self, limit: int) -> list[UnlocatedBuilding]:
        rows = await self._s.execute(
            select(BuildingRow, CityRow.name)
            .join(CityRow, CityRow.code == BuildingRow.city_code)
            .where(
                literal_column("buildings.location").is_(None),
                select(PropertyRow.id)
                .where(PropertyRow.building_id == BuildingRow.id, PropertyRow.archived_at.is_(None))
                .exists(),
            )
            .order_by(func.random())
            .limit(limit)
        )
        return [
            UnlocatedBuilding(b.id, b.city_code, city, b.street, b.house_number, b.normalized_key)
            for b, city in rows
        ]

    async def set_location(
        self, building_id: uuid.UUID, lat: float, lon: float, district: str | None
    ) -> None:
        await self._set_point(building_id, lat, lon)
        row = await self._s.get(BuildingRow, building_id)
        if row is not None and row.district_id is None and district:
            row.district_id = await self._district_id(row.city_code, district)

    # -------------------------------------------------------------- об'єкти

    async def claims_at(
        self, building_id: uuid.UUID, apartment_norm: str | None
    ) -> list[AddressClaim]:
        rows = await self._s.execute(
            select(PropertyRow.id, PropertyRow.owner_user_id, PropertyRow.ownership_status)
            .where(
                PropertyRow.building_id == building_id,
                func.coalesce(PropertyRow.apartment_number_norm, "") == (apartment_norm or ""),
                PropertyRow.archived_at.is_(None),
            )
            .order_by(PropertyRow.created_at)
        )
        return [AddressClaim(r[0], r[1], r[2]) for r in rows]

    async def rival_claims(self, property_id: uuid.UUID) -> list[AddressClaim]:
        me = (
            await self._s.execute(
                select(PropertyRow.building_id, PropertyRow.apartment_number_norm).where(
                    PropertyRow.id == property_id
                )
            )
        ).first()
        if me is None:
            return []
        return [c for c in await self.claims_at(me[0], me[1]) if c.property_id != property_id]

    async def stale_unverified(self, before: datetime) -> list[uuid.UUID]:
        last_decision = (
            select(func.max(VerificationRow.decided_at))
            .where(
                VerificationRow.property_id == PropertyRow.id,
                VerificationRow.kind == OWNERSHIP_KIND,
            )
            .scalar_subquery()
        )
        rows = await self._s.scalars(
            select(PropertyRow.id).where(
                PropertyRow.archived_at.is_(None),
                (
                    (PropertyRow.ownership_status == OwnershipStatus.UNVERIFIED)
                    & (PropertyRow.created_at < before)
                )
                | (
                    (PropertyRow.ownership_status == OwnershipStatus.REJECTED)
                    & (func.coalesce(last_decision, PropertyRow.created_at) < before)
                ),
            )
        )
        return list(rows)

    async def create_property(self, data: NewProperty) -> uuid.UUID:
        row = PropertyRow(
            owner_user_id=data.owner_user_id,
            kind=data.kind,
            building_id=data.building_id,
            apartment_number=data.apartment,
            apartment_number_norm=data.apartment_norm,
            entrance=data.entrance,
            floor=data.floor,
            rooms=data.rooms,
            area_total=data.area,
        )
        self._s.add(row)
        await self._s.flush()
        return row.id

    async def _units(self, property_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[UnitOut]]:
        result: dict[uuid.UUID, list[UnitOut]] = {pid: [] for pid in property_ids}
        if not property_ids:
            return result
        rows = await self._s.scalars(
            select(UnitRow)
            .where(UnitRow.property_id.in_(property_ids))
            .order_by(UnitRow.kind, UnitRow.created_at)
        )
        for u in rows:
            result[u.property_id].append(
                UnitOut(id=u.id, kind=u.kind, name=u.name, area=u.area, is_active=u.is_active)
            )
        return result

    @staticmethod
    def _to_out(row: Row[Any], units: list[UnitOut]) -> PropertyOut:
        p: PropertyRow = row[0]
        return PropertyOut(
            id=p.id,
            owner_user_id=p.owner_user_id,
            kind=p.kind,
            city_code=row.city_code,
            city=row.city,
            street=row.street,
            house_number=row.house_number,
            district=row.district,
            apartment=p.apartment_number,
            entrance=p.entrance,
            floor=p.floor,
            rooms=p.rooms,
            area=p.area_total,
            has_location=row.lat is not None,
            lat=row.lat,
            lon=row.lon,
            ownership_status=p.ownership_status,
            ownership_verified_at=p.ownership_verified_at,
            units=units,
            created_at=p.created_at,
            details=_details(p.details),
        )

    async def get_property(
        self, property_id: uuid.UUID, include_archived: bool = False
    ) -> PropertyOut | None:
        query = _property_query().where(PropertyRow.id == property_id)
        if not include_archived:
            query = query.where(PropertyRow.archived_at.is_(None))
        row = (await self._s.execute(query.execution_options(populate_existing=True))).first()
        if row is None:
            return None
        units = await self._units([property_id])
        return self._to_out(row, units[property_id])

    async def list_by_owner(self, owner_user_id: uuid.UUID) -> list[PropertyOut]:
        rows = (
            await self._s.execute(
                _property_query()
                .where(PropertyRow.owner_user_id == owner_user_id)
                .where(PropertyRow.archived_at.is_(None))
                .order_by(PropertyRow.created_at)
                .execution_options(populate_existing=True)
            )
        ).all()
        units = await self._units([r[0].id for r in rows])
        return [self._to_out(r, units[r[0].id]) for r in rows]

    async def lock_owned(self, property_id: uuid.UUID, owner_user_id: uuid.UUID) -> bool:
        found = await self._s.scalar(
            select(PropertyRow.id)
            .where(
                PropertyRow.id == property_id,
                PropertyRow.owner_user_id == owner_user_id,
                PropertyRow.archived_at.is_(None),
            )
            .with_for_update(key_share=True)
        )
        return found is not None

    async def count_by_owner(self, owner_user_id: uuid.UUID) -> int:
        count = await self._s.scalar(
            select(func.count())
            .select_from(PropertyRow)
            .where(PropertyRow.owner_user_id == owner_user_id, PropertyRow.archived_at.is_(None))
        )
        return int(count or 0)

    async def update_details(
        self,
        property_id: uuid.UUID,
        *,
        entrance: str | None,
        floor: int | None,
        rooms: int,
        area: Decimal | None,
    ) -> None:
        await self._s.execute(
            update(PropertyRow)
            .where(PropertyRow.id == property_id)
            .values(entrance=entrance, floor=floor, rooms=rooms, area_total=area)
        )

    async def delete_property(self, property_id: uuid.UUID) -> None:
        await self._s.execute(delete(PropertyRow).where(PropertyRow.id == property_id))

    async def archive_property(self, property_id: uuid.UUID, at: datetime) -> None:
        """Лишити рядок (і юніти) для історії оренд; перевірки, документи й фото — прибрати."""
        await self._s.execute(
            delete(PropertyPhotoRow).where(PropertyPhotoRow.property_id == property_id)
        )
        await self._s.execute(
            delete(VerificationRow).where(VerificationRow.property_id == property_id)
        )
        await self._s.execute(
            update(PropertyRow).where(PropertyRow.id == property_id).values(archived_at=at)
        )

    async def property_id_of_unit(self, unit_id: uuid.UUID) -> uuid.UUID | None:
        return await self._s.scalar(select(UnitRow.property_id).where(UnitRow.id == unit_id))

    async def set_profile(self, property_id: uuid.UUID, details: dict[str, Any]) -> None:
        await self._s.execute(
            update(PropertyRow).where(PropertyRow.id == property_id).values(details=details)
        )

    async def set_ownership(
        self, property_id: uuid.UUID, status: OwnershipStatus, verified_at: datetime | None
    ) -> None:
        await self._s.execute(
            update(PropertyRow)
            .where(PropertyRow.id == property_id)
            .values(ownership_status=status, ownership_verified_at=verified_at)
        )

    # ---------------------------------------------------------------- юніти

    async def add_unit(
        self, property_id: uuid.UUID, kind: UnitKind, name: str, area: Decimal | None
    ) -> uuid.UUID:
        row = UnitRow(property_id=property_id, kind=kind, name=name, area=area)
        self._s.add(row)
        await self._s.flush()
        return row.id

    async def delete_room(self, property_id: uuid.UUID, unit_id: uuid.UUID) -> bool:
        result = await self._s.execute(
            delete(UnitRow).where(
                UnitRow.id == unit_id,
                UnitRow.property_id == property_id,
                UnitRow.kind == UnitKind.ROOM,
            )
        )
        return bool(getattr(result, "rowcount", 0))

    async def count_rooms(self, property_id: uuid.UUID) -> int:
        count = await self._s.scalar(
            select(func.count())
            .select_from(UnitRow)
            .where(UnitRow.property_id == property_id, UnitRow.kind == UnitKind.ROOM)
        )
        return int(count or 0)

    # ----------------------------------------------------------- перевірки

    async def _verification_out(self, row: VerificationRow) -> VerificationOut:
        if row.property_id is None:  # kind='ownership' завжди з об'єктом (CHECK у БД)
            raise RuntimeError("Перевірка власності без об'єкта")
        docs = await self.list_documents(row.id)
        return VerificationOut(
            id=row.id,
            property_id=row.property_id,
            user_id=row.user_id,
            status=row.status,
            is_dev_bypass=row.is_dev_bypass,
            reject_reason=row.reject_reason,
            owner_name_in_doc=row.owner_name_in_doc,
            created_at=row.created_at,
            submitted_at=row.submitted_at,
            decided_at=row.decided_at,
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
        row = await self._s.scalar(
            select(VerificationRow)
            .where(
                VerificationRow.property_id == property_id,
                VerificationRow.kind == OWNERSHIP_KIND,
                VerificationRow.status.in_([VerificationStatus.DRAFT, VerificationStatus.PENDING]),
            )
            .execution_options(populate_existing=True)
        )
        return await self._verification_out(row) if row else None

    async def latest_verification(self, property_id: uuid.UUID) -> VerificationOut | None:
        row = await self._s.scalar(
            select(VerificationRow)
            .where(
                VerificationRow.property_id == property_id,
                VerificationRow.kind == OWNERSHIP_KIND,
            )
            .order_by(VerificationRow.created_at.desc())
            .limit(1)
            .execution_options(populate_existing=True)
        )
        return await self._verification_out(row) if row else None

    async def get_verification(self, verification_id: uuid.UUID) -> VerificationOut | None:
        row = await self._s.scalar(
            select(VerificationRow)
            .where(VerificationRow.id == verification_id, VerificationRow.kind == OWNERSHIP_KIND)
            .execution_options(populate_existing=True)
        )
        return await self._verification_out(row) if row else None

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
        row = VerificationRow(
            user_id=user_id,
            kind=OWNERSHIP_KIND,
            status=status,
            property_id=property_id,
            is_dev_bypass=is_dev_bypass,
            submitted_at=submitted_at,
            decided_at=decided_at,
        )
        self._s.add(row)
        await self._s.flush()
        await self._s.refresh(row)
        return row.id

    async def update_verification(self, verification_id: uuid.UUID, **values: Any) -> None:
        await self._s.execute(
            update(VerificationRow).where(VerificationRow.id == verification_id).values(**values)
        )

    async def list_pending(self, limit: int) -> list[PendingRow]:
        docs = (
            select(func.count())
            .select_from(VerificationDocumentRow)
            .where(VerificationDocumentRow.verification_id == VerificationRow.id)
            .scalar_subquery()
        )
        rows = (
            await self._s.execute(
                select(
                    VerificationRow.id,
                    VerificationRow.property_id,
                    VerificationRow.user_id,
                    VerificationRow.submitted_at,
                    docs,
                )
                .where(
                    VerificationRow.kind == OWNERSHIP_KIND,
                    VerificationRow.status == VerificationStatus.PENDING,
                )
                .order_by(VerificationRow.submitted_at)
                .limit(limit)
            )
        ).all()
        return [PendingRow(r[0], r[1], r[2], r[3], int(r[4])) for r in rows]

    async def count_pending(self) -> int:
        count = await self._s.scalar(
            select(func.count())
            .select_from(VerificationRow)
            .where(
                VerificationRow.kind == OWNERSHIP_KIND,
                VerificationRow.status == VerificationStatus.PENDING,
            )
        )
        return int(count or 0)

    # ------------------------------------------------------------ документи

    async def add_document(
        self,
        document_id: uuid.UUID,
        verification_id: uuid.UUID,
        storage_key: str,
        filename: str,
        size_bytes: int,
    ) -> None:
        self._s.add(
            VerificationDocumentRow(
                id=document_id,
                verification_id=verification_id,
                storage_key=storage_key,
                filename=filename,
                size_bytes=size_bytes,
            )
        )
        await self._s.flush()

    @staticmethod
    def _doc(row: VerificationDocumentRow) -> StoredDocument:
        return StoredDocument(
            id=row.id,
            verification_id=row.verification_id,
            storage_key=row.storage_key,
            filename=row.filename,
            size_bytes=row.size_bytes,
            uploaded_at=row.uploaded_at,
            deleted_at=row.deleted_at,
        )

    async def get_document(self, document_id: uuid.UUID) -> StoredDocument | None:
        row = await self._s.get(VerificationDocumentRow, document_id, populate_existing=True)
        return self._doc(row) if row else None

    async def list_documents(self, verification_id: uuid.UUID) -> list[StoredDocument]:
        rows = await self._s.scalars(
            select(VerificationDocumentRow)
            .where(VerificationDocumentRow.verification_id == verification_id)
            .order_by(VerificationDocumentRow.uploaded_at, VerificationDocumentRow.id)
            .execution_options(populate_existing=True)
        )
        return [self._doc(r) for r in rows]

    async def delete_document(self, document_id: uuid.UUID) -> None:
        await self._s.execute(
            delete(VerificationDocumentRow).where(VerificationDocumentRow.id == document_id)
        )

    async def mark_document_deleted(self, document_id: uuid.UUID, at: datetime) -> None:
        await self._s.execute(
            update(VerificationDocumentRow)
            .where(VerificationDocumentRow.id == document_id)
            .values(deleted_at=at)
        )

    async def documents_to_purge(self) -> list[StoredDocument]:
        """Файли перевірок, за якими вже є рішення."""
        rows = await self._s.scalars(
            select(VerificationDocumentRow)
            .join(VerificationRow, VerificationRow.id == VerificationDocumentRow.verification_id)
            .where(
                VerificationDocumentRow.deleted_at.is_(None),
                VerificationRow.decided_at.is_not(None),
            )
        )
        return [self._doc(r) for r in rows]

    async def add_chat_copy(
        self, verification_id: uuid.UUID, chat_id: int, message_id: int, at: datetime
    ) -> None:
        self._s.add(
            DocumentChatCopyRow(
                verification_id=verification_id, chat_id=chat_id, message_id=message_id, sent_at=at
            )
        )
        await self._s.flush()

    async def chat_copies_to_remove(self, sent_before: datetime) -> list[ChatCopy]:
        """Рішення вже є, перевірку стерто або копія застара."""
        rows = await self._s.scalars(
            select(DocumentChatCopyRow)
            .outerjoin(VerificationRow, VerificationRow.id == DocumentChatCopyRow.verification_id)
            .where(
                or_(
                    DocumentChatCopyRow.verification_id.is_(None),
                    VerificationRow.decided_at.is_not(None),
                    DocumentChatCopyRow.sent_at < sent_before,
                )
            )
        )
        return [ChatCopy(r.id, r.chat_id, r.message_id) for r in rows]

    async def delete_chat_copy(self, copy_id: uuid.UUID) -> None:
        await self._s.execute(delete(DocumentChatCopyRow).where(DocumentChatCopyRow.id == copy_id))

    async def all_documents_of_property(self, property_id: uuid.UUID) -> list[StoredDocument]:
        rows = await self._s.scalars(
            select(VerificationDocumentRow)
            .join(VerificationRow, VerificationRow.id == VerificationDocumentRow.verification_id)
            .where(VerificationRow.property_id == property_id)
        )
        return [self._doc(r) for r in rows]

    # -------------------------------------------------------------- фото

    @staticmethod
    def _photo(row: PropertyPhotoRow) -> StoredPhoto:
        return StoredPhoto(
            id=row.id,
            property_id=row.property_id,
            storage_key=row.storage_key,
            position=row.position,
            width=row.width,
            height=row.height,
        )

    async def list_photos(self, property_id: uuid.UUID) -> list[StoredPhoto]:
        rows = await self._s.scalars(
            select(PropertyPhotoRow)
            .where(PropertyPhotoRow.property_id == property_id)
            .order_by(PropertyPhotoRow.position, PropertyPhotoRow.created_at, PropertyPhotoRow.id)
            .execution_options(populate_existing=True)
        )
        return [self._photo(r) for r in rows]

    async def get_photo(self, photo_id: uuid.UUID) -> StoredPhoto | None:
        row = await self._s.get(PropertyPhotoRow, photo_id, populate_existing=True)
        return self._photo(row) if row else None

    async def add_photo(self, photo: StoredPhoto, phash: int | None) -> None:
        self._s.add(
            PropertyPhotoRow(
                id=photo.id,
                property_id=photo.property_id,
                storage_key=photo.storage_key,
                position=photo.position,
                width=photo.width,
                height=photo.height,
                phash=phash,
            )
        )
        await self._s.flush()

    async def delete_photo(self, photo_id: uuid.UUID) -> None:
        await self._s.execute(delete(PropertyPhotoRow).where(PropertyPhotoRow.id == photo_id))

    async def set_photo_positions(self, order: list[uuid.UUID]) -> None:
        for position, photo_id in enumerate(order):
            await self._s.execute(
                update(PropertyPhotoRow)
                .where(PropertyPhotoRow.id == photo_id)
                .values(position=position)
            )

    async def photo_twins(self, property_id: uuid.UUID, max_distance: int) -> list[uuid.UUID]:
        rows = await self._s.execute(
            text(
                """
                SELECT DISTINCT o.property_id
                FROM property_photos p
                JOIN properties mine ON mine.id = p.property_id
                JOIN property_photos o ON o.property_id <> p.property_id
                JOIN properties other ON other.id = o.property_id
                WHERE p.property_id = :pid
                  AND other.owner_user_id <> mine.owner_user_id
                  AND p.phash IS NOT NULL AND o.phash IS NOT NULL
                  AND bit_count((p.phash # o.phash)::bit(64)) <= :d
                """
            ),
            {"pid": property_id, "d": max_distance},
        )
        return [r[0] for r in rows]
