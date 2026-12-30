"""Публічний інтерфейс модуля listings: оголошення власника (FR-LST-1..5, ADR 0018, 0039).

Оголошення — умови угоди поверх анкети об'єкта. Публікація — лише з підтвердженою
власністю й анкетою від мінімуму (правило 5, FR-PRP-8, FR-LST-2) і коли на об'єкті
немає оренди. Підозріле (FR-LST-5) не блокує, але не
накопичується тихо: risk_signal як доказ і одразу сповіщення модераторам.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

from domovyk.core.clock import Clock, to_kyiv
from domovyk.core.errors import (
    Conflict,
    HasLiveListing,
    NotFound,
    PermissionDenied,
    UnitBusy,
)
from domovyk.core.tx import Tx, TxManager
from domovyk.domain.listings import (
    LISTING,
    PUBLISHED,
    ListingStatus,
    clean_available_from,
    clean_block_reason,
    clean_deposit,
    clean_min_term,
    clean_price,
    find_risk_words,
)
from domovyk.domain.properties import OwnershipStatus, UnitKind, display_street
from domovyk.modules.analytics.service import AnalyticsService, EventName, EventSource
from domovyk.modules.leases.service import LeasesService, RentOfferOut
from domovyk.modules.listings.repository import ListingRecord, ListingsRepository, ListingTerms
from domovyk.modules.listings.schemas import (
    BlockedListing,
    BlockIn,
    ListingIn,
    ListingOut,
    ListingReadiness,
    ListingState,
)
from domovyk.modules.moderation.service import AuditAction, ModerationService, RiskSignal
from domovyk.modules.notifications.service import NotificationsService, NotificationType
from domovyk.modules.properties.service import PropertiesService, PropertyOut
from domovyk.modules.users.service import UserOut, UsersService

__all__ = [
    "BlockIn",
    "BlockedListing",
    "ListingIn",
    "ListingOut",
    "ListingReadiness",
    "ListingState",
    "ListingsConfig",
    "ListingsService",
]

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class ListingsConfig:
    # FR-LST-5, «багато об'єктів на різних адресах за короткий час»: N адрес за D днів.
    many_addresses_count: int = 3
    many_addresses_days: int = 30


class ListingsService:
    def __init__(
        self,
        tx: TxManager,
        repo: Callable[[Tx], ListingsRepository],
        users: UsersService,
        properties: PropertiesService,
        leases: LeasesService,
        moderation: ModerationService,
        notifications: NotificationsService,
        analytics: AnalyticsService,
        clock: Clock,
        config: ListingsConfig,
    ) -> None:
        self._tx = tx
        self._repo = repo
        self._users = users
        self._properties = properties
        self._leases = leases
        self._moderation = moderation
        self._notifications = notifications
        self._analytics = analytics
        self._clock = clock
        self._config = config
        self._published_hook: Callable[[uuid.UUID], Awaitable[int]] | None = None
        self._rented_hook: Callable[[list[uuid.UUID]], Awaitable[None]] | None = None
        self._blocked_hook: Callable[[list[uuid.UUID]], Awaitable[None]] | None = None
        self._closed_hook: Callable[[list[uuid.UUID]], Awaitable[None]] | None = None

    # ----------------------------------------------------------------- власник

    async def state(self, telegram_uid: int, property_id: uuid.UUID) -> ListingState:
        """LST-EDIT: живе оголошення об'єкта (або останнє з історії) і що бракує."""
        prop = await self._properties.get_mine(telegram_uid, property_id)
        async with self._tx.begin() as tx:
            listing = await self._repo(tx).latest_on_units(_unit_ids(prop))
        return await self._state(prop, listing)

    async def mine(self, telegram_uid: int) -> list[ListingOut]:
        """Оголошення власника — для позначок у списку об'єктів."""
        user = await self._users.require_active(telegram_uid)
        props = {
            u.id: p.id for p in await self._properties.list_mine(telegram_uid) for u in p.units
        }
        async with self._tx.begin() as tx:
            records = await self._repo(tx).by_author(user.id)
        return [_out(r, props[r.unit_id]) for r in records if r.unit_id in props]

    async def save(
        self, telegram_uid: int, property_id: uuid.UUID, data: ListingIn | None = None
    ) -> ListingState:
        """Чернетка оголошення. Ціна й умови — з умов оренди квартири (ADR 0027).

        data — старий шлях (умови прямо в оголошенні); Mini App його більше не шле.
        """
        user = await self._users.require_active(telegram_uid)
        prop = await self._properties.get_mine(telegram_uid, property_id)
        if data is None:
            offer = await self._leases.offer_for_listing(prop.id)
            if offer is None:
                raise Conflict("Спершу задай умови оренди", field="rent_offer")
            terms = self._terms_of(offer)
        else:
            terms = ListingTerms(
                price_amount=clean_price(data.price_amount),
                utilities_included=data.utilities_included,
                deposit_amount=clean_deposit(data.deposit_amount),
                min_term_months=clean_min_term(data.min_term_months),
                available_from=clean_available_from(
                    data.available_from, to_kyiv(self._clock.now()).date()
                ),
            )
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            live = await repo.live_on_units(_unit_ids(prop))
            latest = await repo.latest_on_units(_unit_ids(prop))
            if latest is not None and latest.status is ListingStatus.BLOCKED:
                # Інакше блокування обходиться новим оголошенням на ту саму квартиру.
                raise Conflict("Оголошення заблоковано", field="listing", reason="blocked")
            if live:
                await repo.set_terms(live[0].id, terms)
                listing_id = live[0].id
            else:
                listing_id = await repo.create(_entire(prop), user.id, terms)
            listing = await repo.get(listing_id)
        return await self._state(prop, listing)

    async def publish(
        self,
        telegram_uid: int,
        property_id: uuid.UUID,
        *,
        source: EventSource = EventSource.MINI_APP,
    ) -> ListingState:
        """Опублікувати чернетку або повернути з паузи (FR-LST-2..5)."""
        user = await self._users.require_active(telegram_uid)
        prop = await self._properties.get_mine(telegram_uid, property_id)
        listing = await self._live(prop)
        if listing.status is ListingStatus.ACTIVE:
            return await self._state(prop, listing)
        LISTING.transition(listing.status, ListingStatus.ACTIVE)
        # Правило 5 і FR-PRP-8: власність підтверджена, анкета не порожня.
        prop = await self._properties.require_listable(user.id, property_id)
        if await self._leases.busy_unit_ids(_unit_ids(prop)):
            raise UnitBusy("На об'єкті вже є оренда", field="unit_id")
        now = self._clock.now()
        first = listing.published_at is None
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await repo.update(
                listing.id,
                status=ListingStatus.ACTIVE,
                published_at=listing.published_at or now,
                held_at=None,
            )
            if first:
                await self._analytics.record(
                    tx, EventName.LISTING_PUBLISHED, user_id=user.id, source=source
                )
            fresh = await repo.get(listing.id)
        await self._check_risks(user, prop, listing.id)
        if self._published_hook is not None:
            await self._published_hook(listing.id)  # збережені пошуки (FR-SRC-3)
        return await self._state(prop, fresh)

    async def pause(self, telegram_uid: int, property_id: uuid.UUID) -> ListingState:
        """FR-LST-3: тимчасово сховати з пошуку."""
        return await self._move(telegram_uid, property_id, ListingStatus.PAUSED)

    async def close(self, telegram_uid: int, property_id: uuid.UUID) -> ListingState:
        """Зняти оголошення: відкриті заявки закриваються (FR-LST-3).

        Чернетка просто видаляється — історії в неї немає.
        """
        prop = await self._properties.get_mine(telegram_uid, property_id)
        listing = await self._live(prop)
        if listing.status is ListingStatus.DRAFT:
            async with self._tx.begin() as tx:
                repo = self._repo(tx)
                await repo.delete(listing.id)
                latest = await repo.latest_on_units(_unit_ids(prop))
            return await self._state(prop, latest)
        state = await self._move(telegram_uid, property_id, ListingStatus.ARCHIVED)
        if self._closed_hook is not None:
            await self._closed_hook([listing.id])
        return state

    # ------------------------------------------------------- для інших модулів

    async def active(self) -> list[ListingOut]:
        """Опубліковані оголошення, новіші спершу — для пошуку (FR-SRC-5)."""
        async with self._tx.begin() as tx:
            records = await self._repo(tx).with_status([ListingStatus.ACTIVE])
        return await self._with_properties(records)

    async def by_ids(self, listing_ids: list[uuid.UUID]) -> list[ListingOut]:
        """Будь-які стани (обране показує «вже неактуальне»). Права — на модулі, що кличе."""
        async with self._tx.begin() as tx:
            records = await self._repo(tx).many(listing_ids)
        return await self._with_properties(records)

    async def ids_on_units(self, unit_ids: list[uuid.UUID]) -> list[uuid.UUID]:
        """Усі оголошення юнітів, у будь-якому стані — для історії заявок."""
        async with self._tx.begin() as tx:
            return await self._repo(tx).ids_on_units(unit_ids)

    async def author_of(self, listing_id: uuid.UUID) -> uuid.UUID | None:
        async with self._tx.begin() as tx:
            record = await self._repo(tx).get(listing_id)
        return record.created_by if record else None

    async def _with_properties(self, records: list[ListingRecord]) -> list[ListingOut]:
        props = await self._properties.property_ids_of_units([r.unit_id for r in records])
        return [_out(r, props[r.unit_id]) for r in records if r.unit_id in props]

    def set_rented_hook(self, hook: Callable[[list[uuid.UUID]], Awaitable[None]]) -> None:
        """Заявки на здане оголошення закриваються (FR-APP, «вже здано»)."""
        self._rented_hook = hook

    def set_published_hook(self, hook: Callable[[uuid.UUID], Awaitable[int]]) -> None:
        """Пошук розсилає new_match тим, чий збережений фільтр підходить (FR-SRC-3)."""
        self._published_hook = hook

    def set_blocked_hook(self, hook: Callable[[list[uuid.UUID]], Awaitable[None]]) -> None:
        """Заявки на заблоковане оголошення закриваються."""
        self._blocked_hook = hook

    def set_closed_hook(self, hook: Callable[[list[uuid.UUID]], Awaitable[None]]) -> None:
        """Заявки на зняте власником оголошення закриваються."""
        self._closed_hook = hook

    async def on_units_opened(self, unit_ids: list[uuid.UUID]) -> None:
        """Оренду створено, але ще не підписано: ховаємо з пошуку, заявки живуть (ADR 0035)."""
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            for listing in await repo.live_on_units(unit_ids):
                # Паузу самого власника не чіпаємо: після скасування вона лишиться паузою.
                if listing.status is ListingStatus.ACTIVE:
                    LISTING.transition(listing.status, ListingStatus.PAUSED)
                    await repo.update(
                        listing.id, status=ListingStatus.PAUSED, held_at=self._clock.now()
                    )

    async def on_units_released(self, unit_ids: list[uuid.UUID]) -> None:
        """Оренда не склалась: сховане нами оголошення повертається в пошук."""
        if await self._leases.busy_unit_ids(unit_ids):
            return
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            for listing in await repo.live_on_units(unit_ids):
                if listing.status is ListingStatus.PAUSED and listing.held_at is not None:
                    LISTING.transition(listing.status, ListingStatus.ACTIVE)
                    await repo.update(listing.id, status=ListingStatus.ACTIVE, held_at=None)

    async def on_units_rented(self, unit_ids: list[uuid.UUID]) -> None:
        """Договір підписано: опубліковане оголошення стає «здано» (FR-LST-3)."""
        now = self._clock.now()
        rented: list[uuid.UUID] = []
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            for listing in await repo.live_on_units(unit_ids):
                if listing.status in PUBLISHED:
                    LISTING.transition(listing.status, ListingStatus.RENTED)
                    await repo.update(
                        listing.id, status=ListingStatus.RENTED, closed_at=now, held_at=None
                    )
                    rented.append(listing.id)
        if rented and self._rented_hook is not None:
            await self._rented_hook(rented)  # відкриті заявки закриваються «вже здано»

    async def on_offer_changed(self, unit_ids: list[uuid.UUID], offer: RentOfferOut) -> None:
        """Змінились умови квартири — живе оголошення бере нові ціну й умови (ADR 0027)."""
        terms = self._terms_of(offer)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            for listing in await repo.live_on_units(unit_ids):
                await repo.set_terms(listing.id, terms)

    def _terms_of(self, offer: RentOfferOut) -> ListingTerms:
        return ListingTerms(
            price_amount=clean_price(offer.rent_amount),
            utilities_included=offer.terms.utilities_payer == "included",
            deposit_amount=clean_deposit(offer.deposit_amount),
            min_term_months=clean_min_term(offer.min_months),
            available_from=clean_available_from(
                offer.available_from, to_kyiv(self._clock.now()).date()
            ),
        )

    async def guard_property_delete(self, prop: PropertyOut) -> None:
        """FR-PRP-9: об'єкт з опублікованим оголошенням не видаляють. Чернетка зникає з ним."""
        async with self._tx.begin() as tx:
            live = await self._repo(tx).live_on_units(_unit_ids(prop))
        if any(item.status in PUBLISHED for item in live):
            raise HasLiveListing("Спершу зніми оголошення")

    # ---------------------------------------------- блокування (FR-CMP-4, FR-MOD-2)

    async def on_author_banned(self, user_id: uuid.UUID) -> None:
        """Бан автора: усе опубліковане зникає з пошуку, відкриті заявки закриваються."""
        blocked: list[uuid.UUID] = []
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            for listing in await repo.by_author(user_id):
                if listing.status in PUBLISHED:
                    await self._set_blocked(repo, listing, None)
                    blocked.append(listing.id)
        await self._after_block(blocked)

    async def on_author_unbanned(self, user_id: uuid.UUID) -> None:
        """Розбан: заблоковане через бан — на паузу. Блокування модератора лишається."""
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            for listing in await repo.by_author(user_id):
                if listing.status is ListingStatus.BLOCKED and listing.block_reason is None:
                    await self._set_unblocked(repo, listing)

    async def block(self, telegram_uid: int, listing_id: uuid.UUID, reason: str) -> None:
        """Модератор прибирає одне оголошення; власник бачить причину."""
        staff = await self._users.require_staff(telegram_uid)
        clean = clean_block_reason(reason)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            listing = await self._for_staff(repo, staff, listing_id)
            await self._set_blocked(repo, listing, clean)
            await self._log_block(tx, staff, listing, AuditAction.LISTING_BLOCK, clean)
        await self._after_block([listing.id])

    async def unblock(self, telegram_uid: int, listing_id: uuid.UUID) -> None:
        """Повертає на паузу: публікує знову сам власник, з усіма перевірками."""
        staff = await self._users.require_staff(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            listing = await self._for_staff(repo, staff, listing_id)
            if listing.status is ListingStatus.BLOCKED and listing.block_reason is None:
                raise Conflict("Спершу зніми бан з автора", field="status", reason="banned")
            if listing.status is not ListingStatus.BLOCKED:
                raise Conflict("Оголошення не заблоковане", field="status")
            await self._set_unblocked(repo, listing)
            await self._log_block(tx, staff, listing, AuditAction.LISTING_UNBLOCK, None)

    async def blocked(self, telegram_uid: int) -> list[BlockedListing]:
        await self._users.require_staff(telegram_uid)
        async with self._tx.begin() as tx:
            records = await self._repo(tx).with_status([ListingStatus.BLOCKED])
        out: list[BlockedListing] = []
        for r in records:
            prop = await self._property_of(r)
            owner = await self._users.get_by_id(r.created_by)
            if prop is None:
                continue
            out.append(
                BlockedListing(
                    listing_id=r.id,
                    address=f"{display_street(prop.street)}, {prop.house_number}",
                    city=prop.city,
                    owner_name=owner.display_name if owner else "",
                    reason=r.block_reason,
                    by_ban=r.block_reason is None,
                    blocked_at=r.closed_at,
                )
            )
        return out

    async def _property_of(self, listing: ListingRecord) -> PropertyOut | None:
        found = await self._properties.property_ids_of_units([listing.unit_id])
        pid = found.get(listing.unit_id)
        return await self._properties.property_by_id(pid) if pid else None

    async def _for_staff(
        self, repo: ListingsRepository, staff: UserOut, listing_id: uuid.UUID
    ) -> ListingRecord:
        listing = await repo.get(listing_id)
        if listing is None:
            raise NotFound("Оголошення не знайдено")
        if listing.created_by == staff.id:
            raise PermissionDenied("Своє оголошення модерує інший модератор")
        return listing

    async def _set_blocked(
        self, repo: ListingsRepository, listing: ListingRecord, reason: str | None
    ) -> None:
        LISTING.transition(listing.status, ListingStatus.BLOCKED)
        await repo.update(
            listing.id,
            status=ListingStatus.BLOCKED,
            closed_at=self._clock.now(),
            held_at=None,
            block_reason=reason,
        )

    async def _set_unblocked(self, repo: ListingsRepository, listing: ListingRecord) -> None:
        LISTING.transition(listing.status, ListingStatus.PAUSED)
        await repo.update(
            listing.id, status=ListingStatus.PAUSED, closed_at=None, block_reason=None
        )

    async def _after_block(self, listing_ids: list[uuid.UUID]) -> None:
        if listing_ids and self._blocked_hook is not None:
            await self._blocked_hook(listing_ids)

    async def _log_block(
        self,
        tx: Tx,
        staff: UserOut,
        listing: ListingRecord,
        action: AuditAction,
        reason: str | None,
    ) -> None:
        """Запис в audit_log і сповіщення власнику."""
        details = {"reason": reason} if reason else {}
        await self._moderation.audit(tx, staff.id, action, "listing", str(listing.id), details)
        prop = await self._property_of(listing)
        if prop is None:
            return
        await self._notifications.enqueue(
            tx,
            listing.created_by,
            NotificationType.LISTING_BLOCKED,
            {
                "event": "blocked" if reason else "unblocked",
                "reason": reason or "",
                "property_id": str(prop.id),
                "street": prop.street,
                "house_number": prop.house_number,
                "apartment": prop.apartment,
            },
            dedupe_key=f"{action.value}:{listing.id}:{self._clock.now().isoformat()}",
        )

    # --------------------------------------------------------------- службове

    async def _move(
        self, telegram_uid: int, property_id: uuid.UUID, target: ListingStatus
    ) -> ListingState:
        prop = await self._properties.get_mine(telegram_uid, property_id)
        listing = await self._live(prop)
        LISTING.transition(listing.status, target)
        values: dict[str, Any] = {"status": target, "held_at": None}
        if target is ListingStatus.ARCHIVED:
            values["closed_at"] = self._clock.now()
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await repo.update(listing.id, **values)
            # Після зняття показуємо щойно зняте: власник бачить «знято» й «нове оголошення».
            fresh = await repo.get(listing.id)
        return await self._state(prop, fresh)

    async def _live(self, prop: PropertyOut) -> ListingRecord:
        async with self._tx.begin() as tx:
            live = await self._repo(tx).live_on_units(_unit_ids(prop))
        if not live:
            raise NotFound("Оголошення не знайдено")
        return live[0]

    async def _state(self, prop: PropertyOut, listing: ListingRecord | None) -> ListingState:
        completeness = prop.completeness
        percent = completeness.percent if completeness else 0
        minimum = completeness.publish_min if completeness else 0
        profile_ok = bool(completeness and completeness.publishable)
        verified = prop.ownership_status is OwnershipStatus.VERIFIED
        busy = bool(await self._leases.busy_unit_ids(_unit_ids(prop)))
        today = to_kyiv(self._clock.now()).date()
        free_from = await self._leases.free_from(_unit_ids(prop))
        photos = len(await self._properties.photos_of(prop.id))
        # Старе оголошення має свої ціну й умови; нове — лише з умов квартири (ADR 0027).
        terms_ok = listing is not None or await self._leases.offer_for_listing(prop.id) is not None
        return ListingState(
            property_id=prop.id,
            listing=_out(listing, prop.id) if listing else None,
            readiness=ListingReadiness(
                ownership_verified=verified,
                completeness_percent=percent,
                completeness_min=minimum,
                profile_ok=profile_ok,
                photos=photos,
                unit_busy=busy,
                terms_ok=terms_ok,
                ready=verified and profile_ok and not busy and terms_ok,
            ),
            suggested_available_from=max(today, free_from) if free_from else today,
        )

    async def _check_risks(self, user: UserOut, prop: PropertyOut, listing_id: uuid.UUID) -> None:
        """FR-LST-5: підозріле — доказ у risk_signals і одразу модераторам."""
        found: list[tuple[RiskSignal, dict[str, Any]]] = []
        async with self._tx.begin() as tx:
            stems = await self._moderation.risk_words(tx)
        words = find_risk_words(
            f"{prop.details.description or ''}\n{prop.details.blackout or ''}", stems
        )
        if words:
            found.append((RiskSignal.COMMISSION_KEYWORDS, {"words": words}))
        twins = await self._properties.photo_twins(prop.id)
        if twins:
            found.append(
                (RiskSignal.DUPLICATE_PHOTOS, {"other_properties": [str(t) for t in twins]})
            )
        since = self._clock.now() - timedelta(days=self._config.many_addresses_days)
        async with self._tx.begin() as tx:
            units = await self._repo(tx).published_units_since(user.id, since)
        if units >= self._config.many_addresses_count:
            found.append(
                (
                    RiskSignal.MANY_ADDRESSES,
                    {"units": units, "days": self._config.many_addresses_days},
                )
            )
        if not found:
            return
        staff = await self._users.staff_ids()
        async with self._tx.begin() as tx:
            for signal, details in found:
                await self._moderation.add_risk_signal(
                    tx, user.id, signal, {"listing_id": str(listing_id), **details}
                )
                for staff_id in staff:
                    if staff_id == user.id:
                        continue
                    await self._notifications.enqueue(
                        tx,
                        staff_id,
                        NotificationType.MODERATION_ALERT,
                        {
                            "reason": signal.value,
                            "user_name": user.display_name,
                            "telegram_uid": user.telegram_uid,
                            "listing_id": str(listing_id),
                        },
                        dedupe_key=f"moderation_alert:{signal.value}:{listing_id}:{staff_id}",
                    )
        log.info("Оголошення %s: сигнали ризику %s", listing_id, [s.value for s, _ in found])


def _unit_ids(prop: PropertyOut) -> list[uuid.UUID]:
    return [u.id for u in prop.units]


def _entire(prop: PropertyOut) -> uuid.UUID:
    """Поки здаємо лише об'єкт цілком (ADR 0013)."""
    unit = next((u for u in prop.units if u.kind is UnitKind.ENTIRE), None)
    if unit is None:
        raise NotFound("Юніт не знайдено")
    return unit.id


def _out(r: ListingRecord, property_id: uuid.UUID) -> ListingOut:
    return ListingOut(
        id=r.id,
        property_id=property_id,
        unit_id=r.unit_id,
        status=r.status,
        price_amount=r.price_amount,
        currency="UAH",
        utilities_included=r.utilities_included,
        deposit_amount=r.deposit_amount,
        min_term_months=r.min_term_months,
        available_from=r.available_from,
        published_at=r.published_at,
        closed_at=r.closed_at,
        created_at=r.created_at,
        updated_at=r.updated_at,
        on_hold=r.held_at is not None,
        block_reason=r.block_reason,
    )
