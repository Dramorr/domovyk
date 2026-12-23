"""DTO модуля applications — те, що повертає й приймає service.py."""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from domovyk.domain.applications import ApplicationStatus, DeclineReason
from domovyk.domain.listings import ListingStatus
from domovyk.domain.showings import ShowingAnswer
from domovyk.modules.showings.schemas import CalendarHours
from domovyk.modules.users.schemas import PartyProfile


class ApplicationIn(BaseModel):
    """APP-NEW: пара слів власнику, необов'язково. Контакти — лише після схвалення."""

    message: str | None = Field(default=None, max_length=600)


class DeclineIn(BaseModel):
    reason: DeclineReason | None = None

    @field_validator("reason")
    @classmethod
    def _by_landlord(cls, value: DeclineReason | None) -> DeclineReason | None:
        if value is DeclineReason.REMOVED:
            raise ValueError("цю причину ставить лише система")
        return value


class ShowingIn(BaseModel):
    """Записатись на слот показу (FR-APP-4)."""

    slot_id: uuid.UUID


class ProposalAnswerIn(BaseModel):
    """Відповідь власника на запропонований час: саме той, який він бачив."""

    starts_at: datetime


class ShowingAnswerIn(BaseModel):
    """Як пройшов показ (FR-APP-5)."""

    answer: ShowingAnswer


class ShowingOut(BaseModel):
    """Запис на показ у заявці."""

    slot_id: uuid.UUID
    starts_at: datetime
    my_answer: ShowingAnswer | None
    can_answer: bool  # показ почався, а я ще не відповів


class SlotChoice(BaseModel):
    """Відкрита година в календарі орендаря. Зайнята — без імені того, хто записався."""

    id: uuid.UUID
    starts_at: datetime
    free: bool
    mine: bool


class ShowingCalendar(CalendarHours):
    """Календар показів очима орендаря."""

    slots: list[SlotChoice]


class BookingOut(BaseModel):
    application_id: uuid.UUID
    display_name: str


class BoardSlot(BaseModel):
    """Слот у списку власника: хто записався."""

    id: uuid.UUID
    starts_at: datetime
    booked: list[BookingOut]


class ProposalOut(BookingOut):
    """Орендар пропонує свій час показу."""

    starts_at: datetime


class ShowingsBoard(CalendarHours):
    """Календар показів власника: відкриті години, записані й пропозиції."""

    listing_id: uuid.UUID | None
    can_add: bool
    group: bool
    slots: list[BoardSlot]
    proposals: list[ProposalOut]


class ListingBrief(BaseModel):
    """Оголошення в заявці — без точної адреси, доки заявку не схвалено (FR-LST-4)."""

    listing_id: uuid.UUID
    property_id: uuid.UUID
    status: ListingStatus
    price_amount: int
    utilities_included: bool
    rooms: int
    area: Decimal | None
    district: str | None
    street: str
    cover_photo_id: uuid.UUID | None


class ContactsOut(BaseModel):
    """Після схвалення (FR-APP-2): телефон іншої сторони й точна адреса."""

    phone: str | None
    house_number: str
    apartment: str | None
    entrance: str | None
    floor: int | None


class ApplicationOut(BaseModel):
    id: uuid.UUID
    status: ApplicationStatus
    my_role: Literal["tenant", "landlord"]
    message: str | None
    decline_reason: DeclineReason | None
    viewed: bool  # власник уже відкривав заявку
    created_at: datetime
    decided_at: datetime | None
    expires_at: datetime
    listing: ListingBrief
    other: PartyProfile  # для орендаря — власник, для власника — орендар
    unread: int
    lease_id: uuid.UUID | None
    showing: ShowingOut | None = None
    proposed_at: datetime | None = None  # час, який пропонує орендар; минулий не показуємо


class ApplicationCard(ApplicationOut):
    contacts: ContactsOut | None
    can_approve: bool
    can_decline: bool
    can_withdraw: bool
    can_create_lease: bool
    can_chat: bool
    can_book: bool = False  # орендар обирає (або змінює) час показу
    can_cancel_showing: bool = False  # будь-яка сторона, до початку показу
