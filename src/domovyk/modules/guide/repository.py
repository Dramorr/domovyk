"""Доступ до property_guides. Лише всередині модуля guide."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Protocol

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert

from domovyk.core.tx import Tx, session_of
from domovyk.modules.guide.models import GuideRow


@dataclass(frozen=True)
class GuideRecord:
    property_id: uuid.UUID
    items_enc: str = field(repr=False)
    updated_at: datetime


class GuideRepository(Protocol):
    async def get(self, property_id: uuid.UUID) -> GuideRecord | None: ...
    async def put(self, property_id: uuid.UUID, items_enc: str, at: datetime) -> None: ...
    async def delete(self, property_id: uuid.UUID) -> None: ...


class SqlGuideRepository:
    def __init__(self, tx: Tx) -> None:
        self._s = session_of(tx)

    async def get(self, property_id: uuid.UUID) -> GuideRecord | None:
        row = await self._s.scalar(select(GuideRow).where(GuideRow.property_id == property_id))
        return GuideRecord(row.property_id, row.items_enc, row.updated_at) if row else None

    async def put(self, property_id: uuid.UUID, items_enc: str, at: datetime) -> None:
        row = insert(GuideRow).values(property_id=property_id, items_enc=items_enc, updated_at=at)
        await self._s.execute(
            row.on_conflict_do_update(
                index_elements=["property_id"], set_={"items_enc": items_enc, "updated_at": at}
            )
        )

    async def delete(self, property_id: uuid.UUID) -> None:
        await self._s.execute(delete(GuideRow).where(GuideRow.property_id == property_id))
