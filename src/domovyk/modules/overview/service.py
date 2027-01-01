"""Публічний інтерфейс модуля overview: етап квартири й картка «Зараз» (ADR 0023).

Нічого не зберігає: збирає факти через сервіси інших модулів, а рішення
приймає чиста логіка `domain/overview.py`. Ті самі коди потім можуть
використати бот і сайт.
"""

from __future__ import annotations

import uuid
from dataclasses import replace
from datetime import date
from decimal import Decimal

from domovyk.domain.applications import OPEN as OPEN_APPLICATIONS
from domovyk.domain.applications import ApplicationStatus, DealTurn
from domovyk.domain.leases import LeaseStatus
from domovyk.domain.overview import (
    SIGNING_STATUSES,
    LeaseFacts,
    Now,
    PropertyFacts,
    Tone,
    lease_now,
    property_now,
    property_stage,
)
from domovyk.domain.payments import ChargeStatus, PaymentStatus
from domovyk.modules.applications.service import ApplicationsService
from domovyk.modules.contracts.service import ContractsService
from domovyk.modules.leases.service import LeaseOut, LeasesService
from domovyk.modules.listings.service import ListingsService
from domovyk.modules.overview.schemas import (
    AttentionOut,
    LeaseOverview,
    LifeOut,
    NowOut,
    PropertyOverview,
)
from domovyk.modules.payments.service import PaymentsOverview, PaymentsService
from domovyk.modules.properties.service import PropertiesService
from domovyk.modules.utilities.service import UtilitiesService

__all__ = [
    "AttentionOut",
    "LeaseOverview",
    "LifeOut",
    "NowOut",
    "OverviewService",
    "PropertyOverview",
]

_OPEN = frozenset(
    {
        LeaseStatus.DRAFT,
        LeaseStatus.AWAITING_TENANT,
        LeaseStatus.AWAITING_SIGNATURES,
        LeaseStatus.ACTIVE,
        LeaseStatus.ENDING,
    }
)
_LIVE = frozenset({LeaseStatus.ACTIVE, LeaseStatus.ENDING})
_PAID = frozenset({PaymentStatus.AUTO_ACCEPTED, PaymentStatus.CONFIRMED})
_PAYABLE = frozenset({ChargeStatus.DUE, ChargeStatus.OVERDUE})
_MY_DEAL = frozenset({DealTurn.SETUP, DealTurn.LANDLORD, DealTurn.AGREED})
_UNPAID = _PAYABLE | {ChargeStatus.UPCOMING}


