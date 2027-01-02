"""Доступ до lease_move_in і lease_move_in_photos. Лише всередині модуля movein."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol

from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert

from domovyk.core.tx import Tx, session_of
from domovyk.domain.movein import MoveInStatus
from domovyk.modules.movein.models import MoveInPhotoRow, MoveInRow


@dataclass(frozen=True)
class MoveInRecord:
    lease_id: uuid.UUID
    status: MoveInStatus
    revision: int
    updated_at: datetime
    keys_note: str | None = None
    appliances_note: str | None = None
    damages_note: str | None = None
    sent_at: datetime | None = None
    confirmed_at: datetime | None = None
    confirmed_by: uuid.UUID | None = None


@dataclass(frozen=True)
class StoredMoveInPhoto:
    id: uuid.UUID
    lease_id: uuid.UUID
    storage_key: str
    position: int
    width: int
    height: int
    caption: str | None = None


class MoveInRepository(Protocol):
    async def get(self, lease_id: uuid.UUID) -> MoveInRecord | None: ...
    async def lock(self, lease_id: uuid.UUID) -> MoveInRecord | None:
        """Рядок під замком до кінця транзакції: правка й надсилання не розминуться."""
        ...

    async def lock_or_create(self, lease_id: uuid.UUID, at: datetime) -> MoveInRecord: ...
    async def update(self, lease_id: uuid.UUID, at: datetime, **values: Any) -> None: ...
    async def delete(self, lease_id: uuid.UUID) -> None:
        """Разом із рядками фото. Файли прибирає сервіс — до цього."""
        ...

    async def existing(self, lease_ids: list[uuid.UUID]) -> list[uuid.UUID]: ...
    async def photos(self, lease_id: uuid.UUID) -> list[StoredMoveInPhoto]: ...
    async def add_photo(self, photo: StoredMoveInPhoto, at: datetime) -> None: ...
    async def set_caption(self, photo_id: uuid.UUID, caption: str | None) -> None: ...
    async def delete_photo(self, photo_id: uuid.UUID) -> None: ...
    async def set_positions(self, photo_ids: list[uuid.UUID]) -> None: ...


def _record(r: MoveInRow) -> MoveInRecord:
    return MoveInRecord(
        lease_id=r.lease_id,
        status=r.status,
        revision=r.revision,
        updated_at=r.updated_at,
        keys_note=r.keys_note,
        appliances_note=r.appliances_note,
        damages_note=r.damages_note,
        sent_at=r.sent_at,
        confirmed_at=r.confirmed_at,
        confirmed_by=r.confirmed_by,
    )


class SqlMoveInRepository:
    def __init__(self, tx: Tx) -> None:
        self._s = session_of(tx)

    async def get(self, lease_id: uuid.UUID) -> MoveInRecord | None:
        row = await self._s.scalar(
            select(MoveInRow)
            .where(MoveInRow.lease_id == lease_id)
            .execution_options(populate_existing=True)
        )
        return _record(row) if row else None

    async def lock(self, lease_id: uuid.UUID) -> MoveInRecord | None:
        row = await self._s.scalar(
            select(MoveInRow)
            .where(MoveInRow.lease_id == lease_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return _record(row) if row else None

    async def lock_or_create(self, lease_id: uuid.UUID, at: datetime) -> MoveInRecord:
        await self._s.execute(
            insert(MoveInRow)
            .values(lease_id=lease_id, created_at=at, updated_at=at)
            .on_conflict_do_nothing(index_elements=["lease_id"])
        )
        record = await self.lock(lease_id)
        if record is None:  # рядок стирають лише разом з орендою
            raise RuntimeError("Стан при заселенні зник під час запису")
        return record

    async def update(self, lease_id: uuid.UUID, at: datetime, **values: Any) -> None:
        await self._s.execute(
            update(MoveInRow).where(MoveInRow.lease_id == lease_id).values(updated_at=at, **values)
        )

    async def delete(self, lease_id: uuid.UUID) -> None:
        await self._s.execute(delete(MoveInRow).where(MoveInRow.lease_id == lease_id))

    async def existing(self, lease_ids: list[uuid.UUID]) -> list[uuid.UUID]:
        if not lease_ids:
            return []
        rows = await self._s.scalars(
            select(MoveInRow.lease_id).where(MoveInRow.lease_id.in_(lease_ids))
        )
        return list(rows)

    async def photos(self, lease_id: uuid.UUID) -> list[StoredMoveInPhoto]:
        rows = await self._s.scalars(
            select(MoveInPhotoRow)
            .where(MoveInPhotoRow.lease_id == lease_id)
            .order_by(MoveInPhotoRow.position, MoveInPhotoRow.created_at, MoveInPhotoRow.id)
            .execution_options(populate_existing=True)
        )
        return [
            StoredMoveInPhoto(
                r.id, r.lease_id, r.storage_key, r.position, r.width, r.height, r.caption
            )
            for r in rows
        ]

    async def add_photo(self, photo: StoredMoveInPhoto, at: datetime) -> None:
        self._s.add(
            MoveInPhotoRow(
                id=photo.id,
                lease_id=photo.lease_id,
                storage_key=photo.storage_key,
                position=photo.position,
                width=photo.width,
                height=photo.height,
                caption=photo.caption,
                created_at=at,
            )
        )
        await self._s.flush()

    async def set_caption(self, photo_id: uuid.UUID, caption: str | None) -> None:
        await self._s.execute(
            update(MoveInPhotoRow).where(MoveInPhotoRow.id == photo_id).values(caption=caption)
        )

    async def delete_photo(self, photo_id: uuid.UUID) -> None:
        await self._s.execute(delete(MoveInPhotoRow).where(MoveInPhotoRow.id == photo_id))

    async def set_positions(self, photo_ids: list[uuid.UUID]) -> None:
        for position, photo_id in enumerate(photo_ids):
            await self._s.execute(
                update(MoveInPhotoRow)
                .where(MoveInPhotoRow.id == photo_id)
                .values(position=position)
            )
