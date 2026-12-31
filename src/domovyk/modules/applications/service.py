"""Публічний інтерфейс модуля applications: заявки й огляди (FR-APP-1..7, ADR 0020, 0022).

Орендар відгукується на опубліковане оголошення. До схвалення сторони бачать одна одну
(ім'я, вік, з якого часу на Домовику), але не контакти й не точну адресу (правило 9).
Після схвалення відкриваються телефон, адреса й чат заявки. Власник мовчить 72 год —
заявка закривається (FR-APP-3).

Умови (ADR 0043): сторони погоджують їх у заявці, починаючи з умов квартири. Погодили — власник
переходить до договору, і лише тоді з'являється оренда. До цього домовлятись можна з кількома.

Огляди (M6.5, ADR 0040): власник відкриває години (модуль showings), орендар займає вільну або
пропонує свою. За 2 год — нагадування обом, після огляду — «як пройшло», і за 48 год заявка
отримує підсумок.
"""

from __future__ import annotations

import contextlib
import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import Any

from domovyk.core.clock import Clock
from domovyk.core.errors import Conflict, NotFound, PermissionDenied
from domovyk.core.tx import Tx, TxManager
from domovyk.domain.applications import (
    APPLICATION,
    NEGOTIABLE,
    OPEN,
    REVEALED,
    ApplicationStatus,
    DealTurn,
    DeclineReason,
    clean_application_message,
    deal_turn,
)
from domovyk.domain.leases import (
    default_due_day,
    end_for_term,
    validate_money,
    validate_term,
)
from domovyk.domain.listings import ListingStatus
from domovyk.domain.properties import display_street
from domovyk.domain.showings import ShowingAnswer, SlotStatus, resolve_showing
from domovyk.modules.analytics.service import AnalyticsService, EventName, EventSource
from domovyk.modules.applications.repository import ApplicationRecord, ApplicationsRepository
from domovyk.modules.applications.schemas import (
    ApplicationCard,
    ApplicationIn,
    ApplicationOut,
    BoardSlot,
    BookingOut,
    ContactsOut,
    DealAnswerIn,
    DealOut,
    DealTermsOut,
    DeclineIn,
    ListingBrief,
    ProposalAnswerIn,
    ProposalOut,
    ShowingAnswerIn,
    ShowingCalendar,
    ShowingIn,
    ShowingOut,
    ShowingsBoard,
    SlotChoice,
)
from domovyk.modules.chat.service import ChatService, MessageOut, MessagesPage
from domovyk.modules.leases.service import (
    LeaseDeal,
    LeaseOut,
    LeasesService,
    OfferedDeal,
    ProposalIn,
)
from domovyk.modules.listings.service import ListingOut, ListingsService
from domovyk.modules.notifications.service import NotificationsService, NotificationType
from domovyk.modules.properties.service import PropertiesService, PropertyOut
from domovyk.modules.showings.service import ShowingsService, SlotIn, SlotOut
from domovyk.modules.users.service import UserOut, UsersService

__all__ = [
    "ApplicationCard",
    "ApplicationIn",
    "ApplicationOut",
    "ApplicationsConfig",
    "ApplicationsService",
    "DealAnswerIn",
    "DeclineIn",
    "ProposalAnswerIn",
    "ShowingAnswerIn",
    "ShowingCalendar",
    "ShowingIn",
    "ShowingsBoard",
]

log = logging.getLogger(__name__)

CHAT_NOTIFY_BUCKET_MIN = 10  # як у чаті оренди: не частіше разу на 10 хв
# Доки заявка в цих станах, орендар може пропонувати час (як CHECK у БД). Огляд не прив'язано
# до етапу: домовитись про нього можна аж до підписання договору (ADR 0043).
PROPOSING = NEGOTIABLE | {ApplicationStatus.LEASE_CREATED}


@dataclass(frozen=True)
class ApplicationsConfig:
    expire_hours: int = 72  # FR-APP-3
    max_open_per_tenant: int = 10  # одночасно відкритих заявок (захист від розсилки «всім»)
    reminder_before_minutes: int = 120  # нагадування про огляд (FR-APP-4)
    check_after_minutes: int = 120  # «як пройшов огляд?» після початку (FR-APP-5)
    answer_window_hours: int = 48  # далі підсумок — з тих відповідей, що є
    times_notify_minutes: int = 30  # «власник додав час» — не частіше


@dataclass(frozen=True)
class _Ctx:
    app: ApplicationRecord
    listing: ListingOut
    prop: PropertyOut
    role: str  # "tenant" | "landlord"
    lease: LeaseDeal | None = None  # оренда, що виросла із заявки

    @property
    def signing(self) -> bool:
        """Оренду створено, договір ще не підписано."""
        return self.lease is not None and self.lease.signing

    @property
    def rent_amount(self) -> int | None:
        """Погоджена ціна: з оренди, а доти — з умов заявки. Умов не чіпали — діє оголошення."""
        if self.lease is not None:
            return self.lease.rent_amount
        if self.app.status in NEGOTIABLE and self.app.deal is not None:
            return ProposalIn.model_validate(self.app.deal).rent_amount
        return None


