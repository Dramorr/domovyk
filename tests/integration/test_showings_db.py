"""Модуль showings на справжньому Postgres: обмеження, одночасний запис, пропозиції."""

from __future__ import annotations

import asyncio
from datetime import date, time, timedelta

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from domovyk.container import Services
from domovyk.core.clock import FixedClock
from domovyk.core.errors import Conflict
from domovyk.domain.applications import ApplicationStatus
from domovyk.domain.leases import PayMethod
from domovyk.domain.showings import ShowingAnswer
from domovyk.modules.applications.schemas import (
    ApplicationIn,
    ProposalAnswerIn,
    ShowingAnswerIn,
    ShowingIn,
)
from domovyk.modules.leases.schemas import PayDetailsIn, ProposalIn, RentOfferIn
from domovyk.modules.listings.schemas import ListingIn
from domovyk.modules.showings.schemas import DayIn, GroupIn, SlotIn
from tests.integration.test_leases_db import OWNER, ROOMMATE, TENANT, _setup
from tests.unit.test_property_profile import FULL

pytestmark = pytest.mark.integration

DAY = date(2026, 11, 6)  # годинник тестів — 5.11.2026 12:00 UTC


async def test_showings_db(services: Services, engine: AsyncEngine, it_clock: FixedClock) -> None:
    s = services
    data = await _setup(s, engine)
    pid = data.property_id
    await s.properties.update_profile(OWNER, pid, FULL)
    await s.leases.save_rent_offer(
        OWNER,
        pid,
        RentOfferIn(
            rent_amount=15000,
            available_from=date(2026, 12, 1),
            pay_method=PayMethod.CARD,
            pay_details=PayDetailsIn(card="4111111111111111", recipient_name="Тарас Шевченко"),
        ),
    )
    await s.listings.save(OWNER, pid, ListingIn(price_amount=15000))
    state = await s.listings.publish(OWNER, pid)
    assert state.listing is not None

    apps = []
    for tg in (TENANT, ROOMMATE):
        app = await s.applications.apply(tg, state.listing.id, ApplicationIn())
        await s.applications.approve(OWNER, app.id)
        apps.append(app.id)

    board = await s.applications.board(OWNER, pid)
    assert board.can_add and board.slots == []
    # Подвійний тап: година відкривається один раз (uq_open_slot_time).
    hour = DayIn(day=DAY, first=time(11, 0), last=time(11, 0))
    await asyncio.gather(*(s.showings.set_day(OWNER, pid, hour) for _ in range(3)))
    assert len((await s.applications.board(OWNER, pid)).slots) == 1
    # Обом погодженим — по одному сповіщенню про новий час, скільки б разів власник не тапав.
    told = text("SELECT count(*) FROM notifications WHERE payload->>'event' = 'times_opened'")
    async with engine.connect() as conn:
        assert await conn.scalar(told) == 2
    slot = (await s.applications.board(OWNER, pid)).slots[0].id

    # Одне місце, двоє записуються одночасно: FOR UPDATE пропускає лише одного.
    results = await asyncio.gather(
        s.applications.book(TENANT, apps[0], ShowingIn(slot_id=slot)),
        s.applications.book(ROOMMATE, apps[1], ShowingIn(slot_id=slot)),
        return_exceptions=True,
    )
    assert sum(isinstance(r, Conflict) for r in results) == 1
    booked = (await s.applications.board(OWNER, pid)).slots[0].booked
    assert len(booked) == 1
    winner = booked[0].application_id
    tenant_tg = TENANT if winner == apps[0] else ROOMMATE

    async with engine.connect() as conn:
        with pytest.raises(IntegrityError):  # пропозиція часу — лише в живої погодженої заявки
            await conn.execute(
                text(
                    "UPDATE applications SET status = 'declined', slot_id = NULL, "
                    "proposed_at = now() WHERE id = :i"
                ),
                {"i": winner},
            )
        await conn.rollback()
        with pytest.raises(IntegrityError):  # погоджена заявка без запису не тримає слот
            await conn.execute(
                text("UPDATE applications SET status = 'approved' WHERE id = :i"), {"i": winner}
            )
        await conn.rollback()

    # Другий пропонує свій час, власник приймає; далі той самий час знову вільний.
    loser, loser_tg = (apps[1], ROOMMATE) if winner == apps[0] else (apps[0], TENANT)
    offered = await s.applications.propose(loser_tg, loser, SlotIn(day=DAY, start=time(18, 0)))
    assert offered.proposed_at is not None
    assert len((await s.applications.board(OWNER, pid)).proposals) == 1
    taken = await s.applications.accept_proposal(
        OWNER, loser, ProposalAnswerIn(starts_at=offered.proposed_at)
    )
    assert taken.status is ApplicationStatus.SHOWING_SCHEDULED and taken.showing is not None
    # Вужчий проміжок закриває 18:00 із записом, ширший — відкриває її знову, 11:00 ціла.
    await s.showings.set_day(OWNER, pid, hour)
    assert (await s.applications.card(loser_tg, loser)).showing is None
    wide = DayIn(day=DAY, first=time(11, 0), last=time(18, 0))
    await s.showings.set_day(OWNER, pid, wide)
    slots = (await s.applications.board(OWNER, pid)).slots
    assert len(slots) == 15 and slots[0].id == slot and len(slots[0].booked) == 1

    # Кілька людей одразу: на зайняту годину записується й другий.
    await s.showings.set_group(OWNER, pid, GroupIn(group=True))
    await s.showings.set_group(OWNER, pid, GroupIn(group=True))
    await s.applications.book(loser_tg, loser, ShowingIn(slot_id=slot))
    booked = next(x for x in (await s.applications.board(OWNER, pid)).slots if x.id == slot).booked
    assert len(booked) == 2
    await s.applications.cancel_showing(loser_tg, loser)

    # Ширший проміжок і «кілька людей одразу» — у межах тих самих 30 хвилин: нових немає.
    async with engine.connect() as conn:
        assert await conn.scalar(told) == 2

    it_clock.advance(timedelta(hours=20))  # 6.11 08:00 UTC — огляд о 09:00 UTC
    stats = await s.applications.showings_tick()
    assert stats["reminders"] == 2
    it_clock.advance(timedelta(hours=2))
    for tg in (tenant_tg, OWNER):
        await s.applications.answer_showing(tg, winner, ShowingAnswerIn(answer=ShowingAnswer.DONE))
    card = await s.applications.card(OWNER, winner)
    assert card.status is ApplicationStatus.SHOWING_DONE
    # Огляд сам по собі до договору не веде: спершу орендар погоджує умови (ADR 0043).
    assert not card.can_create_lease and card.deal is not None
    seen = ProposalIn.model_validate(card.deal.now.model_dump())
    await s.applications.agree_terms(tenant_tg, winner, seen)
    assert (await s.applications.card(OWNER, winner)).can_create_lease

    async with engine.connect() as conn:
        history = (
            (
                await conn.execute(
                    text(
                        "SELECT to_status FROM application_status_history "
                        "WHERE application_id = :i ORDER BY id"
                    ),
                    {"i": winner},
                )
            )
            .scalars()
            .all()
        )
        with pytest.raises(IntegrityError):  # після огляду заявка ще відкрита — дубль не можна
            await conn.execute(
                text(
                    "INSERT INTO applications (listing_id, tenant_user_id, expires_at) "
                    "SELECT listing_id, tenant_user_id, now() FROM applications WHERE id = :i"
                ),
                {"i": winner},
            )
        await conn.rollback()
    assert history == ["pending", "approved", "showing_scheduled", "showing_done"]
