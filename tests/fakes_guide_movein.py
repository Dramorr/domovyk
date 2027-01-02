"""Фейкові репозиторії модулів guide і movein для юніт-тестів. Лише вигадані дані."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any

from domovyk.domain.movein import MoveInStatus
from domovyk.modules.guide.repository import GuideRecord
from domovyk.modules.movein.repository import MoveInRecord, StoredMoveInPhoto


@dataclass
class GuideDb:
    guides: dict[uuid.UUID, GuideRecord] = field(default_factory=dict)


class FakeGuideRepository:
    def __init__(self, db: GuideDb) -> None:
        self.db = db

    async def get(self, property_id: uuid.UUID) -> GuideRecord | None:
        return self.db.guides.get(property_id)

    async def put(self, property_id: uuid.UUID, items_enc: str, at: datetime) -> None:
        self.db.guides[property_id] = GuideRecord(property_id, items_enc, at)

    async def delete(self, property_id: uuid.UUID) -> None:
        self.db.guides.pop(property_id, None)


@dataclass
class MoveInDb:
    rows: dict[uuid.UUID, MoveInRecord] = field(default_factory=dict)
    photos: dict[uuid.UUID, StoredMoveInPhoto] = field(default_factory=dict)
    fail_on_add: bool = False  # зімітувати збій БД після запису файла


class FakeMoveInRepository:
    def __init__(self, db: MoveInDb) -> None:
        self.db = db

    async def get(self, lease_id: uuid.UUID) -> MoveInRecord | None:
        return self.db.rows.get(lease_id)

    async def lock(self, lease_id: uuid.UUID) -> MoveInRecord | None:
        return self.db.rows.get(lease_id)

    async def lock_or_create(self, lease_id: uuid.UUID, at: datetime) -> MoveInRecord:
        return self.db.rows.setdefault(lease_id, MoveInRecord(lease_id, MoveInStatus.DRAFT, 0, at))

    async def update(self, lease_id: uuid.UUID, at: datetime, **values: Any) -> None:
        self.db.rows[lease_id] = replace(self.db.rows[lease_id], updated_at=at, **values)

    async def delete(self, lease_id: uuid.UUID) -> None:
        self.db.rows.pop(lease_id, None)
        for photo in await self.photos(lease_id):
            del self.db.photos[photo.id]

    async def existing(self, lease_ids: list[uuid.UUID]) -> list[uuid.UUID]:
        return [i for i in lease_ids if i in self.db.rows]

    async def photos(self, lease_id: uuid.UUID) -> list[StoredMoveInPhoto]:
        mine = [p for p in self.db.photos.values() if p.lease_id == lease_id]
        return sorted(mine, key=lambda p: p.position)

    async def add_photo(self, photo: StoredMoveInPhoto, at: datetime) -> None:
        if self.db.fail_on_add:
            raise RuntimeError("збій БД")
        self.db.photos[photo.id] = photo

    async def set_caption(self, photo_id: uuid.UUID, caption: str | None) -> None:
        self.db.photos[photo_id] = replace(self.db.photos[photo_id], caption=caption)

    async def delete_photo(self, photo_id: uuid.UUID) -> None:
        del self.db.photos[photo_id]

    async def set_positions(self, photo_ids: list[uuid.UUID]) -> None:
        for position, photo_id in enumerate(photo_ids):
            self.db.photos[photo_id] = replace(self.db.photos[photo_id], position=position)
