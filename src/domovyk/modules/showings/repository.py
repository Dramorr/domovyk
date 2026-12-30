"""Доступ до showing_slots і showing_settings. Лише всередині модуля showings."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Protocol

from sqlalchemy import func, select, text, update
from sqlalchemy.dialects.postgresql import insert

from domovyk.core.tx import Tx, session_of
from domovyk.domain.showings import SlotStatus
from domovyk.modules.showings.models import ShowingSettingsRow, SlotRow
from domovyk.modules.showings.schemas import SlotOut


def _out(r: SlotRow) -> SlotOut:
    return SlotOut(
        id=r.id,
        listing_id=r.listing_id,
        host_user_id=r.host_user_id,
        starts_at=r.starts_at,
        status=r.status,
    )


class ShowingsRepository(Protocol):
    async def open(self, listing_id: uuid.UUID, host_id: uuid.UUID, starts_at: datetime) -> SlotOut:
        """Відкрита година, заблокована до кінця транзакції. Уже відкрита — повертає її ж."""
        ...

    async def fill(self, listing_id: uuid.UUID, host_id: uuid.UUID, starts: list[datetime]) -> int:
        """Відкрити кілька годин; уже відкриті лишаються як є. Повертає, скільки нових."""
        ...

    async def get(self, slot_id: uuid.UUID) -> SlotOut | None: ...
    async def lock(self, slot_id: uuid.UUID) -> SlotOut | None:
        """SELECT … FOR UPDATE: двоє не займуть одну годину одночасними запитами."""
        ...

    async def by_ids(self, slot_ids: list[uuid.UUID]) -> list[SlotOut]: ...
    async def by_listing(self, listing_id: uuid.UUID, after: datetime) -> list[SlotOut]:
        """Слоти, що ще не почались, за часом початку."""
        ...

    async def set_status(self, slot_id: uuid.UUID, status: SlotStatus) -> None: ...
    async def group(self, property_id: uuid.UUID) -> bool: ...
    async def set_group(self, property_id: uuid.UUID, value: bool) -> None: ...


class SqlShowingsRepository:
    def __init__(self, tx: Tx) -> None:
        self._s = session_of(tx)

    async def fill(self, listing_id: uuid.UUID, host_id: uuid.UUID, starts: list[datetime]) -> int:
        if not starts:
            return 0
        opened = await self._s.scalars(
            insert(SlotRow)
            .values(
                [
                    {
                        "listing_id": listing_id,
                        "host_user_id": host_id,
                        "starts_at": at,
                        "status": SlotStatus.OPEN,
                    }
                    for at in starts
                ]
            )
            .on_conflict_do_nothing(
                index_elements=[SlotRow.listing_id, SlotRow.starts_at],
                index_where=text("status = 'open'"),
            )
            .returning(SlotRow.id)
        )
        return len(opened.all())

    async def open(self, listing_id: uuid.UUID, host_id: uuid.UUID, starts_at: datetime) -> SlotOut:
        await self.fill(listing_id, host_id, [starts_at])
        is_open = SlotRow.status == SlotStatus.OPEN
        row = (
            await self._s.scalars(
                select(SlotRow)
                .where(SlotRow.listing_id == listing_id, SlotRow.starts_at == starts_at, is_open)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).one()
        return _out(row)

    async def get(self, slot_id: uuid.UUID) -> SlotOut | None:
        row = await self._s.get(SlotRow, slot_id, populate_existing=True)
        return _out(row) if row else None

    async def lock(self, slot_id: uuid.UUID) -> SlotOut | None:
        row = await self._s.scalar(
            select(SlotRow)
            .where(SlotRow.id == slot_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return _out(row) if row else None

    async def by_ids(self, slot_ids: list[uuid.UUID]) -> list[SlotOut]:
        if not slot_ids:
            return []
        rows = await self._s.scalars(select(SlotRow).where(SlotRow.id.in_(slot_ids)))
        return [_out(r) for r in rows]

    async def by_listing(self, listing_id: uuid.UUID, after: datetime) -> list[SlotOut]:
        rows = await self._s.scalars(
            select(SlotRow)
            .where(SlotRow.listing_id == listing_id, SlotRow.starts_at > after)
            .order_by(SlotRow.starts_at)
            .execution_options(populate_existing=True)
        )
        return [_out(r) for r in rows]

    async def set_status(self, slot_id: uuid.UUID, status: SlotStatus) -> None:
        await self._s.execute(update(SlotRow).where(SlotRow.id == slot_id).values(status=status))

    async def group(self, property_id: uuid.UUID) -> bool:
        value = await self._s.scalar(
            select(ShowingSettingsRow.group_showings).where(
                ShowingSettingsRow.property_id == property_id
            )
        )
        return bool(value)

    async def set_group(self, property_id: uuid.UUID, value: bool) -> None:
        await self._s.execute(
            insert(ShowingSettingsRow)
            .values(property_id=property_id, group_showings=value)
            .on_conflict_do_update(
                index_elements=[ShowingSettingsRow.property_id],
                set_={"group_showings": value, "updated_at": func.now()},
            )
        )