class OverviewService:
    def __init__(
        self,
        properties: PropertiesService,
        listings: ListingsService,
        applications: ApplicationsService,
        leases: LeasesService,
        contracts: ContractsService,
        payments: PaymentsService,
        utilities: UtilitiesService,
    ) -> None:
        self._properties = properties
        self._listings = listings
        self._applications = applications
        self._leases = leases
        self._contracts = contracts
        self._payments = payments
        self._utilities = utilities

    async def property(self, telegram_uid: int, property_id: uuid.UUID) -> PropertyOverview:
        """Сторінка квартири власника. Чужа квартира — NotFound від properties."""
        out, lease, pays = await self._property(telegram_uid, property_id)
        photos = await self._properties.photos(telegram_uid, property_id)
        out.cover_photo_id = photos[0].id if photos else None
        if lease is not None:
            out.price_amount = lease.rent_amount
            out.ends_on = _ends_on(lease)
            out.life = await self._life(telegram_uid, lease, pays)
        else:
            offer = await self._leases.rent_offer(telegram_uid, property_id)
            out.price_amount = offer.rent_amount if offer else None
        if out.open_applications:
            board = await self._applications.board(telegram_uid, property_id)
            out.next_showing_at = min((s.starts_at for s in board.slots if s.booked), default=None)
            out.showing_proposals = len(board.proposals)
        return out

    async def _property(
        self, telegram_uid: int, property_id: uuid.UUID
    ) -> tuple[PropertyOverview, LeaseOut | None, PaymentsOverview | None]:
        """Етап і «Зараз» — без підписів рядків: для крапки біля перемикача їх не треба."""
        prop = await self._properties.get_mine(telegram_uid, property_id)
        mine = [
            x
            for x in await self._leases.list_mine(telegram_uid)
            if x.property_id == property_id and x.my_role == "landlord"
        ]
        current = next((x for x in mine if x.status in _OPEN), None)
        listing = (await self._listings.state(telegram_uid, property_id)).listing
        listing_status = listing.status if listing else None

        open_apps = []
        # Поки оренду підписують, інші заявники ще чекають (ADR 0035).
        waiting = current is None or current.status in SIGNING_STATUSES
        if waiting and listing is not None:
            incoming = await self._applications.incoming(telegram_uid, property_id)
            open_apps = [a for a in incoming if a.status in OPEN_APPLICATIONS]
        new_apps = [a for a in open_apps if a.status is ApplicationStatus.PENDING]
        # Поки з кимось оформлюють оренду, до договору з іншим не перейти.
        deals = [a for a in open_apps if a.deal_turn in _MY_DEAL] if current is None else []

        lease: LeaseOut | None = None
        pays: PaymentsOverview | None = None
        if current is not None:
            lease = await self._leases.get(telegram_uid, current.id)
            pays = await self._pays(telegram_uid, lease)
            now = await self._lease_now(telegram_uid, lease, pays)
        else:
            completeness = prop.completeness
            now = property_now(
                PropertyFacts(
                    ownership=prop.ownership_status,
                    publishable=bool(completeness and completeness.publishable),
                    listing=listing_status,
                    new_applications=len(new_apps),
                    deals_waiting=len(deals),
                )
            )
        out = PropertyOverview(
            property_id=property_id,
            stage=property_stage(current.status if current else None, listing_status),
            now=_out(now),
            lease_id=current.id if current else None,
            lease_status=current.status if current else None,
            listing_status=listing_status,
            new_applications=len(new_apps),
            chat_unread=current.unread if current else 0,
            has_history=any(x.status not in _OPEN for x in mine),
            open_applications=len(open_apps),
            answer_until=min((a.expires_at for a in new_apps), default=None),
            deals_waiting=len(deals),
        )
        return out, lease, pays

    async def lease(self, telegram_uid: int, lease_id: uuid.UUID) -> LeaseOverview:
        """Сторінка оренди (для орендаря й співмешканця; власник бачить квартиру)."""
        lease = await self._leases.get(telegram_uid, lease_id)
        pays = await self._pays(telegram_uid, lease)
        return LeaseOverview(
            lease_id=lease_id,
            stage=property_stage(lease.status, None),
            now=_out(await self._lease_now(telegram_uid, lease, pays)),
            life=await self._life(telegram_uid, lease, pays),
        )

    async def attention(self, telegram_uid: int) -> AttentionOut:
        """Що чекає дії в кожному режимі (крапка біля перемикача, ADR 0023).

        Та сама логіка, що й картка «Зараз»: квартира чи оренда рахується,
        коли її «Зараз» має тон `action`. У типового власника 1–2 квартири,
        тож окремого запиту в БД під це не робимо.
        """
        landlord = 0
        for prop in await self._properties.list_mine(telegram_uid):
            ov, _, _ = await self._property(telegram_uid, prop.id)
            landlord += ov.now.tone is Tone.ACTION
        tenant = 0
        for item in await self._leases.list_mine(telegram_uid):
            if item.my_role == "landlord" or item.status not in _OPEN:
                continue
            lease = await self._leases.get(telegram_uid, item.id)
            pays = await self._pays(telegram_uid, lease)
            tenant += (await self._lease_now(telegram_uid, lease, pays)).tone is Tone.ACTION
        apps = await self._applications.mine(telegram_uid)
        tenant += sum(1 for a in apps if a.deal_turn is DealTurn.TENANT)
        return AttentionOut(landlord=landlord, tenant=tenant)

    async def _pays(self, telegram_uid: int, lease: LeaseOut) -> PaymentsOverview | None:
        if lease.status not in _LIVE:
            return None
        return await self._payments.overview(telegram_uid, lease.id)

    async def _life(
        self, telegram_uid: int, lease: LeaseOut, pays: PaymentsOverview | None
    ) -> LifeOut | None:
        if pays is None:
            return None
        every = [p for c in pays.charges for p in c.payments]
        wait = [p for p in every if p.status is PaymentStatus.PENDING_LANDLORD]
        unpaid = [c for c in pays.charges if c.status in _UNPAID]
        methods = {p.method for p in wait}
        meters = (await self._utilities.for_lease(telegram_uid, lease.id)).meters
        contract = (await self._contracts.state(telegram_uid, lease.id)).contract
        return LifeOut(
            next_charge=min(unpaid, key=lambda c: c.due_date, default=None),
            next_rent_on=next((x.due_date for x in pays.schedule if x.status in _UNPAID), None),
            to_confirm=len(wait),
            to_confirm_amount=sum((p.amount for p in wait), Decimal(0)) if wait else None,
            to_confirm_method=methods.pop() if len(methods) == 1 else None,
            last_payment_at=max((p.created_at for p in every if p.status in _PAID), default=None),
            meters=sum(1 for m in meters if m.is_active),
            meters_due=any(m.due and m.i_submit for m in meters),
            last_reading_on=max((m.last.reading_date for m in meters if m.last), default=None),
            contract_signed_at=contract.signed_at if contract else None,
        )

    async def _lease_now(
        self, telegram_uid: int, lease: LeaseOut, pays: PaymentsOverview | None
    ) -> Now:
        facts = LeaseFacts(
            status=lease.status,
            role=lease.my_role,
            has_responsible=any(m.role == "responsible" for m in lease.members),
            landlord_agreed=lease.agreement.landlord == "agreed",
            tenant_agreed=lease.agreement.tenant == "agreed",
            has_proposal=lease.proposal is not None,
            ends_on=_ends_on(lease),
        )
        if lease.status is LeaseStatus.AWAITING_SIGNATURES and lease.my_role != "co_tenant":
            c = await self._contracts.state(telegram_uid, lease.id)
            facts = replace(
                facts,
                contract_needs_names=c.needs_names,
                contract_can_generate=c.can_generate and (c.contract is None or c.stale),
                contract_can_sign=c.can_sign,
                contract_awaiting_my_confirmation=c.awaiting_my_confirmation,
            )
        if pays is not None:
            nxt = pays.next_charge
            facts = replace(
                facts,
                payments_to_decide=pays.awaiting_my_decision,
                next_charge_due=nxt.due_date if nxt else None,
                next_charge_overdue=bool(nxt and nxt.status is ChargeStatus.OVERDUE),
                next_charge_payable=bool(nxt and nxt.status in _PAYABLE),
            )
        return lease_now(facts)


def _ends_on(lease: LeaseOut) -> date:
    return lease.termination.date if lease.termination else lease.end_date


def _out(now: Now) -> NowOut:
    return NowOut(code=now.code, tone=now.tone, target=now.target, count=now.count, on=now.on)
