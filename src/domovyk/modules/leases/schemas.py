"""DTO модуля leases — те, що повертає й приймає service.py."""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Literal, Self

from pydantic import BaseModel, Field, model_validator

from domovyk.domain.leases import (
    LeaseOrigin,
    LeaseStatus,
    MemberRole,
    PayMethod,
    default_due_day,
)
from domovyk.domain.properties import UnitKind
from domovyk.domain.property_profile import ChildrenPolicy, PetsPolicy
from domovyk.modules.properties.service import PropertyOut
from domovyk.modules.users.schemas import PartyProfile

PartyRole = Literal["landlord", "responsible", "co_tenant"]


PETS_ALLOWED = frozenset({PetsPolicy.CATS, PetsPolicy.SMALL_DOGS, PetsPolicy.ANY})


class LeaseTerms(BaseModel):
    """Пункти договору (FR-LSE-2) з типовими значеннями (BOT_FLOWS LSE-NEW, крок 9)."""

    visits_notice_hours: int = Field(default=24, ge=0, le=168)
    minor_repairs: Literal["tenant", "landlord"] = "tenant"
    # Уточнення до pets_allowed (ADR 0033). None — старі умови: лише «так / ні».
    pets: PetsPolicy | None = None
    pets_allowed: bool = False
    utilities_payer: Literal["tenant_direct", "landlord", "included"] = "tenant_direct"
    residence_registration: bool = False
    early_termination_notice_days: int = Field(default=30, ge=0, le=90)
    # Не поля, а сталі пункти (ADR 0028): капремонт — власник, піднайм — лише з письмової
    # згоди власника (ст. 774, 823 ЦКУ), вікно оскарження оплат — PaymentsConfig.
    # Старі оренди з цими ключами в jsonb читаються: зайве pydantic ігнорує.

    @model_validator(mode="after")
    def _pets_agree(self) -> Self:
        if self.pets is not None:
            self.pets_allowed = self.pets in PETS_ALLOWED
        return self


AgreementState = Literal["none", "agreed", "proposed", "declined"]


class Agreement(BaseModel):
    """Хто погодив поточні умови (FR-LSE-10) — для смужки прогресу в картці оренди."""

    tenant: AgreementState
    landlord: AgreementState


class ProposalIn(BaseModel):
    """Орендар пропонує зміни умов. Реквізити оплати задає лише власник."""

    start_date: date
    months: int = Field(ge=1, le=35)
    rent_amount: int
    # Не задано — день початку оренди (до 28-го): гроші в день підписання (ADR 0028).
    rent_due_day: int | None = None
    deposit_amount: int | None = None
    terms: LeaseTerms = Field(default_factory=LeaseTerms)

    @model_validator(mode="after")
    def _due_day(self) -> Self:
        if self.rent_due_day is None:
            self.rent_due_day = default_due_day(self.start_date)
        return self


class TermsSnapshot(BaseModel):
    """Умови оренди цілком, без реквізитів: «було» або «пропонують»."""

    start_date: date
    end_date: date
    months: int
    rent_amount: int
    rent_due_day: int
    deposit_amount: int | None
    terms: LeaseTerms


class ProposalOut(TermsSnapshot):
    by: PartyRole
    proposed_at: datetime


class TerminationIn(BaseModel):
    date: date
    reason: str | None = Field(default=None, max_length=600)


class TerminationOut(BaseModel):
    """FR-LSE-7: розірвання, ініційоване однією зі сторін."""

    date: date
    reason: str
    by: PartyRole
    requested_at: datetime


class RespondIn(BaseModel):
    accept: bool


class PayDisplay(BaseModel):
    """Як показуємо реквізити до активації: замасковано (FR-PAY-8).

    `method` — основний спосіб (перший безготівковий), `methods` — усі дозволені (ADR 0028).
    """

    method: PayMethod
    methods: list[PayMethod] = Field(default_factory=list)
    masked: str | None
    recipient: str | None
    masks: dict[str, str] = Field(default_factory=dict)


class LeaseDeal(BaseModel):
    """Оренда очима заявки: договір ще підписують (огляд можна призначити) і чинна ціна."""

    signing: bool
    rent_amount: int


class OfferedDeal(BaseModel):
    """Умови квартири як умови майбутньої оренди: звідси починають домовлятись (ADR 0043)."""

    terms: ProposalIn
    pay: PayDisplay


def _pay_methods(
    single: PayMethod | None, many: list[PayMethod]
) -> tuple[PayMethod, list[PayMethod]]:
    """Кілька способів оплати (ADR 0028): порядок як у PayMethod; основний — безготівковий."""
    chosen = set(many) | ({single} if single and not many else set())
    if not chosen:
        raise ValueError("Обери, як платити")
    ordered = [m for m in PayMethod if m in chosen]
    primary = next((m for m in ordered if m is not PayMethod.CASH), PayMethod.CASH)
    return primary, ordered


class PayDetailsIn(BaseModel):
    """Реквізити — шифруються (FR-PAY-8). Для готівки не потрібні."""

    card: str | None = Field(default=None, max_length=30)
    iban: str | None = Field(default=None, max_length=40)
    fop_iban: str | None = Field(default=None, max_length=40)
    jar_url: str | None = Field(default=None, max_length=200)
    recipient_name: str | None = Field(default=None, max_length=120)


