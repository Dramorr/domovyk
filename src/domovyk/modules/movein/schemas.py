"""DTO модуля movein — те, що повертає й приймає service.py."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from domovyk.domain.movein import CAPTION_MAX, NOTE_MAX, MoveInStatus


class MoveInPhoto(BaseModel):
    id: uuid.UUID
    width: int
    height: int
    caption: str | None  # «Кухня»


class MoveInOut(BaseModel):
    """Стан квартири на початку цієї оренди. Орендар чернетки не бачить: вона для нього порожня."""

    lease_id: uuid.UUID
    my_role: Literal["landlord", "responsible", "co_tenant"]
    status: MoveInStatus
    # Росте з кожним надсиланням: орендар підтверджує саме те, що бачив.
    revision: int
    keys: str | None
    appliances: str | None
    damages: str | None
    photos: list[MoveInPhoto]
    sent_at: datetime | None
    confirmed_at: datetime | None
    can_edit: bool  # власник, чернетка, оренда чинна
    can_send: bool  # те саме, і є що надсилати
    can_reopen: bool  # власник повертає надіслане в чернетку
    can_confirm: bool  # відповідальний орендар, надіслано


class MoveInIn(BaseModel):
    keys: str | None = Field(default=None, max_length=NOTE_MAX)
    appliances: str | None = Field(default=None, max_length=NOTE_MAX)
    damages: str | None = Field(default=None, max_length=NOTE_MAX)


class CaptionIn(BaseModel):
    caption: str | None = Field(default=None, max_length=CAPTION_MAX)


class ConfirmIn(BaseModel):
    revision: int


class MoveInBrief(BaseModel):
    """Для рядка: стан, коли він настав, скільки фото."""

    status: MoveInStatus
    at: datetime
    photos: int
