"""DTO модуля showings — те, що повертає й приймає service.py."""

from __future__ import annotations

import uuid
from datetime import date, datetime, time

from pydantic import BaseModel

from domovyk.domain.showings import SlotStatus


class SlotIn(BaseModel):
    """Година показу за Києвом, яку пропонує орендар (FR-APP-4)."""

    day: date
    start: time


class DayIn(BaseModel):
    """Години дня за Києвом: від першого до останнього початку показу. Без годин — день закрито."""

    day: date
    first: time | None = None
    last: time | None = None


class GroupIn(BaseModel):
    """Чи приймає власник кількох людей одразу."""

    group: bool


class CalendarHours(BaseModel):
    """Що показує календар: години дня й найближчий та найдальший час показу."""

    hours: list[str]  # «08:00»
    lead_minutes: int
    horizon_days: int


class SlotOut(BaseModel):
    id: uuid.UUID
    listing_id: uuid.UUID
    host_user_id: uuid.UUID
    starts_at: datetime
    status: SlotStatus
