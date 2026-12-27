"""ORM-моделі модуля applications. Лише для repository.py."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, DateTime, Enum, ForeignKey, Identity, Text, func, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from domovyk.core.db import Base
from domovyk.domain.applications import ApplicationStatus

_STATUS = Enum(
    ApplicationStatus,
    name="application_status",
    values_callable=lambda e: [m.value for m in e],
    create_type=False,
    validate_strings=True,
)


class ApplicationRow(Base):
    __tablename__ = "applications"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, server_default=text("gen_random_uuid()")
    )
    listing_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("listings.id"))
    tenant_user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"))
    status: Mapped[ApplicationStatus] = mapped_column(_STATUS, server_default="pending")
    message: Mapped[str | None] = mapped_column(Text)
    decline_reason: Mapped[str | None] = mapped_column(Text)
    lease_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("leases.id"))
    slot_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("showing_slots.id")
    )
    showing_tenant_answer: Mapped[str | None] = mapped_column(Text)
    showing_landlord_answer: Mapped[str | None] = mapped_column(Text)
    # Орендар пропонує свій час огляду; власник приймає або відхиляє.
    proposed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Умови майбутньої оренди (ADR 0043); None — чинні умови квартири (rent_offers).
    deal: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    tenant_agreed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Зміни, які пропонує орендар; чинні умови тим часом лишаються в deal.
    deal_proposal: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    deal_proposed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Умови до змін власника: орендар бачить «було» й «стало», доки не погодить (ADR 0046).
    deal_before: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))
    contacts_revealed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Власник відкрив картку заявки; None — «не переглянуто».
    viewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ApplicationHistoryRow(Base):
    __tablename__ = "application_status_history"

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    application_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("applications.id", ondelete="CASCADE")
    )
    from_status: Mapped[ApplicationStatus | None] = mapped_column(_STATUS)
    to_status: Mapped[ApplicationStatus] = mapped_column(_STATUS)
    changed_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"))
    changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
