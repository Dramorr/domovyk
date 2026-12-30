"""Публічний інтерфейс модуля showings: календар оглядів власника (FR-APP-4, ADR 0022, 0040).

Слот — година, на яку власник відкрив запис; на день він задає проміжок годин (ADR 0041).
Хто на неї записаний і хто пропонує свій час — справа заявок (`applications.slot_id`,
`proposed_at`): модуль applications блокує слот через `lock(tx, …)` або `claim(tx, …)` і сам
рахує записи. Чи можна кільком людям одразу — одна відповідь на квартиру. Скасування слоту
повідомляє заявки через хук — записані обирають інший час.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Protocol

from domovyk.core.clock import Clock, to_kyiv
from domovyk.core.errors import Conflict, InvalidInput
from domovyk.core.tx import Tx, TxManager
from domovyk.domain.listings import ListingStatus
from domovyk.domain.showings import SlotRules, SlotStatus, clean_slot, day_slots, showing_hours
from domovyk.modules.listings.service import ListingsService
from domovyk.modules.showings.repository import ShowingsRepository
from domovyk.modules.showings.schemas import CalendarHours, DayIn, GroupIn, SlotIn, SlotOut
from domovyk.modules.users.service import UsersService

__all__ = [
    "CalendarHours",
    "DayIn",
    "GroupIn",
    "ShowingsConfig",
    "ShowingsService",
    "SlotIn",
    "SlotOut",
]

# Слоти можна додавати на опубліковане оголошення і на паузі (погоджені заявки ще живі).
_SLOT_LISTING = frozenset({ListingStatus.ACTIVE, ListingStatus.PAUSED})


class TimesOpenedHook(Protocol):
    async def __call__(self, listing_id: uuid.UUID, *, shared: bool) -> None: ...


@dataclass(frozen=True)
class ShowingsConfig:
    rules: SlotRules = field(default_factory=SlotRules)


class ShowingsService:
    def __init__(
        self,
        tx: TxManager,
        repo: Callable[[Tx], ShowingsRepository],
        users: UsersService,
        listings: ListingsService,
        clock: Clock,
        config: ShowingsConfig,
    ) -> None:
        self._tx = tx
        self._repo = repo
        self._users = users
        self._listings = listings
        self._clock = clock
        self._config = config
        self._cancelled_hook: Callable[[uuid.UUID], Awaitable[None]] | None = None
        self._opened_hook: TimesOpenedHook | None = None

    def set_cancelled_hook(self, hook: Callable[[uuid.UUID], Awaitable[None]]) -> None:
        """Заявки, записані на скасований слот, повертаються до вибору часу."""
        self._cancelled_hook = hook

    def set_opened_hook(self, hook: TimesOpenedHook) -> None:
        """Погоджені орендарі без запису дізнаються, що з'явився час."""
        self._opened_hook = hook

    # ------------------------------------------------------------- власник

    async def set_day(self, telegram_uid: int, property_id: uuid.UUID, data: DayIn) -> None:
        """Години дня: відкрити все від першої до останньої, решту закрити.

        Записані на закриті години отримують сповіщення й обирають інший час.
        """
        user = await self._users.require_active(telegram_uid)
        state = await self._listings.state(telegram_uid, property_id)  # чужий об'єкт — NotFound
        listing = state.listing
        if listing is None or listing.status not in _SLOT_LISTING:
            raise Conflict("Огляди — лише для опублікованого оголошення", reason="no_listing")
        now = self._clock.now()
        starts: list[datetime] = []
        if data.first is not None and data.last is not None:
            starts = day_slots(data.day, data.first, data.last, now, self._config.rules)
        elif data.first is not None or data.last is not None:
            raise InvalidInput("Потрібні обидві межі", field="first", reason="bad_hour")
        closed: list[uuid.UUID] = []
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            for slot in await repo.by_listing(listing.id, now):
                at = to_kyiv(slot.starts_at)
                if slot.status is not SlotStatus.OPEN or at.date() != data.day:
                    continue
                if (
                    data.first is not None
                    and data.last is not None
                    and data.first <= at.time() <= data.last
                ):
                    continue
                locked = await repo.lock(slot.id)
                if locked is not None and locked.status is SlotStatus.OPEN:
                    await repo.set_status(slot.id, SlotStatus.CANCELLED)
                    closed.append(slot.id)
            opened = await repo.fill(listing.id, user.id, starts)
        # Спершу про новий час: записані на закриті години дізнаються своє з наступного кроку.
        if opened and self._opened_hook is not None:
            await self._opened_hook(listing.id, shared=False)
        if self._cancelled_hook is not None:
            for slot_id in closed:
                await self._cancelled_hook(slot_id)

    async def set_group(self, telegram_uid: int, property_id: uuid.UUID, data: GroupIn) -> None:
        """Кілька людей одразу чи по одному. Уже записаних не чіпає."""
        await self._users.require_active(telegram_uid)
        state = await self._listings.state(telegram_uid, property_id)  # чужий об'єкт — NotFound
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            before = await repo.group(property_id)
            await repo.set_group(property_id, data.group)
        listing = state.listing
        if listing is None or listing.status not in _SLOT_LISTING:
            return
        if data.group and not before and self._opened_hook is not None:
            await self._opened_hook(listing.id, shared=True)

    # ------------------------------------------------- для модуля applications

    async def upcoming(self, listing_id: uuid.UUID) -> list[SlotOut]:
        """Слоти оголошення, що ще не почались (і скасовані — для історії записаних)."""
        async with self._tx.begin() as tx:
            return await self._repo(tx).by_listing(listing_id, self._clock.now())

    async def by_ids(self, slot_ids: list[uuid.UUID]) -> dict[uuid.UUID, SlotOut]:
        async with self._tx.begin() as tx:
            return {s.id: s for s in await self._repo(tx).by_ids(slot_ids)}

    async def lock(self, tx: Tx, slot_id: uuid.UUID) -> SlotOut | None:
        """У транзакції заявок: слот блокується до кінця запису на нього."""
        return await self._repo(tx).lock(slot_id)

    async def claim(
        self, tx: Tx, listing_id: uuid.UUID, host_id: uuid.UUID, starts_at: datetime
    ) -> SlotOut:
        """Власник прийняв запропонований час: година відкрита й заблокована для запису."""
        return await self._repo(tx).open(listing_id, host_id, starts_at)

    async def group(self, property_id: uuid.UUID, tx: Tx | None = None) -> bool:
        """Чи приймає власник кількох людей на одну годину."""
        if tx is not None:
            return await self._repo(tx).group(property_id)
        async with self._tx.begin() as own:
            return await self._repo(own).group(property_id)

    def moment(self, data: SlotIn) -> datetime:
        """Час, який пропонує орендар: ті самі межі, що й у власника."""
        return clean_slot(data.day, data.start, self._clock.now(), self._config.rules)

    def hours(self) -> CalendarHours:
        rules = self._config.rules
        return CalendarHours(
            hours=[t.strftime("%H:%M") for t in showing_hours(rules)],
            lead_minutes=rules.min_lead_minutes,
            horizon_days=rules.horizon_days,
        )
