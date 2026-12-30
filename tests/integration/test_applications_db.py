"""Модуль applications на справжньому Postgres: обмеження, чат заявки, оренда із заявки."""

from __future__ import annotations

import uuid
from datetime import date, time

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from domovyk.container import Services
from domovyk.domain.applications import ApplicationStatus, DeclineReason
from domovyk.domain.leases import LeaseStatus, PayMethod
from domovyk.modules.applications.schemas import ApplicationIn, DealAnswerIn, ShowingIn
from domovyk.modules.leases.schemas import PayDetailsIn, ProposalIn, RentOfferIn
from domovyk.modules.listings.schemas import ListingIn
from domovyk.modules.showings.schemas import DayIn
from tests.integration.test_leases_db import OWNER, ROOMMATE, TENANT, _setup
from tests.unit.test_property_profile import FULL

pytestmark = pytest.mark.integration


async def _deal(engine: AsyncEngine, app_id: uuid.UUID) -> tuple[int, bool]:
    """Що лежить у базі: чинна ціна, пропозиція (саме SQL NULL, а не 'null') і чи є згода."""
    async with engine.connect() as conn:
        rent, waiting, agreed = (
            await conn.execute(
                text(
                    "SELECT (deal->>'rent_amount')::int, deal_proposal IS NOT NULL,"
                    " tenant_agreed_at IS NOT NULL FROM applications WHERE id = :i"
                ),
                {"i": app_id},
            )
        ).one()
    assert not waiting
    return rent, agreed


async def test_application_to_lease_db(services: Services, engine: AsyncEngine) -> None:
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
    listing_id = state.listing.id

    chosen = await s.applications.apply(TENANT, listing_id, ApplicationIn(message="Привіт!"))
    other = await s.applications.apply(ROOMMATE, listing_id, ApplicationIn())

    # Друга відкрита заявка тієї самої людини на те саме оголошення — база не пустить.
    async with engine.connect() as conn:
        with pytest.raises(IntegrityError):
            await conn.execute(
                text(
                    "INSERT INTO applications (listing_id, tenant_user_id, expires_at) "
                    "SELECT listing_id, tenant_user_id, now() FROM applications WHERE id = :i"
                ),
                {"i": chosen.id},
            )
        await conn.rollback()

    approved = await s.applications.approve(OWNER, chosen.id)
    assert approved.contacts is not None and approved.contacts.house_number == "40"
    await s.applications.post_message(TENANT, chosen.id, "Коли можна подивитись?")
    page = await s.applications.messages(OWNER, chosen.id)
    assert page.messages[-1].body == "Коли можна подивитись?"

    # Умови погоджують у заявці (ADR 0043): відхилена пропозиція зникає, прийнята — стає чинною.
    pulse = await s.notifications.pulse(OWNER)
    assert approved.deal is not None
    asked = ProposalIn.model_validate(approved.deal.now.model_dump() | {"rent_amount": 14000})
    for accept, rent in ((False, 15000), (True, 14000)):
        card = await s.applications.change_terms(TENANT, chosen.id, asked)
        assert card.deal is not None and card.deal.proposed_at is not None
        card = await s.applications.answer_terms(
            OWNER, chosen.id, DealAnswerIn(proposed_at=card.deal.proposed_at, accept=accept)
        )
        assert card.deal is not None and card.deal.proposal is None
        assert card.deal.now.rent_amount == rent
        assert await _deal(engine, chosen.id) == (rent, accept)
    assert await s.notifications.pulse(OWNER) > pulse

    lease = await s.applications.create_lease(OWNER, chosen.id)
    assert lease.status is LeaseStatus.AWAITING_SIGNATURES and lease.rent_amount == 14000
    async with engine.connect() as conn:
        origin, app_ref = (
            await conn.execute(
                text("SELECT origin, application_id FROM leases WHERE id = :i"), {"i": lease.id}
            )
        ).one()
        history = (
            (
                await conn.execute(
                    text(
                        "SELECT to_status FROM application_status_history "
                        "WHERE application_id = :i ORDER BY id"
                    ),
                    {"i": chosen.id},
                )
            )
            .scalars()
            .all()
        )
    assert origin == "application" and app_ref == chosen.id
    assert history == ["pending", "approved", "lease_created"]
    card = await s.applications.card(OWNER, chosen.id)
    assert card.status is ApplicationStatus.LEASE_CREATED and card.lease_id == lease.id
    # Оголошення сховане, доки підписують; скасування повертає його, бан — блокує (ADR 0035).
    assert await s.listings.active() == []
    assert (await s.applications.card(ROOMMATE, other.id)).status is ApplicationStatus.PENDING
    await s.leases.cancel(OWNER, lease.id)
    closed = await s.applications.card(OWNER, chosen.id)
    assert closed.status is ApplicationStatus.DECLINED and closed.lease_id is None
    (back,) = await s.listings.active()
    assert back.id == other.listing.listing_id
    await s.listings.on_author_banned(back_owner := (await s.users.require_active(OWNER)).id)
    rest = await s.applications.card(ROOMMATE, other.id)
    await s.listings.on_author_unbanned(back_owner)
    assert rest.status is ApplicationStatus.DECLINED
    assert rest.decline_reason is DeclineReason.REMOVED
    assert len(await s.applications.incoming(OWNER, pid)) == 2

    # Власник зняв оголошення: заявка із записаним оглядом закривається з причиною closed.
    await s.listings.publish(OWNER, pid)
    again = await s.applications.apply(ROOMMATE, listing_id, ApplicationIn())
    await s.applications.approve(OWNER, again.id)
    hour = DayIn(day=date(2026, 11, 7), first=time(11, 0), last=time(11, 0))
    await s.showings.set_day(OWNER, pid, hour)
    (slot,) = (await s.applications.calendar(ROOMMATE, again.id)).slots
    await s.applications.book(ROOMMATE, again.id, ShowingIn(slot_id=slot.id))
    await s.listings.close(OWNER, pid)
    gone = await s.applications.card(ROOMMATE, again.id)
    assert gone.status is ApplicationStatus.DECLINED and gone.showing is None
    assert gone.decline_reason is DeclineReason.CLOSED
    async with engine.connect() as conn:
        starts = await conn.scalar(
            text("SELECT payload->>'starts_at' FROM notifications WHERE dedupe_key LIKE :k"),
            {"k": f"application:{again.id}:declined:%"},
        )
    assert starts == slot.starts_at.isoformat()