class ApplicationsService:
    def __init__(
        self,
        tx: TxManager,
        repo: Callable[[Tx], ApplicationsRepository],
        users: UsersService,
        properties: PropertiesService,
        listings: ListingsService,
        leases: LeasesService,
        showings: ShowingsService,
        chat: ChatService,
        notifications: NotificationsService,
        analytics: AnalyticsService,
        clock: Clock,
        config: ApplicationsConfig,
    ) -> None:
        self._tx = tx
        self._repo = repo
        self._users = users
        self._properties = properties
        self._listings = listings
        self._leases = leases
        self._showings = showings
        self._chat = chat
        self._notifications = notifications
        self._analytics = analytics
        self._clock = clock
        self._config = config

    # ------------------------------------------------------------- орендар

    async def apply(
        self,
        telegram_uid: int,
        listing_id: uuid.UUID,
        data: ApplicationIn,
        *,
        source: EventSource = EventSource.MINI_APP,
    ) -> ApplicationCard:
        """APP-NEW (FR-APP-1): відгук на опубліковане оголошення."""
        user = await self._users.require_active(telegram_uid)
        message = clean_application_message(data.message)
        found = await self._listings.by_ids([listing_id])
        if not found or found[0].status is not ListingStatus.ACTIVE:
            raise NotFound("Оголошення не знайдено")
        listing = found[0]
        prop = await self._prop(listing.property_id)
        if prop.owner_user_id == user.id:
            raise PermissionDenied("Це твоє оголошення", reason="own_listing")
        now = self._clock.now()
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            if await repo.open_for(listing_id, user.id) is not None:
                raise Conflict("Заявка вже є", reason="already_applied")
            open_now = [a for a in await repo.by_tenant(user.id) if a.status in OPEN]
            if len(open_now) >= self._config.max_open_per_tenant:
                raise Conflict("Забагато відкритих заявок", reason="too_many")
            app_id = await repo.create(
                listing_id,
                user.id,
                message,
                expires_at=now + timedelta(hours=self._config.expire_hours),
                created_at=now,
            )
            await repo.add_history(app_id, None, ApplicationStatus.PENDING, user.id, now)
            await self._analytics.record(
                tx, EventName.APPLICATION_SENT, user_id=user.id, source=source
            )
            await self._notify(
                tx, prop.owner_user_id, "new", app_id, prop, listing, {"name": user.display_name}
            )
        return await self.card(telegram_uid, app_id)

    async def mine(self, telegram_uid: int) -> list[ApplicationOut]:
        """APP-MY: заявки орендаря, новіші спершу."""
        user = await self._users.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            records = await self._repo(tx).by_tenant(user.id)
        return await self._outs(user, records)

    async def withdraw(self, telegram_uid: int, application_id: uuid.UUID) -> ApplicationCard:
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        if ctx.role != "tenant":
            raise PermissionDenied("Відкликати може лише орендар")
        self._require_no_lease(ctx)
        await self._move(ctx, ApplicationStatus.WITHDRAWN, user.id)
        async with self._tx.begin() as tx:
            await self._notify(
                tx,
                ctx.prop.owner_user_id,
                "withdrawn",
                ctx.app.id,
                ctx.prop,
                ctx.listing,
                {"name": user.display_name},
            )
        return await self.card(telegram_uid, application_id)

    # ------------------------------------------------------------- власник

    async def incoming(
        self, telegram_uid: int, property_id: uuid.UUID | None = None
    ) -> list[ApplicationOut]:
        """Заявки на оголошення власника (усі або одного об'єкта): відкриті спершу."""
        user = await self._users.require_active(telegram_uid)
        props = await self._properties.list_mine(telegram_uid)
        if property_id is not None:
            props = [p for p in props if p.id == property_id]
        # Усі оголошення об'єктів (і зняті, і здані) — щоб історія заявок не губилась.
        listing_ids = await self._listings.ids_on_units([u.id for p in props for u in p.units])
        async with self._tx.begin() as tx:
            records = await self._repo(tx).by_listings(listing_ids)
        outs = await self._outs(user, records)
        return sorted(outs, key=lambda a: (a.status not in OPEN, -a.created_at.timestamp()))

    async def approve(self, telegram_uid: int, application_id: uuid.UUID) -> ApplicationCard:
        """FR-APP-2: відкриваються контакти, точна адреса й чат заявки."""
        user = await self._users.require_active(telegram_uid)
        ctx = await self._landlord_ctx(user, application_id)
        now = self._clock.now()
        await self._move(
            ctx, ApplicationStatus.APPROVED, user.id, contacts_revealed_at=now, decided_at=now
        )
        async with self._tx.begin() as tx:
            await self._chat.ensure_for_application(tx, ctx.app.id)
            await self._notify(
                tx,
                ctx.app.tenant_user_id,
                "approved",
                ctx.app.id,
                ctx.prop,
                ctx.listing,
                {"name": user.display_name},
            )
        return await self.card(telegram_uid, application_id)

    async def decline(
        self, telegram_uid: int, application_id: uuid.UUID, data: DeclineIn
    ) -> ApplicationCard:
        """Ввічлива відмова без деталей; причина — для статистики й тексту «вже здано»."""
        user = await self._users.require_active(telegram_uid)
        ctx = await self._landlord_ctx(user, application_id)
        self._require_no_lease(ctx)
        await self._decline(ctx, data.reason or DeclineReason.OTHER, user.id)
        return await self.card(telegram_uid, application_id)

    async def create_lease(self, telegram_uid: int, application_id: uuid.UUID) -> LeaseOut:
        """FR-APP-6: «Сформувати договір» — заявник стає відповідальним орендарем."""
        user = await self._users.require_active(telegram_uid)
        ctx = await self._landlord_ctx(user, application_id)
        APPLICATION.transition(ctx.app.status, ApplicationStatus.LEASE_CREATED)
        if ctx.app.deal is None or ctx.app.deal_proposal or ctx.app.tenant_agreed_at is None:
            raise Conflict("Спершу погодьте умови", reason="terms_not_agreed")
        lease = await self._leases.create_from_application(
            telegram_uid,
            ctx.prop.id,
            ProposalIn.model_validate(ctx.app.deal),
            tenant_user_id=ctx.app.tenant_user_id,
            application_id=ctx.app.id,
        )
        await self._move(ctx, ApplicationStatus.LEASE_CREATED, user.id, lease_id=lease.id)
        return lease

    # ------------------------------------------------------- умови (ADR 0043)

    async def agree_terms(
        self, telegram_uid: int, application_id: uuid.UUID, seen: ProposalIn
    ) -> ApplicationCard:
        """«Погоджуюсь»: орендар погоджує саме ті умови, які бачив на екрані."""
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        if ctx.role != "tenant":
            raise PermissionDenied("Умови власника погоджує орендар")
        offer = await self._leases.offered_deal(ctx.prop.id)
        async with self._tx.begin() as tx:
            app = await self._negotiable(tx, ctx)
            if app.deal_proposal:
                raise Conflict("Власник ще не відповів на зміни", reason="terms_changed")
            now = self._current_deal(app, offer)
            if now is None or now != seen:
                raise Conflict("Умови щойно змінились", reason="terms_changed")
            await self._save_agreement(tx, ctx, now)
        return await self.card(telegram_uid, application_id)

    async def change_terms(
        self, telegram_uid: int, application_id: uuid.UUID, data: ProposalIn
    ) -> ApplicationCard:
        """Власник міняє умови одразу (згода орендаря знімається), орендар — пропонує зміни."""
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        validate_term(data.start_date, end_for_term(data.start_date, data.months))
        validate_money(
            data.rent_amount,
            data.rent_due_day or default_due_day(data.start_date),
            data.deposit_amount,
        )
        offer = await self._leases.offered_deal(ctx.prop.id)
        if offer is None:
            raise Conflict("Спершу задай умови оренди квартири", field="rent_offer")
        body = data.model_dump(mode="json")
        now = self._clock.now()
        async with self._tx.begin() as tx:
            app = await self._negotiable(tx, ctx)
            current = self._current_deal(app, offer)
            same = current == data
            if ctx.role == "tenant" and same and app.deal_proposal:
                # Повернув останню зміну назад: пропозиції більше немає, погоджує — окремою дією.
                await self._repo(tx).update(app.id, deal_proposal=None, deal_proposed_at=None)
                await self._tell_deal(tx, ctx, "terms_withdrawn")
            elif ctx.role == "tenant" and same:
                # Повернувся до чинних умов — отже, погоджується з ними.
                await self._save_agreement(tx, ctx, data)
            elif ctx.role == "tenant":
                await self._repo(tx).update(
                    app.id,
                    deal=app.deal or offer.terms.model_dump(mode="json"),
                    deal_proposal=body,
                    deal_proposed_at=now,
                    deal_before=None,
                    tenant_agreed_at=None,
                )
                await self._tell_deal(tx, ctx, "terms_proposed")
            elif not same or app.deal_proposal:
                # «Було» — умови, які орендар бачив останніми, а не попередня правка власника.
                before = app.deal_before or (current or data).model_dump(mode="json")
                await self._repo(tx).update(
                    app.id,
                    deal=body,
                    deal_before=before if ProposalIn.model_validate(before) != data else None,
                    deal_proposal=None,
                    deal_proposed_at=None,
                    tenant_agreed_at=None,
                )
                await self._tell_deal(tx, ctx, "terms_updated")
        return await self.card(telegram_uid, application_id)

    async def answer_terms(
        self, telegram_uid: int, application_id: uuid.UUID, data: DealAnswerIn
    ) -> ApplicationCard:
        """Власник погоджує зміни орендаря (умови погоджено) або лишає свої."""
        user = await self._users.require_active(telegram_uid)
        ctx = await self._landlord_ctx(user, application_id)
        async with self._tx.begin() as tx:
            app = await self._negotiable(tx, ctx)
            if not app.deal_proposal or app.deal_proposed_at != data.proposed_at:
                raise Conflict("Пропозицію вже змінено", reason="terms_changed")
            values: dict[str, Any] = {"deal_proposal": None, "deal_proposed_at": None}
            if data.accept:
                values.update(deal=app.deal_proposal, tenant_agreed_at=self._clock.now())
            await self._repo(tx).update(app.id, **values)
            await self._tell_deal(tx, ctx, "terms_accepted" if data.accept else "terms_declined")
        return await self.card(telegram_uid, application_id)

    async def _negotiable(self, tx: Tx, ctx: _Ctx) -> ApplicationRecord:
        """Заблокувати заявку й переконатись, що про умови ще домовляються."""
        app = await self._repo(tx).get(ctx.app.id, lock=True)
        if app is None or app.status not in NEGOTIABLE:
            raise Conflict("Умови в цій заявці вже не змінюють", field="status")
        return app

    async def _save_agreement(self, tx: Tx, ctx: _Ctx, deal: ProposalIn) -> None:
        await self._repo(tx).update(
            ctx.app.id,
            deal=deal.model_dump(mode="json"),
            deal_before=None,
            deal_proposal=None,
            deal_proposed_at=None,
            tenant_agreed_at=self._clock.now(),
        )
        await self._tell_deal(tx, ctx, "terms_agreed")

    async def _tell_deal(self, tx: Tx, ctx: _Ctx, event: str) -> None:
        """Сповіщення іншій стороні. У чаті заявки — лише люди (FR-CHT-2)."""
        other = ctx.prop.owner_user_id if ctx.role == "tenant" else ctx.app.tenant_user_id
        await self._notify(
            tx,
            other,
            event,
            ctx.app.id,
            ctx.prop,
            ctx.listing,
            {},
            dedupe=f"application:{ctx.app.id}:{event}:{self._clock.now().timestamp()}",
        )

    @staticmethod
    def _current_deal(app: ApplicationRecord, offer: OfferedDeal | None) -> ProposalIn | None:
        """Чинні умови: доки ніхто їх не чіпав — умови квартири, тож нова ціна видна одразу."""
        if app.deal is not None:
            return ProposalIn.model_validate(app.deal)
        return offer.terms if offer else None

    # ---------------------------------------------------------------- обидві

    async def card(self, telegram_uid: int, application_id: uuid.UUID) -> ApplicationCard:
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        if ctx.role == "landlord" and ctx.app.viewed_at is None:
            now = self._clock.now()
            async with self._tx.begin() as tx:
                await self._repo(tx).update(ctx.app.id, viewed_at=now)
            ctx = replace(ctx, app=replace(ctx.app, viewed_at=now))
        out = await self._out(user, ctx)
        status = ctx.app.status
        revealed = status in REVEALED
        contacts = None
        if revealed:
            other_id = ctx.app.tenant_user_id if ctx.role == "landlord" else ctx.prop.owner_user_id
            contacts = ContactsOut(
                phone=await self._users.contact_phone(other_id),
                house_number=ctx.prop.house_number,
                apartment=ctx.prop.apartment,
                entrance=ctx.prop.entrance,
                floor=ctx.prop.floor,
            )
        landlord = ctx.role == "landlord"
        slot = await self._slot_of(ctx.app)
        before_start = slot is not None and slot.starts_at > self._clock.now()
        booked = status is ApplicationStatus.SHOWING_SCHEDULED or ctx.signing
        return ApplicationCard(
            **out.model_dump(),
            deal=await self._deal(ctx),
            can_view=self._can_view(ctx),
            contacts=contacts,
            can_approve=landlord and status is ApplicationStatus.PENDING,
            can_decline=landlord
            and status in OPEN
            and APPLICATION.can(status, ApplicationStatus.DECLINED),
            # Коли оренду вже створено, відмовляються від неї самої (ADR 0020).
            can_withdraw=not landlord
            and status in OPEN
            and APPLICATION.can(status, ApplicationStatus.WITHDRAWN),
            can_create_lease=landlord and out.deal_turn is DealTurn.AGREED,
            can_chat=revealed,
            can_book=not landlord and self._can_book(ctx, slot),
            can_cancel_showing=booked and before_start,
        )

    async def messages(
        self,
        telegram_uid: int,
        application_id: uuid.UUID,
        *,
        after_id: int = 0,
        before_id: int | None = None,
    ) -> MessagesPage:
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        self._require_chat(ctx)
        async with self._tx.begin() as tx:
            conversation = await self._chat.ensure_for_application(tx, application_id)
            return await self._chat.page(
                tx, conversation, user.id, after_id=after_id, before_id=before_id
            )

    async def post_message(
        self, telegram_uid: int, application_id: uuid.UUID, body: str
    ) -> MessageOut:
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        self._require_chat(ctx)
        if ctx.app.status not in OPEN:
            raise Conflict("Заявку вже закрито", field="status")
        other = ctx.prop.owner_user_id if ctx.role == "tenant" else ctx.app.tenant_user_id
        async with self._tx.begin() as tx:
            conversation = await self._chat.ensure_for_application(tx, application_id)
            message = await self._chat.post(tx, conversation, user.id, body)
            bucket = int(self._clock.now().timestamp() // (CHAT_NOTIFY_BUCKET_MIN * 60))
            await self._notify(
                tx,
                other,
                "message",
                ctx.app.id,
                ctx.prop,
                ctx.listing,
                {
                    "name": user.display_name,
                    "preview": message.body[:120] if message.body else "",
                },
                dedupe=f"application:{ctx.app.id}:message:{other}:{bucket}",
            )
        return message

    async def mark_read(
        self, telegram_uid: int, application_id: uuid.UUID, message_id: int
    ) -> None:
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        self._require_chat(ctx)
        async with self._tx.begin() as tx:
            conversation = await self._chat.ensure_for_application(tx, application_id)
            await self._chat.mark_read(tx, conversation, user.id, message_id)

    async def other_online(self, telegram_uid: int, application_id: uuid.UUID) -> bool:
        """Чи інша сторона зараз у застосунку (ADR 0048)."""
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        if ctx.app.status not in OPEN and not ctx.signing:
            return False  # заявку закрито — більше не наша справа
        return await self._users.online(
            ctx.prop.owner_user_id if ctx.role == "tenant" else ctx.app.tenant_user_id
        )

    # ------------------------------------------------------- огляди (M6.5)

    async def board(self, telegram_uid: int, property_id: uuid.UUID) -> ShowingsBoard:
        """Календар оглядів власника: відкриті години, хто записався й хто пропонує свій час."""
        await self._users.require_active(telegram_uid)
        state = await self._listings.state(telegram_uid, property_id)  # чужий об'єкт — NotFound
        listing = state.listing
        if listing is None or listing.status not in (ListingStatus.ACTIVE, ListingStatus.PAUSED):
            return ShowingsBoard(
                listing_id=None,
                can_add=False,
                group=False,
                slots=[],
                proposals=[],
                **self._showings.hours().model_dump(),
            )
        slots = [
            s for s in await self._showings.upcoming(listing.id) if s.status is SlotStatus.OPEN
        ]
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            booked = await repo.booked_on([s.id for s in slots])
            offers = [
                (a, at)
                for a in await repo.proposing_on(listing.id)
                if (at := self._proposal(a)) is not None
            ]
        names: dict[uuid.UUID, str] = {}
        for app in [*booked, *(a for a, _ in offers)]:
            if app.tenant_user_id not in names:
                profile = await self._users.party_profile(app.tenant_user_id)
                names[app.tenant_user_id] = profile.display_name if profile else "—"
        return ShowingsBoard(
            listing_id=listing.id,
            can_add=True,
            group=await self._showings.group(property_id),
            slots=[
                BoardSlot(
                    id=s.id,
                    starts_at=s.starts_at,
                    booked=[
                        BookingOut(application_id=a.id, display_name=names[a.tenant_user_id])
                        for a in booked
                        if a.slot_id == s.id
                    ],
                )
                for s in slots
            ],
            proposals=[
                ProposalOut(application_id=a.id, display_name=names[a.tenant_user_id], starts_at=at)
                for a, at in sorted(offers, key=lambda x: x[1])
            ],
            **self._showings.hours().model_dump(),
        )

    async def calendar(self, telegram_uid: int, application_id: uuid.UUID) -> ShowingCalendar:
        """Календар орендаря: відкриті години, серед них зайняті й моя."""
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        hours = self._showings.hours().model_dump()
        if ctx.role != "tenant" or not self._can_book(ctx, None):
            return ShowingCalendar(slots=[], **hours)
        slots = [
            s for s in await self._showings.upcoming(ctx.listing.id) if s.status is SlotStatus.OPEN
        ]
        group = await self._showings.group(ctx.prop.id)
        async with self._tx.begin() as tx:
            booked = await self._repo(tx).booked_on([s.id for s in slots])
        taken = {a.slot_id for a in booked if a.id != ctx.app.id}
        mine = {a.slot_id for a in booked if a.id == ctx.app.id}
        return ShowingCalendar(
            slots=[
                SlotChoice(
                    id=s.id,
                    starts_at=s.starts_at,
                    free=group or s.id not in taken,
                    mine=s.id in mine,
                )
                for s in slots
            ],
            **hours,
        )

    async def book(
        self, telegram_uid: int, application_id: uuid.UUID, data: ShowingIn
    ) -> ApplicationCard:
        """FR-APP-4: орендар записується на слот (або змінює час до початку огляду)."""
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        if ctx.role != "tenant":
            raise PermissionDenied("Час огляду обирає орендар")
        current = await self._slot_of(ctx.app)
        if not self._can_book(ctx, current):
            raise Conflict("Записатись на огляд зараз не можна", field="status")
        now = self._clock.now()
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            fresh = await repo.get(ctx.app.id)
            if fresh is None or fresh.status is not ctx.app.status:
                raise Conflict("Заявку щойно змінено", field="status")
            slot = await self._showings.lock(tx, data.slot_id)
            if (
                slot is None
                or slot.listing_id != ctx.app.listing_id
                or slot.status is not SlotStatus.OPEN
            ):
                raise NotFound("Огляд не знайдено")
            if slot.starts_at <= now:
                raise Conflict("Цей огляд уже почався", reason="past")
            if fresh.slot_id == slot.id and fresh.status is not ApplicationStatus.SHOWING_DONE:
                return await self.card(telegram_uid, application_id)
            await self._seat(tx, ctx, slot, user.id)
            await self._notify(
                tx,
                ctx.prop.owner_user_id,
                "showing_booked",
                ctx.app.id,
                ctx.prop,
                ctx.listing,
                {"name": user.display_name, "starts_at": slot.starts_at.isoformat()},
                dedupe=f"application:{ctx.app.id}:showing_booked:{slot.id}",
            )
        return await self.card(telegram_uid, application_id)

    async def propose(
        self, telegram_uid: int, application_id: uuid.UUID, data: SlotIn
    ) -> ApplicationCard:
        """Орендар пропонує свій час. Нова пропозиція замінює стару, чинний запис лишається."""
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        if ctx.role != "tenant":
            raise PermissionDenied("Час огляду пропонує орендар")
        if not self._can_book(ctx, await self._slot_of(ctx.app)):
            raise Conflict("Записатись на огляд зараз не можна", field="status")
        starts = self._showings.moment(data)
        for slot in await self._showings.upcoming(ctx.listing.id):
            if slot.status is SlotStatus.OPEN and slot.starts_at == starts:
                # Власник уже відкрив цю годину: питати нема про що.
                return await self.book(telegram_uid, application_id, ShowingIn(slot_id=slot.id))
        bucket = int(self._clock.now().timestamp() // (CHAT_NOTIFY_BUCKET_MIN * 60))
        async with self._tx.begin() as tx:
            await self._fresh(tx, ctx)
            await self._repo(tx).update(ctx.app.id, proposed_at=starts)
            await self._notify(
                tx,
                ctx.prop.owner_user_id,
                "showing_proposed",
                ctx.app.id,
                ctx.prop,
                ctx.listing,
                {"name": user.display_name, "starts_at": starts.isoformat()},
                dedupe=f"application:{ctx.app.id}:showing_proposed:{starts.isoformat()}:{bucket}",
            )
        return await self.card(telegram_uid, application_id)

    async def withdraw_proposal(
        self, telegram_uid: int, application_id: uuid.UUID
    ) -> ApplicationCard:
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        if ctx.role != "tenant":
            raise PermissionDenied("Прибрати пропозицію може лише орендар")
        async with self._tx.begin() as tx:
            await self._repo(tx).update(ctx.app.id, proposed_at=None)
        return await self.card(telegram_uid, application_id)

    async def accept_proposal(
        self, telegram_uid: int, application_id: uuid.UUID, data: ProposalAnswerIn
    ) -> ApplicationCard:
        """Власник приймає час: година відкривається, орендаря записано."""
        user = await self._users.require_active(telegram_uid)
        ctx = await self._landlord_ctx(user, application_id)
        starts = self._require_proposal(ctx.app, data)
        async with self._tx.begin() as tx:
            await self._fresh(tx, ctx)
            slot = await self._showings.claim(tx, ctx.listing.id, user.id, starts)
            await self._seat(tx, ctx, slot, user.id)
            await self._answer_proposal(tx, ctx, "proposal_accepted", starts)
        return await self.card(telegram_uid, application_id)

    async def decline_proposal(
        self, telegram_uid: int, application_id: uuid.UUID, data: ProposalAnswerIn
    ) -> ApplicationCard:
        user = await self._users.require_active(telegram_uid)
        ctx = await self._landlord_ctx(user, application_id)
        starts = self._require_proposal(ctx.app, data)
        async with self._tx.begin() as tx:
            await self._fresh(tx, ctx)
            await self._repo(tx).update(ctx.app.id, proposed_at=None)
            await self._answer_proposal(tx, ctx, "proposal_declined", starts)
        return await self.card(telegram_uid, application_id)

    async def _answer_proposal(self, tx: Tx, ctx: _Ctx, event: str, starts: datetime) -> None:
        bucket = int(self._clock.now().timestamp() // (CHAT_NOTIFY_BUCKET_MIN * 60))
        await self._notify(
            tx,
            ctx.app.tenant_user_id,
            event,
            ctx.app.id,
            ctx.prop,
            ctx.listing,
            {"starts_at": starts.isoformat()},
            dedupe=f"application:{ctx.app.id}:{event}:{starts.isoformat()}:{bucket}",
        )

    def _proposal(self, app: ApplicationRecord) -> datetime | None:
        """Жива пропозиція: час ще попереду. Минулу ніхто не прибирає — її просто не видно."""
        if app.proposed_at is None or app.status not in PROPOSING:
            return None
        return app.proposed_at if app.proposed_at > self._clock.now() else None

    def _require_proposal(self, app: ApplicationRecord, data: ProposalAnswerIn) -> datetime:
        starts = self._proposal(app)
        if starts is None or starts != data.starts_at:
            raise Conflict("Пропозицію вже змінено", reason="proposal_changed")
        return starts

    async def _fresh(self, tx: Tx, ctx: _Ctx) -> None:
        """Заявка й пропозиція ті самі, що їх бачила людина."""
        fresh = await self._repo(tx).get(ctx.app.id)
        if (
            fresh is None
            or fresh.status is not ctx.app.status
            or fresh.proposed_at != ctx.app.proposed_at
        ):
            raise Conflict("Заявку щойно змінено", field="status")

    async def _seat(self, tx: Tx, ctx: _Ctx, slot: SlotOut, actor: uuid.UUID) -> None:
        """Записати заявку на заблокований слот. Година зайнята й огляд не груповий — Conflict."""
        repo = self._repo(tx)
        others = [a for a in await repo.booked_on([slot.id]) if a.id != ctx.app.id]
        if others and not await self._showings.group(ctx.prop.id, tx):
            raise Conflict("Цей час уже зайнято", reason="full")
        # Оренду вже оформлюють — заявка лишається «lease_created», огляд — лише запис.
        target = ctx.app.status if ctx.signing else ApplicationStatus.SHOWING_SCHEDULED
        if ctx.app.status is not target:
            APPLICATION.transition(ctx.app.status, target)
            now = self._clock.now()
            await repo.add_history(ctx.app.id, ctx.app.status, target, actor, now)
        await repo.update(
            ctx.app.id,
            status=target,
            slot_id=slot.id,
            proposed_at=None,
            showing_tenant_answer=None,
            showing_landlord_answer=None,
        )

    async def cancel_showing(self, telegram_uid: int, application_id: uuid.UUID) -> ApplicationCard:
        """«Не зможу прийти»: будь-яка сторона до початку огляду; заявка знову обирає час."""
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        slot = await self._slot_of(ctx.app)
        booked = ctx.app.status is ApplicationStatus.SHOWING_SCHEDULED or ctx.signing
        if not booked or slot is None:
            raise Conflict("Запису на огляд немає", field="status")
        if slot.starts_at <= self._clock.now():
            raise Conflict("Огляд уже почався — скажи, як він пройшов", reason="started")
        await self._unseat(ctx, user.id)
        other = ctx.prop.owner_user_id if ctx.role == "tenant" else ctx.app.tenant_user_id
        async with self._tx.begin() as tx:
            await self._notify(
                tx,
                other,
                "showing_cancelled",
                ctx.app.id,
                ctx.prop,
                ctx.listing,
                {"name": user.display_name, "starts_at": slot.starts_at.isoformat()},
                dedupe=f"application:{ctx.app.id}:showing_cancelled:{slot.id}:{other}",
            )
        return await self.card(telegram_uid, application_id)

    async def _unseat(self, ctx: _Ctx, actor: uuid.UUID) -> None:
        """Зняти запис: заявка знову обирає час, а коли оформлюють оренду, стан той самий."""
        empty: dict[str, Any] = {
            "slot_id": None,
            "showing_tenant_answer": None,
            "showing_landlord_answer": None,
        }
        if ctx.app.status is ApplicationStatus.LEASE_CREATED:
            async with self._tx.begin() as tx:
                await self._repo(tx).update(ctx.app.id, **empty)
            return
        await self._move(ctx, ApplicationStatus.APPROVED, actor, **empty)

    async def answer_showing(
        self, telegram_uid: int, application_id: uuid.UUID, data: ShowingAnswerIn
    ) -> ApplicationCard:
        """FR-APP-5: «відбувся» / «інша сторона не прийшла» / «перенесли»."""
        user = await self._users.require_active(telegram_uid)
        ctx = await self._ctx(user, application_id)
        slot = await self._slot_of(ctx.app)
        if ctx.app.status is not ApplicationStatus.SHOWING_SCHEDULED or slot is None:
            raise Conflict("Запису на огляд немає", field="status")
        if slot.starts_at > self._clock.now():
            raise Conflict("Огляд ще не почався", reason="not_started")
        column = "showing_tenant_answer" if ctx.role == "tenant" else "showing_landlord_answer"
        async with self._tx.begin() as tx:
            await self._repo(tx).update(ctx.app.id, **{column: data.answer.value})
        await self._settle(ctx.app.id, deadline_passed=False, actor=user.id)
        return await self.card(telegram_uid, application_id)

    async def showings_tick(self) -> dict[str, int]:
        """Воркер: нагадування за 2 год, опитування через 2 год після початку, підсумок за 48 год.

        Дублі відсікає dedupe_key, тож запускати можна як завгодно часто.
        """
        now = self._clock.now()
        cfg = self._config
        async with self._tx.begin() as tx:
            apps = await self._repo(tx).scheduled()
        slots = await self._showings.by_ids([a.slot_id for a in apps if a.slot_id])
        stats = {"reminders": 0, "checks": 0, "settled": 0}
        for app in apps:
            slot = slots.get(app.slot_id) if app.slot_id else None
            if slot is None:
                continue
            signing = app.status is ApplicationStatus.LEASE_CREATED
            if signing and slot.starts_at <= now:
                # Договір уже оформлюють: «як пройшло» не питаємо, запис більше не потрібен.
                async with self._tx.begin() as tx:
                    await self._repo(tx).update(app.id, slot_id=None)
                continue
            check_at = slot.starts_at + timedelta(minutes=cfg.check_after_minutes)
            if check_at + timedelta(hours=cfg.answer_window_hours) <= now:
                if await self._settle(app.id, deadline_passed=True, actor=None):
                    stats["settled"] += 1
                continue
            try:
                listing = (await self._listings.by_ids([app.listing_id]))[0]
                prop = await self._prop(listing.property_id)
            except (IndexError, NotFound):
                continue
            remind_from = slot.starts_at - timedelta(minutes=cfg.reminder_before_minutes)
            if remind_from <= now < slot.starts_at:
                stats["reminders"] += await self._to_both(
                    app, prop, listing, "showing_reminder", slot.starts_at, send_after=None
                )
            elif now >= check_at:
                stats["checks"] += await self._to_both(
                    app,
                    prop,
                    listing,
                    "showing_check",
                    slot.starts_at,
                    send_after=self._notifications.after_quiet_hours(now),
                )
        return stats

    async def on_slot_cancelled(self, slot_id: uuid.UUID) -> None:
        """Власник скасував слот: записані повертаються до вибору часу й дізнаються про це."""
        async with self._tx.begin() as tx:
            booked = await self._repo(tx).booked_on([slot_id])
        slot = (await self._showings.by_ids([slot_id])).get(slot_id)
        for app in booked:
            try:
                listing = (await self._listings.by_ids([app.listing_id]))[0]
                prop = await self._prop(listing.property_id)
            except (IndexError, NotFound):
                continue
            ctx = _Ctx(app, listing, prop, "landlord")
            try:
                await self._unseat(ctx, prop.owner_user_id)
            except Conflict:
                continue
            async with self._tx.begin() as tx:
                await self._notify(
                    tx,
                    app.tenant_user_id,
                    "slot_cancelled",
                    app.id,
                    prop,
                    listing,
                    {"starts_at": slot.starts_at.isoformat() if slot else ""},
                    dedupe=f"application:{app.id}:slot_cancelled:{slot_id}",
                )

    async def on_times_opened(self, listing_id: uuid.UUID, *, shared: bool) -> None:
        """Власник відкрив нові години: погоджені без запису дізнаються (FR-APP-4).

        shared — нових годин немає, але зайняті тепер приймають ще когось. Календар правлять
        день за днем, тож кілька правок поспіль — одне сповіщення, а вночі воно чекає ранку.
        """
        listing = next(iter(await self._listings.by_ids([listing_id])), None)
        if listing is None:
            return
        prop = await self._prop(listing.property_id)
        now = self._clock.now()
        since = now - timedelta(minutes=self._config.times_notify_minutes)
        slots = await self._showings.upcoming(listing_id) if shared else []
        open_ids = [s.id for s in slots if s.status is SlotStatus.OPEN]
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            if shared and not await repo.booked_on(open_ids):
                return
            for app in await repo.by_listings([listing_id]):
                if app.status is not ApplicationStatus.APPROVED:
                    continue
                prefix = f"application:{app.id}:times_opened:"
                if await self._notifications.count_recent(tx, app.tenant_user_id, prefix, since):
                    continue
                await self._notify(
                    tx,
                    app.tenant_user_id,
                    "times_opened",
                    app.id,
                    prop,
                    listing,
                    {},
                    dedupe=f"{prefix}{int(now.timestamp() // 60)}",
                    send_after=self._notifications.after_quiet_hours(now),
                )

    @staticmethod
    def _can_view(ctx: _Ctx) -> bool:
        return ctx.app.status in NEGOTIABLE or ctx.signing

    def _can_book(self, ctx: _Ctx, slot: SlotOut | None) -> bool:
        """Обрати час: від погодження до підписання; змінити — до початку записаного."""
        if ctx.app.status is ApplicationStatus.SHOWING_SCHEDULED:
            return slot is None or slot.starts_at > self._clock.now()
        return self._can_view(ctx)

    async def _slot_of(self, app: ApplicationRecord) -> SlotOut | None:
        if app.slot_id is None:
            return None
        return (await self._showings.by_ids([app.slot_id])).get(app.slot_id)

    async def _settle(
        self, application_id: uuid.UUID, *, deadline_passed: bool, actor: uuid.UUID | None
    ) -> bool:
        """Підсумок огляду з відповідей сторін (domain.showings.resolve_showing)."""
        async with self._tx.begin() as tx:
            app = await self._repo(tx).get(application_id)
        if app is None or app.status is not ApplicationStatus.SHOWING_SCHEDULED:
            return False
        target = resolve_showing(
            ShowingAnswer(app.showing_tenant_answer) if app.showing_tenant_answer else None,
            ShowingAnswer(app.showing_landlord_answer) if app.showing_landlord_answer else None,
            deadline_passed=deadline_passed,
        )
        if target is None:
            return False
        listing = (await self._listings.by_ids([app.listing_id]))[0]
        prop = await self._prop(listing.property_id)
        values: dict[str, Any] = {}
        if target is ApplicationStatus.APPROVED:  # перенесли або ніхто не відповів
            values = {
                "slot_id": None,
                "showing_tenant_answer": None,
                "showing_landlord_answer": None,
            }
        await self._move(_Ctx(app, listing, prop, "landlord"), target, actor, **values)
        return True

    async def _to_both(
        self,
        app: ApplicationRecord,
        prop: PropertyOut,
        listing: ListingOut,
        event: str,
        starts_at: datetime,
        *,
        send_after: datetime | None,
    ) -> int:
        sent = 0
        async with self._tx.begin() as tx:
            for user_id in (app.tenant_user_id, prop.owner_user_id):
                if await self._notify(
                    tx,
                    user_id,
                    event,
                    app.id,
                    prop,
                    listing,
                    {
                        "starts_at": starts_at.isoformat(),
                        "address": f"{display_street(prop.street)}, {prop.house_number}",
                        "city": prop.city,
                    },
                    dedupe=f"application:{app.id}:{event}:{app.slot_id}:{user_id}",
                    send_after=send_after,
                ):
                    sent += 1
        return sent

    # ---------------------------------------------------- воркер і хуки

    async def expire_due(self) -> int:
        """FR-APP-3: власник мовчить 72 год — заявка закривається, орендар дізнається."""
        now = self._clock.now()
        async with self._tx.begin() as tx:
            due = await self._repo(tx).expired_pending(now)
        done = 0
        for app in due:
            try:
                listing = (await self._listings.by_ids([app.listing_id]))[0]
                prop = await self._prop(listing.property_id)
            except (IndexError, NotFound):
                continue
            ctx = _Ctx(app, listing, prop, "landlord")
            await self._move(ctx, ApplicationStatus.EXPIRED, None)
            async with self._tx.begin() as tx:
                await self._notify(tx, app.tenant_user_id, "expired", app.id, prop, listing, {})
            done += 1
        return done

    async def on_listings_rented(self, listing_ids: list[uuid.UUID]) -> None:
        """Оголошення здано: інші відкриті заявки закриваються «вже здано»."""
        await self._close_open(listing_ids, DeclineReason.RENTED)
        # Договір підписано — огляд обраному орендарю вже не потрібен.
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            for app in await repo.by_listings(listing_ids):
                if app.status is ApplicationStatus.LEASE_CREATED and (
                    app.slot_id or app.proposed_at
                ):
                    await repo.update(app.id, slot_id=None, proposed_at=None)

    async def on_listings_blocked(self, listing_ids: list[uuid.UUID]) -> None:
        """Оголошення заблоковано: заявники дізнаються, що воно більше не дійсне."""
        await self._close_open(listing_ids, DeclineReason.REMOVED)

    async def on_listings_closed(self, listing_ids: list[uuid.UUID]) -> None:
        """Власник зняв оголошення: заявники дізнаються, записані огляди скасовано.

        Заявку, з якої вже оформлюють договір, не чіпаємо: з нею живе оренда.
        """
        await self._close_open(listing_ids, DeclineReason.CLOSED)

    async def on_lease_cancelled(self, lease_id: uuid.UUID, actor: uuid.UUID) -> None:
        """Оренду скасовано до активації: заявка закривається разом з нею.

        Сповіщення вже надіслав модуль оренд, тут лише стан. Відмовився орендар — «відкликано»,
        скасував власник — «відмова». Подати заявку знову можна.
        """
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            app = await repo.by_lease(lease_id)
            if app is None or app.status is not ApplicationStatus.LEASE_CREATED:
                return
            now = self._clock.now()
            values: dict[str, Any] = {
                "lease_id": None,
                "decided_at": now,
                "slot_id": None,
                "proposed_at": None,
            }
            target = ApplicationStatus.WITHDRAWN
            if actor != app.tenant_user_id:
                target = ApplicationStatus.DECLINED
                values["decline_reason"] = DeclineReason.OTHER.value
            APPLICATION.transition(app.status, target)
            await repo.update(app.id, status=target, **values)
            await repo.add_history(app.id, app.status, target, actor, now)

    async def _close_open(self, listing_ids: list[uuid.UUID], reason: DeclineReason) -> None:
        listings = {x.id: x for x in await self._listings.by_ids(listing_ids)}
        # Друге коло — для заявок, які саме в цю мить змінила людина: їх перечитуємо.
        for _ in range(2):
            async with self._tx.begin() as tx:
                open_apps = await self._repo(tx).open_on_listings(listing_ids)
            for app in open_apps:
                listing = listings.get(app.listing_id)
                if listing is None:
                    continue
                prop = await self._prop(listing.property_id)
                with contextlib.suppress(Conflict):
                    await self._decline(_Ctx(app, listing, prop, "landlord"), reason, None)

    # --------------------------------------------------------------- службове

    async def _decline(self, ctx: _Ctx, reason: DeclineReason, actor: uuid.UUID | None) -> None:
        params: dict[str, object] = {"reason": reason.value}
        slot = await self._slot_of(ctx.app)
        if (
            slot is not None
            and ctx.app.status is ApplicationStatus.SHOWING_SCHEDULED
            and slot.starts_at > self._clock.now()
        ):
            params["starts_at"] = slot.starts_at.isoformat()  # разом із заявкою скасовано огляд
        await self._move(
            ctx,
            ApplicationStatus.DECLINED,
            actor,
            decline_reason=reason.value,
            decided_at=self._clock.now(),
        )
        async with self._tx.begin() as tx:
            await self._notify(
                tx,
                ctx.app.tenant_user_id,
                "declined",
                ctx.app.id,
                ctx.prop,
                ctx.listing,
                params,
            )

    async def _move(
        self,
        ctx: _Ctx,
        target: ApplicationStatus,
        actor: uuid.UUID | None,
        **values: Any,
    ) -> None:
        APPLICATION.transition(ctx.app.status, target)
        now = self._clock.now()
        if target not in PROPOSING:
            values["proposed_at"] = None
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            fresh = await repo.get(ctx.app.id)
            if fresh is None or fresh.status is not ctx.app.status:
                raise Conflict("Заявку щойно змінено", field="status")
            await repo.update(ctx.app.id, status=target, **values)
            await repo.add_history(ctx.app.id, ctx.app.status, target, actor, now)

    async def _ctx(self, user: UserOut, application_id: uuid.UUID) -> _Ctx:
        """Чужа заявка виглядає як неіснуюча."""
        async with self._tx.begin() as tx:
            app = await self._repo(tx).get(application_id)
        if app is None:
            raise NotFound("Заявку не знайдено")
        found = await self._listings.by_ids([app.listing_id])
        if not found:
            raise NotFound("Заявку не знайдено")
        listing = found[0]
        prop = await self._prop(listing.property_id)
        if app.tenant_user_id == user.id:
            role = "tenant"
        elif prop.owner_user_id == user.id:
            role = "landlord"
        else:
            raise NotFound("Заявку не знайдено")
        return _Ctx(app, listing, prop, role, await self._lease_deal(app))

    async def _lease_deal(self, app: ApplicationRecord) -> LeaseDeal | None:
        if app.status is not ApplicationStatus.LEASE_CREATED or app.lease_id is None:
            return None
        return await self._leases.lease_deal(app.lease_id)

    async def _landlord_ctx(self, user: UserOut, application_id: uuid.UUID) -> _Ctx:
        ctx = await self._ctx(user, application_id)
        if ctx.role != "landlord":
            raise PermissionDenied("Рішення ухвалює власник")
        return ctx

    @staticmethod
    def _require_no_lease(ctx: _Ctx) -> None:
        if ctx.app.status is ApplicationStatus.LEASE_CREATED:
            raise Conflict("Оренду вже створено — скасовують її", field="status")

    @staticmethod
    def _require_chat(ctx: _Ctx) -> None:
        if ctx.app.status not in REVEALED:
            raise PermissionDenied("Чат з'явиться після схвалення заявки", reason="not_approved")

    async def _prop(self, property_id: uuid.UUID) -> PropertyOut:
        prop = await self._properties.property_by_id(property_id)
        if prop is None:
            raise NotFound("Оголошення не знайдено")
        return prop

    async def _outs(self, user: UserOut, records: list[ApplicationRecord]) -> list[ApplicationOut]:
        if not records:
            return []
        listings = {x.id: x for x in await self._listings.by_ids([r.listing_id for r in records])}
        out: list[ApplicationOut] = []
        for app in records:
            listing = listings.get(app.listing_id)
            if listing is None:
                continue
            prop = await self._properties.property_by_id(listing.property_id)
            if prop is None:
                continue
            role = "tenant" if app.tenant_user_id == user.id else "landlord"
            lease = await self._lease_deal(app)
            out.append(await self._out(user, _Ctx(app, listing, prop, role, lease)))
        return out

    async def _deal(self, ctx: _Ctx) -> DealOut | None:
        if ctx.app.status not in NEGOTIABLE:
            return None
        offer = await self._leases.offered_deal(ctx.prop.id)
        now = self._current_deal(ctx.app, offer)
        if now is None:
            return None
        proposal, before = ctx.app.deal_proposal, ctx.app.deal_before
        return DealOut(
            now=_deal_terms(now),
            before=_deal_terms(ProposalIn.model_validate(before)) if before else None,
            proposal=_deal_terms(ProposalIn.model_validate(proposal)) if proposal else None,
            proposed_at=ctx.app.deal_proposed_at,
            pay=offer.pay if offer else None,
        )

    async def _turn(self, ctx: _Ctx) -> DealTurn | None:
        app = ctx.app
        if app.status not in NEGOTIABLE:
            return None
        has_terms = app.deal is not None or (
            await self._leases.offered_deal(ctx.prop.id) is not None
        )
        return deal_turn(
            has_terms=has_terms,
            has_proposal=app.deal_proposal is not None,
            tenant_agreed=app.tenant_agreed_at is not None,
        )

    async def _out(self, user: UserOut, ctx: _Ctx) -> ApplicationOut:
        other_id = ctx.prop.owner_user_id if ctx.role == "tenant" else ctx.app.tenant_user_id
        other = await self._users.party_profile(other_id)
        if other is None:
            raise NotFound("Заявку не знайдено")
        photos = await self._properties.photos_of(ctx.prop.id)
        unread = 0
        if ctx.app.status in REVEALED:
            async with self._tx.begin() as tx:
                conversation = await self._chat.conversation_for_application(tx, ctx.app.id)
                if conversation is not None:
                    unread = await self._chat.unread(tx, conversation, user.id)
        showing = None
        slot = await self._slot_of(ctx.app)
        signing = ctx.app.status is ApplicationStatus.LEASE_CREATED
        if slot is not None and (
            slot.starts_at > self._clock.now()
            if signing
            else ctx.app.status
            in (ApplicationStatus.SHOWING_SCHEDULED, ApplicationStatus.SHOWING_DONE)
        ):
            mine = (
                ctx.app.showing_tenant_answer
                if ctx.role == "tenant"
                else ctx.app.showing_landlord_answer
            )
            showing = ShowingOut(
                slot_id=slot.id,
                starts_at=slot.starts_at,
                my_answer=ShowingAnswer(mine) if mine else None,
                can_answer=ctx.app.status is ApplicationStatus.SHOWING_SCHEDULED
                and mine is None
                and slot.starts_at <= self._clock.now(),
            )
        return ApplicationOut(
            id=ctx.app.id,
            status=ctx.app.status,
            my_role="tenant" if ctx.role == "tenant" else "landlord",
            viewed=ctx.app.viewed_at is not None,
            message=ctx.app.message,
            decline_reason=DeclineReason(ctx.app.decline_reason)
            if ctx.app.decline_reason
            else None,
            created_at=ctx.app.created_at,
            decided_at=ctx.app.decided_at,
            expires_at=ctx.app.expires_at,
            listing=ListingBrief(
                listing_id=ctx.listing.id,
                property_id=ctx.prop.id,
                status=ctx.listing.status,
                price_amount=ctx.listing.price_amount,
                utilities_included=ctx.listing.utilities_included,
                rooms=ctx.prop.rooms,
                area=ctx.prop.area,
                district=ctx.prop.district,
                street=ctx.prop.street,
                house_number=ctx.prop.house_number,
                cover_photo_id=photos[0].id if photos else None,
            ),
            other=other,
            unread=unread,
            lease_id=ctx.app.lease_id,
            showing=showing,
            proposed_at=self._proposal(ctx.app),
            deal_turn=await self._turn(ctx),
            signing=ctx.signing,
            rent_amount=ctx.rent_amount,
        )

    async def _notify(
        self,
        tx: Tx,
        user_id: uuid.UUID,
        event: str,
        application_id: uuid.UUID,
        prop: PropertyOut,
        listing: ListingOut,
        params: dict[str, object],
        *,
        dedupe: str | None = None,
        send_after: datetime | None = None,
    ) -> bool:
        """Коротко: вулиця. Повну адресу (з будинком) додають лише події огляду."""
        return await self._notifications.enqueue(
            tx,
            user_id,
            NotificationType.APPLICATION,
            {
                "application_id": str(application_id),
                "event": event,
                "street": prop.street,
                "rooms": prop.rooms,
                "price": listing.price_amount,
                **params,
            },
            dedupe_key=dedupe or f"application:{application_id}:{event}:{user_id}",
            send_after=send_after,
        )


def _deal_terms(d: ProposalIn) -> DealTermsOut:
    return DealTermsOut(
        start_date=d.start_date,
        end_date=end_for_term(d.start_date, d.months),
        months=d.months,
        rent_amount=d.rent_amount,
        rent_due_day=d.rent_due_day or default_due_day(d.start_date),
        deposit_amount=d.deposit_amount,
        terms=d.terms,
    )
