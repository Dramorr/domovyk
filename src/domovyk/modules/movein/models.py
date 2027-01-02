"""ORM-моделі модуля movein. Лише для repository.py."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import DateTime, Enum, ForeignKey, Integer, SmallInteger, Text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from domovyk.core.db import Base
from domovyk.domain.movein import MoveInStatus


class MoveInRow(Base):
    __tablename__ = "lease_move_in"

    lease_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("leases.id"), primary_key=True
    )
    keys_note: Mapped[str | None] = mapped_column(Text)
    appliances_note: Mapped[str | None] = mapped_column(Text)
    damages_note: Mapped[str | None] = mapped_column(Text)
    status: Mapped[MoveInStatus] = mapped_column(
        Enum(
            MoveInStatus,
            name="move_in_status",
            values_callable=lambda e: [m.value for m in e],
            create_type=False,
            validate_strings=True,
        ),
        server_default="draft",
    )
    revision: Mapped[int] = mapped_column(Integer, server_default="0")
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    confirmed_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class MoveInPhotoRow(Base):
    __tablename__ = "lease_move_in_photos"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    lease_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("lease_move_in.lease_id")
    )
    storage_key: Mapped[str] = mapped_column(Text)
    position: Mapped[int] = mapped_column(SmallInteger)
    width: Mapped[int] = mapped_column(Integer)
    height: Mapped[int] = mapped_column(Integer)
    caption: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