class LeaseConditions(BaseModel):
    """Умови, які власник задає й може змінювати до активації.

    Реквізити: незаповнені поля беруться зі збережених (оренди чи умов квартири).
    """

    start_date: date
    months: int = Field(ge=1, le=35)
    rent_amount: int
    # Не задано — день початку оренди (до 28-го): гроші в день підписання (ADR 0028).
    rent_due_day: int | None = None
    deposit_amount: int | None = None
    pay_method: PayMethod | None = None
    pay_methods: list[PayMethod] = Field(default_factory=list)
    pay_details: PayDetailsIn | None = None
    terms: LeaseTerms = Field(default_factory=LeaseTerms)

    @model_validator(mode="after")
    def _normalize(self) -> Self:
        self.pay_method, self.pay_methods = _pay_methods(self.pay_method, self.pay_methods)
        if self.rent_due_day is None:
            self.rent_due_day = default_due_day(self.start_date)
        return self


class RentOfferIn(BaseModel):
    """Умови оренди квартири (ADR 0027): без конкретної дати — її обирають з орендарем.

    Реквізити: незаповнені поля лишаються збережені (вводити вдруге не треба).
    """

    # Мінімальний строк; None — «не визначено» (ADR 0028). Строк самої оренди — при домовленості.
    min_months: int | None = Field(default=None, ge=1, le=35)
    rent_amount: int
    deposit_amount: int | None = None
    available_from: date | None = None
    pay_method: PayMethod | None = None
    pay_methods: list[PayMethod] = Field(default_factory=list)
    pay_details: PayDetailsIn | None = None
    terms: LeaseTerms = Field(default_factory=LeaseTerms)
    # Правила, яких немає в договорі (ADR 0033); тварини й реєстрація — у terms.
    children: ChildrenPolicy | None = None
    max_occupants: int | None = Field(default=None, ge=1, le=20)

    @model_validator(mode="after")
    def _normalize(self) -> Self:
        self.pay_method, self.pay_methods = _pay_methods(self.pay_method, self.pay_methods)
        return self


class RentOfferOut(BaseModel):
    property_id: uuid.UUID
    min_months: int | None
    rent_amount: int
    deposit_amount: int | None
    available_from: date | None
    pay: PayDisplay
    terms: LeaseTerms
    updated_at: datetime
    # Діюче запрошення від квартири (ADR 0027), якщо є: до якого часу діє.
    invite_expires_at: datetime | None = None


class LeaseCreate(LeaseConditions):
    property_id: uuid.UUID
    unit_id: uuid.UUID | None = None  # None — «весь об'єкт»


class MemberOut(BaseModel):
    user_id: uuid.UUID
    display_name: str
    avatar_version: str | None = None
    role: PartyRole
    joined_at: datetime | None


class TenantCard(PartyProfile):
    """Картка орендаря для власника: номер — лише поки оренда чинна."""

    phone: str | None = None


class InviteOut(BaseModel):
    """Токен показуємо лише раз — у базі лише його хеш (FR-LSE-1)."""

    token: str
    role: MemberRole
    expires_at: datetime


class PendingInvite(BaseModel):
    role: MemberRole
    expires_at: datetime


class LeaseSummary(BaseModel):
    id: uuid.UUID
    property_id: uuid.UUID
    status: LeaseStatus
    my_role: PartyRole
    street: str
    house_number: str
    apartment: str | None
    unit_kind: UnitKind
    unit_name: str
    start_date: date
    end_date: date
    rent_amount: int
    unread: int


class LeaseOut(LeaseSummary):
    months_total: int
    months_left: int
    currency: str
    rent_due_day: int
    deposit_amount: int | None
    pay: PayDisplay
    terms: LeaseTerms
    terms_accepted_at: datetime | None
    agreement: Agreement
    proposal: ProposalOut | None
    before: TermsSnapshot | None = None  # умови до змін власника, яких орендар ще не погодив
    termination: TerminationOut | None = None
    can_terminate: bool = False
    termination_earliest: date | None = None
    members: list[MemberOut]
    pending_invites: list[PendingInvite]
    can_edit: bool
    can_invite_co_tenant: bool
    created_at: datetime
    application_id: uuid.UUID | None = None  # заявка, з якої оренда виросла


class RentalPeriod(BaseModel):
    """Коли квартиру справді здавали: кінець — з урахуванням розірвання (ADR 0062)."""

    lease_id: uuid.UUID
    status: LeaseStatus  # active / ending / ended
    start_date: date
    last_day: date


class LeaseForContract(BaseModel):
    """Що потрібно модулю contracts: оренда, сторони, об'єкт і відбиток погоджених умов."""

    lease: LeaseOut
    property: PropertyOut
    origin: LeaseOrigin
    landlord_user_id: uuid.UUID
    responsible_user_id: uuid.UUID | None
    viewer_user_id: uuid.UUID | None
    conditions_hash: str
    ended_at: datetime | None = None


class InvitePreview(BaseModel):
    """Що бачить людина за посиланням, до того як приєднатися (INV-ACCEPT)."""

    valid: bool
    reason: Literal[
        "ok",
        "expired",
        "used",
        "revoked",
        "not_found",
        "own_lease",
        "already_member",
        "lease_limit",
        "busy",
    ]
    role: MemberRole | None = None
    landlord_name: str | None = None
    street: str | None = None
    house_number: str | None = None
    apartment: str | None = None
    rent_amount: int | None = None
    start_date: date | None = None
    end_date: date | None = None
    lease_id: uuid.UUID | None = None
    # Запрошення від квартири (ADR 0027): оренди ще немає — показуємо умови квартири.
    property_id: uuid.UUID | None = None
    months: int | None = None
    rent_due_day: int | None = None
    deposit_amount: int | None = None
    terms: LeaseTerms | None = None
