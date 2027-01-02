"""DTO модуля payments — те, що повертає й приймає service.py."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field

from domovyk.domain.leases import PayMethod
from domovyk.domain.payments import ChargeStatus, PaymentStatus


class PaymentOut(BaseModel):
    id: uuid.UUID
    method: PayMethod
    amount: Decimal
    status: PaymentStatus
    payer_name: str
    has_receipt: bool
    receipt_mime: str | None
    mismatches: list[str]
    note: str | None
    dispute_reason: str | None
    created_at: datetime
    decided_at: datetime | None
    # Автозарахування за квитанцією (FR-PAY-3): до цього часу власник може оскаржити.
    dispute_deadline: datetime | None = None
    receipt_bank: str | None = None
    receipt_reference: str | None = None
    operated_at: str | None = None


class ChargeOut(BaseModel):
    id: uuid.UUID
    kind: Literal["rent", "deposit", "utilities", "other"]
    period_month: date
    due_date: date
    amount: Decimal
    paid: Decimal
    remaining: Decimal
    status: ChargeStatus
    payments: list[PaymentOut]
    note: str | None = None  # розбивка комуналки від власника
    can_cancel: bool = False  # власник може скасувати своє нарахування КП без оплат


class PlannedRent(BaseModel):
    """Місячна плата за договором: і вже нарахована, і майбутня."""

    period_month: date
    due_date: date
    amount: Decimal
    status: ChargeStatus


class PaymentsOverview(BaseModel):
    """Розділ «Платежі» в картці оренди (PAY-LIST)."""

    lease_id: uuid.UUID
    my_role: Literal["landlord", "responsible", "co_tenant"]
    pay_method: PayMethod
    # Усі дозволені способи (ADR 0028): готівкою можна відмітити й поза ними.
    pay_methods: list[PayMethod] = Field(default_factory=list)
    next_charge: ChargeOut | None
    charges: list[ChargeOut]
    awaiting_my_decision: int
    # Увесь графік оренди за договором (ADR 0058), за датою.
    schedule: list[PlannedRent] = Field(default_factory=list)


class PayInfo(BaseModel):
    """PAY-REQ: що й куди платити. Повні реквізити — лише учасникам оренди (FR-PAY-8)."""

    charge_id: uuid.UUID
    kind: str
    period_month: date
    amount: Decimal
    method: PayMethod
    methods: list[PayMethod] = Field(default_factory=list)
    card: str | None
    iban: str | None
    fop_iban: str | None = None
    jar_url: str | None
    recipient: str | None
    street: str
    house_number: str
    apartment: str | None


class IncomeMonth(BaseModel):
    """Плата за місяць оренди. vacant — стояла порожня після першої оренди в Домовику."""

    month: int  # 1..12
    amount: Decimal
    state: Literal["rented", "vacant", "none"]  # none — до першої оренди або ще не настав


class IncomeYear(BaseModel):
    year: int
    total: Decimal
    rented: int  # скільки місяців здана (з тих, що вже настали)
    vacant: int
    months: list[IncomeMonth]  # завжди 12


class PropertyIncome(BaseModel):
    """«Надходження»: лише підтверджена орендна плата, записана в Домовику (ADR 0062)."""

    property_id: uuid.UUID
    years: list[IncomeYear]  # від найновішого; порожньо — оренд ще не було


class CashIn(BaseModel):
    amount: Decimal = Field(gt=0)
    note: str | None = Field(default=None, max_length=300)


class UtilityChargeIn(BaseModel):
    """FR-UTL-5: КП платять власнику — він нараховує суму за місяць."""

    period_month: date
    amount: Decimal = Field(gt=0)
    due_date: date
    note: str | None = Field(default=None, max_length=300)


class DecisionIn(BaseModel):
    accept: bool
    reason: str | None = Field(default=None, max_length=500)
