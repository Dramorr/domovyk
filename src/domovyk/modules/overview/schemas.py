"""DTO модуля overview: етап і картка «Зараз» (ADR 0023)."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel

from domovyk.domain.leases import LeaseStatus, PayMethod
from domovyk.domain.listings import ListingStatus
from domovyk.domain.overview import NowCode, Stage, Target, Tone, UpcomingKind
from domovyk.domain.utilities import MeterKind
from domovyk.modules.movein.service import MoveInBrief
from domovyk.modules.payments.service import ChargeOut


class NowOut(BaseModel):
    """Одна наступна дія: код (текст — у локалізації), тон і куди веде кнопка."""

    code: NowCode
    tone: Tone
    target: Target
    count: int | None = None
    on: date | None = None


class LifeOut(BaseModel):
    """Жива оренда одним поглядом: підписи в рядках «Платежі», «Договір» (ADR 0036)."""

    # Найближче, що ще не оплачено й не передано на підтвердження, — смуга оплати в орендаря.
    next_charge: ChargeOut | None
    # Нараховане сплачено — коли наступна місячна плата за договором (ADR 0058).
    next_rent_on: date | None = None
    # Оплати, які чекають рішення власника: скільки, на яку суму; спосіб — коли він один.
    to_confirm: int = 0
    to_confirm_amount: Decimal | None = None
    to_confirm_method: PayMethod | None = None
    last_payment_at: datetime | None = None
    meters: int = 0
    meters_due: bool = False  # вікно подачі відкрите, і показники чекають саме мене
    last_reading_on: date | None = None
    contract_signed_at: datetime | None = None


class UpcomingOut(BaseModel):
    """Рядок «Найближчого» на сторінці зданої квартири (ADR 0062)."""

    kind: UpcomingKind
    on: date  # день плати; показники — останній день вікна, що відкрите, або початок наступного
    now: bool = False  # вікно вже відкрите — чекаємо показник
    until: date | None = None  # показники: до якого дня приймають
    amount: Decimal | None = None
    meter_kinds: list[MeterKind] = []
    mine: bool = False  # показники подає сам власник


class PropertyOverview(BaseModel):
    """Квартира власника: етап, «Зараз» і підписи рядків на головній і сторінці об'єкта."""

    property_id: uuid.UUID
    stage: Stage
    now: NowOut
    lease_id: uuid.UUID | None  # відкрита оренда (етапи «Оформлюю», «Здано», «Завершення»)
    lease_status: LeaseStatus | None
    listing_status: ListingStatus | None
    new_applications: int
    chat_unread: int
    has_history: bool  # є завершені чи скасовані оренди
    cover_photo_id: uuid.UUID | None = None
    price_amount: int | None = None  # з оренди, а поки її немає — з умов квартири
    ends_on: date | None = None  # кінець оренди (або домовлена дата розірвання)
    open_applications: int = 0
    answer_until: datetime | None = None  # найближчий строк відповіді на нову заявку
    next_showing_at: datetime | None = None  # найближчий огляд, на який хтось записався
    showing_proposals: int = 0  # орендарі пропонують свій час огляду
    deals_waiting: int = 0  # заявки, де в умовах хід власника (ADR 0043)
    life: LifeOut | None = None  # лише для активної оренди й завершення
    upcoming: list[UpcomingOut] = []  # чинна оренда: за датою, найближче перше
    last_ended_on: date | None = None  # коли скінчилась остання завершена оренда
    move_in: MoveInBrief | None = None


class LeaseOverview(BaseModel):
    """Сторінка оренди (орендар, співмешканець): етап і «Зараз»."""

    lease_id: uuid.UUID
    stage: Stage
    now: NowOut
    life: LifeOut | None = None
    move_in: MoveInBrief | None = None
    guide_at: datetime | None = None  # «Як тут усе працює» змінено; None — показувати нічого


class AttentionOut(BaseModel):
    """Скільки речей чекає дії людини в кожному режимі — для крапки біля перемикача режимів.

    Рахуємо лише «Зараз» з тоном `action`: очікування іншої сторони крапки не ставить.
    """

    landlord: int  # квартири, де «Зараз» чекає власника
    tenant: int  # оренди й заявки, які чекають орендаря чи співмешканця
