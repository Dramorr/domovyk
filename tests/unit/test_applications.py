"""Заявки орендарів (M6, частина 4): FR-APP-1..3, 6, 7, правило 9. Лише вигадані дані."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, time, timedelta

import pytest
from pydantic import ValidationError

from domovyk.container import Services
from domovyk.core.clock import FixedClock
from domovyk.core.errors import (
    Conflict,
    ContactsInText,
    InvalidTransition,
    NotFound,
    PermissionDenied,
)
from domovyk.domain.applications import (
    ApplicationStatus,
    DealTurn,
    DeclineReason,
    clean_application_message,
)
from domovyk.domain.leases import PayMethod
from domovyk.domain.listings import ListingStatus
from domovyk.domain.properties import OwnershipStatus, PropertyKind
from domovyk.interfaces.telegram.notifications import make_renderer
from domovyk.modules.applications.schemas import (
    ApplicationCard,
    ApplicationIn,
    DealAnswerIn,
    DeclineIn,
    ProposalAnswerIn,
    ShowingIn,
)
from domovyk.modules.leases.schemas import PayDetailsIn, ProposalIn, RentOfferIn
from domovyk.modules.listings.schemas import ListingIn
from domovyk.modules.notifications.service import PendingNotification
from domovyk.modules.properties.schemas import AddressIn, PropertyCreate
from domovyk.modules.showings.schemas import DayIn, SlotIn
from tests.fakes import PRIVACY_V, TERMS_V, FakeDb, make_fake_services
from tests.fakes_applications import FakeApplicationsRepository
from tests.unit.test_property_profile import FULL

OWNER, TENANT, OTHER, STRANGER = 42, 43, 44, 45
CARD = "4111 1111 1111 1111"  # тестовий номер (Luhn), не справжня картка
HELLO = ApplicationIn(message="Шукаю з дружиною на рік, без тварин, заїхати з 1 грудня.")
OFFER = RentOfferIn(
    rent_amount=15000,
    deposit_amount=15000,
    available_from=date(2026, 12, 1),
    pay_method=PayMethod.CARD,
    pay_details=PayDetailsIn(card=CARD, recipient_name="Ірина Тестова"),
)


@pytest.fixture
def clock() -> FixedClock:
    return FixedClock(datetime(2026, 11, 18, 10, tzinfo=UTC))


@pytest.fixture
async def env(clock: FixedClock) -> tuple[Services, FakeDb]:
    s, db = make_fake_services(clock=clock)
    for tg, name in ((OWNER, "Ірина"), (TENANT, "Андрій"), (OTHER, "Оля"), (STRANGER, "Сусід")):
        await s.users.register(tg, name, terms_version=TERMS_V, privacy_version=PRIVACY_V)
        await s.users.add_phone(tg, f"+38067{tg:07d}")
    return s, db


async def _listing(s: Services, db: FakeDb) -> tuple[uuid.UUID, uuid.UUID]:
    prop = await s.properties.create_property(
        OWNER,
        PropertyCreate(
            kind=PropertyKind.APARTMENT,
            address=AddressIn(street="вул. Тестова", house_number="7"),
            apartment="12",
            entrance="2",
            floor=4,
            rooms=2,
        ),
    )
    db.prop.properties[prop.id].ownership = OwnershipStatus.VERIFIED
    await s.properties.update_profile(OWNER, prop.id, FULL)
    await s.leases.save_rent_offer(OWNER, prop.id, OFFER)
    await s.listings.save(OWNER, prop.id, ListingIn(price_amount=15000))
    state = await s.listings.publish(OWNER, prop.id)
    assert state.listing is not None
    return prop.id, state.listing.id


def _events(db: FakeDb, user_id: uuid.UUID) -> list[str]:
    return [
        str(n.payload["event"])
        for n in db.prop.notifications
        if n.type == "application" and n.user_id == user_id
    ]


async def _scheduled(db: FakeDb) -> list[uuid.UUID]:
    return [a.id for a in await FakeApplicationsRepository(db.application).scheduled()]


async def _uid(s: Services, tg: int) -> uuid.UUID:
    user = await s.users.find_by_telegram(tg)
    assert user is not None
    return user.id


def _seen(card: ApplicationCard) -> ProposalIn:
    """Умови, які людина бачить на екрані, — саме їх вона й погоджує."""
    assert card.deal is not None
    return ProposalIn.model_validate(card.deal.now.model_dump())


async def _agreed(s: Services, app_id: uuid.UUID, tenant: int = TENANT) -> None:
    """Заявку схвалено, умови погоджено — можна до договору."""
    await s.applications.approve(OWNER, app_id)
    await s.applications.agree_terms(
        tenant, app_id, _seen(await s.applications.card(tenant, app_id))
    )


# ------------------------------------------------------------------ домен


def test_clean_message() -> None:
    assert clean_application_message("  ") is None
    assert clean_application_message(" Привіт ") == "Привіт"
    with pytest.raises(ContactsInText):  # контакти — лише після схвалення (правило 9)
        clean_application_message("Пишіть у телеграм @andrii_test або 067 123 45 67")


# ----------------------------------------------------------------- сервіс


async def test_apply_hides_contacts_until_approval(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    _, listing = await _listing(s, db)
    card = await s.applications.apply(TENANT, listing, HELLO)
    assert card.status is ApplicationStatus.PENDING and card.my_role == "tenant"
    assert card.contacts is None and not card.can_chat and card.can_withdraw
    assert card.other.display_name == "Ірина"
    assert _events(db, await _uid(s, OWNER)) == ["new"]
    assert "application_sent" in [e[1] for e in db.events]

    with pytest.raises(Conflict):  # одна відкрита заявка на оголошення
        await s.applications.apply(TENANT, listing, ApplicationIn())
    with pytest.raises(PermissionDenied):  # на своє не відгукуються
        await s.applications.apply(OWNER, listing, ApplicationIn())
    with pytest.raises(PermissionDenied):  # чат — після схвалення
        await s.applications.messages(TENANT, card.id)
    with pytest.raises(NotFound):  # чужа заявка виглядає як неіснуюча
        await s.applications.card(STRANGER, card.id)

    (incoming,) = await s.applications.incoming(OWNER)
    assert incoming.id == card.id and incoming.other.display_name == "Андрій"
    # «Не переглянуто», доки власник не відкрив картку; список заявок — ще не перегляд.
    assert not incoming.viewed
    assert not (await s.applications.card(TENANT, card.id)).viewed
    landlord = await s.applications.card(OWNER, card.id)
    assert landlord.viewed and (await s.applications.card(TENANT, card.id)).viewed
    assert landlord.can_approve and landlord.can_decline and not landlord.can_create_lease


async def test_approve_reveals_contacts_and_chat(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    _, listing = await _listing(s, db)
    app = await s.applications.apply(TENANT, listing, HELLO)
    approved = await s.applications.approve(OWNER, app.id)
    assert approved.status is ApplicationStatus.APPROVED and approved.contacts is not None
    assert approved.contacts.phone == f"+38067{TENANT:07d}"  # власник бачить орендаря
    tenant_view = await s.applications.card(TENANT, app.id)
    assert tenant_view.contacts is not None
    assert tenant_view.contacts.phone == f"+38067{OWNER:07d}"
    assert (tenant_view.contacts.house_number, tenant_view.contacts.apartment) == ("7", "12")
    assert tenant_view.contacts.floor == 4 and tenant_view.can_chat
    assert _events(db, await _uid(s, TENANT)) == ["approved"]

    await s.applications.post_message(TENANT, app.id, "Коли зручно подивитись?")
    page = await s.applications.messages(OWNER, app.id)
    # У чаті заявки лише люди: про погодження каже сповіщення, а не рядок у розмові (FR-CHT-2).
    assert [m.body for m in page.messages] == ["Коли зручно подивитись?"]
    assert _events(db, await _uid(s, OWNER))[-1] == "message"
    with pytest.raises(InvalidTransition):
        await s.applications.approve(OWNER, app.id)


async def test_decline_and_withdraw(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    _, listing = await _listing(s, db)
    a = await s.applications.apply(TENANT, listing, HELLO)
    b = await s.applications.apply(OTHER, listing, ApplicationIn())
    with pytest.raises(PermissionDenied):
        await s.applications.decline(TENANT, a.id, DeclineIn())  # рішення — за власником
    declined = await s.applications.decline(OWNER, a.id, DeclineIn(reason=DeclineReason.TERMS))
    assert declined.status is ApplicationStatus.DECLINED
    assert declined.decline_reason is DeclineReason.TERMS
    assert _events(db, await _uid(s, TENANT)) == ["declined"]
    # Після відмови можна відгукнутись знову — відкритої заявки вже немає.
    again = await s.applications.apply(TENANT, listing, ApplicationIn())
    assert again.id != a.id

    withdrawn = await s.applications.withdraw(OTHER, b.id)
    assert withdrawn.status is ApplicationStatus.WITHDRAWN
    assert _events(db, await _uid(s, OWNER)).count("withdrawn") == 1


async def test_expire_after_72_hours(env: tuple[Services, FakeDb], clock: FixedClock) -> None:
    s, db = env
    _, listing = await _listing(s, db)
    app = await s.applications.apply(TENANT, listing, HELLO)
    clock.advance(timedelta(hours=71))
    assert await s.applications.expire_due() == 0
    clock.advance(timedelta(hours=2))
    assert await s.applications.expire_due() == 1
    assert (await s.applications.card(TENANT, app.id)).status is ApplicationStatus.EXPIRED
    assert _events(db, await _uid(s, TENANT)) == ["expired"]


async def test_lease_from_application(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    pid, listing = await _listing(s, db)
    chosen = await s.applications.apply(TENANT, listing, HELLO)
    other = await s.applications.apply(OTHER, listing, ApplicationIn())
    with pytest.raises(InvalidTransition):  # спершу схвалити
        await s.applications.create_lease(OWNER, chosen.id)
    await _agreed(s, chosen.id)
    lease = await s.applications.create_lease(OWNER, chosen.id)

    # Умови погоджено ще в заявці — одразу до договору (ADR 0043).
    assert lease.status.value == "awaiting_signatures" and lease.application_id == chosen.id
    assert (lease.rent_amount, lease.start_date) == (15000, date(2026, 12, 1))
    assert lease.pay.masked is not None and lease.agreement.tenant == "agreed"
    tenant_id = await _uid(s, TENANT)
    assert (tenant_id, "responsible") in [(m.user_id, m.role) for m in lease.members]
    card = await s.applications.card(OWNER, chosen.id)
    assert card.status is ApplicationStatus.LEASE_CREATED and card.lease_id == lease.id
    assert not card.can_decline
    assert not (await s.applications.card(TENANT, chosen.id)).can_withdraw
    with pytest.raises(Conflict):  # оренда вже є — скасовують її, а не заявку
        await s.applications.withdraw(TENANT, chosen.id)
    with pytest.raises(Conflict):
        await s.applications.decline(OWNER, chosen.id, DeclineIn())
    # Доки не підписали — оголошення сховане, а інша заявка жива (ADR 0035).
    state = await s.listings.state(OWNER, pid)
    assert state.listing is not None and state.listing.on_hold
    assert (await s.applications.card(OTHER, other.id)).status is ApplicationStatus.PENDING
    ov = await s.overview.property(OWNER, pid)
    assert ov.new_applications == 1 and ov.open_applications == 1
    waiting = await s.applications.card(OWNER, other.id)
    assert ov.answer_until == waiting.expires_at and ov.life is None

    # Підписали на папері — «здано», інші відкриті заявки закрито з причиною «вже здано».
    contract = await s.contracts.upload_external(OWNER, lease.id, "scan.pdf", b"%PDF-1.4 scan")
    assert contract.contract is not None
    await s.contracts.decide_external(TENANT, contract.contract.id, True)
    state = await s.listings.state(OWNER, pid)
    assert state.listing is not None and state.listing.status is ListingStatus.RENTED
    rest = await s.applications.card(OTHER, other.id)
    assert rest.status is ApplicationStatus.DECLINED
    assert rest.decline_reason is DeclineReason.RENTED
    # Орендар бачить оренду у своєму списку.
    assert any(x.id == lease.id for x in await s.leases.list_mine(TENANT))


@pytest.mark.parametrize("who", ["tenant", "landlord"])
async def test_failed_lease_returns_listing(env: tuple[Services, FakeDb], who: str) -> None:
    """Орендар відмовився чи власник скасував: оголошення знову в пошуку, заявники на місці."""
    s, db = env
    _, listing = await _listing(s, db)
    chosen = await s.applications.apply(TENANT, listing, HELLO)
    other = await s.applications.apply(OTHER, listing, ApplicationIn())
    await _agreed(s, chosen.id)
    lease = await s.applications.create_lease(OWNER, chosen.id)
    assert await s.listings.active() == []
    if who == "tenant":
        await s.leases.decline(TENANT, lease.id)
    else:
        await s.leases.cancel(OWNER, lease.id)
    (back,) = await s.listings.active()
    assert back.id == listing and not back.on_hold
    # Заявка закривається разом з орендою, а не висить як «оренду оформлено».
    closed = await s.applications.card(OWNER, chosen.id)
    assert closed.lease_id is None and not closed.can_create_lease
    if who == "tenant":
        assert closed.status is ApplicationStatus.WITHDRAWN
    else:
        assert closed.status is ApplicationStatus.DECLINED
        assert closed.decline_reason is DeclineReason.OTHER
    again = await s.applications.apply(TENANT, listing, HELLO)
    assert again.status is ApplicationStatus.PENDING
    assert (await s.applications.card(OTHER, other.id)).status is ApplicationStatus.PENDING


async def test_own_pause_survives_failed_lease(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    pid, listing = await _listing(s, db)
    chosen = await s.applications.apply(TENANT, listing, HELLO)
    await _agreed(s, chosen.id)
    await s.listings.pause(OWNER, pid)
    lease = await s.applications.create_lease(OWNER, chosen.id)
    await s.leases.cancel(OWNER, lease.id)
    state = await s.listings.state(OWNER, pid)
    assert state.listing is not None and state.listing.status is ListingStatus.PAUSED


async def test_blocked_listing_closes_applications(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    _, listing = await _listing(s, db)
    app = await s.applications.apply(TENANT, listing, HELLO)
    owner = await _uid(s, OWNER)
    await s.listings.on_author_banned(owner)
    card = await s.applications.card(TENANT, app.id)
    assert card.status is ApplicationStatus.DECLINED
    assert card.decline_reason is DeclineReason.REMOVED
    with pytest.raises(ValidationError):  # власник таку причину не ставить
        DeclineIn(reason=DeclineReason.REMOVED)


async def test_closed_listing_closes_applications(env: tuple[Services, FakeDb]) -> None:
    """Власник зняв оголошення: заявки закрито, огляд скасовано, усі дізнались."""
    s, db = env
    pid, listing = await _listing(s, db)
    waiting = await s.applications.apply(TENANT, listing, HELLO)
    booked = await s.applications.apply(OTHER, listing, HELLO)
    await s.applications.approve(OWNER, booked.id)
    hour = DayIn(day=date(2026, 11, 20), first=time(11, 0), last=time(11, 0))
    await s.showings.set_day(OWNER, pid, hour)
    (slot,) = (await s.applications.calendar(OTHER, booked.id)).slots
    await s.applications.book(OTHER, booked.id, ShowingIn(slot_id=slot.id))

    await s.listings.pause(OWNER, pid)  # пауза заявок не чіпає
    assert await _scheduled(db) == [booked.id]
    assert (await s.applications.card(TENANT, waiting.id)).status is ApplicationStatus.PENDING
    await s.listings.close(OWNER, pid)

    render = make_renderer("https://example.test/app/")
    for tg, app, text in (
        (TENANT, waiting.id, "Заявку закрито"),
        (OTHER, booked.id, "Огляд <b>20.11 о 11:00</b> скасовано"),
    ):
        card = await s.applications.card(tg, app)
        assert card.status is ApplicationStatus.DECLINED
        assert card.decline_reason is DeclineReason.CLOSED and card.showing is None
        uid = await _uid(s, tg)
        last = [n for n in db.prop.notifications if n.user_id == uid][-1]
        message = render(PendingNotification(last.id, uid, last.type, last.payload))
        assert message is not None and text in message.text
        assert "передоплат" not in message.text  # власник чесний, лякати нема чим
    # Нагадувати про скасований огляд нема кому.
    assert await _scheduled(db) == []
    with pytest.raises(ValidationError):  # причину ставить система
        DeclineIn(reason=DeclineReason.CLOSED)


async def test_closed_listing_keeps_lease_being_signed(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    pid, listing = await _listing(s, db)
    chosen = await s.applications.apply(TENANT, listing, HELLO)
    other = await s.applications.apply(OTHER, listing, HELLO)
    await _agreed(s, chosen.id)
    await s.applications.create_lease(OWNER, chosen.id)
    await s.listings.close(OWNER, pid)
    card = await s.applications.card(TENANT, chosen.id)
    assert card.status is ApplicationStatus.LEASE_CREATED
    assert (await s.applications.card(OTHER, other.id)).status is ApplicationStatus.DECLINED


async def test_terms_follow_offer_until_agreed(env: tuple[Services, FakeDb]) -> None:
    """ADR 0043: доки ніхто не погодив, у заявці чинні умови квартири."""
    s, db = env
    pid, listing = await _listing(s, db)
    app = await s.applications.apply(TENANT, listing, HELLO)
    assert app.deal is None and app.deal_turn is None  # до схвалення домовлятись рано
    assert app.listing.house_number == "7"  # будинок публічний (ADR 0021), квартира — ні
    await s.applications.approve(OWNER, app.id)
    card = await s.applications.card(TENANT, app.id)
    assert card.deal_turn is DealTurn.TENANT and card.deal is not None
    assert (card.deal.now.rent_amount, card.deal.now.months) == (15000, 6)
    assert card.deal.now.end_date == date(2027, 5, 31)
    stale = _seen(card)

    await s.leases.save_rent_offer(OWNER, pid, OFFER.model_copy(update={"rent_amount": 16000}))
    with pytest.raises(Conflict):  # погодити можна лише те, що бачиш
        await s.applications.agree_terms(TENANT, app.id, stale)
    with pytest.raises(PermissionDenied):
        await s.applications.agree_terms(OWNER, app.id, stale)
    with pytest.raises(NotFound):
        await s.applications.agree_terms(STRANGER, app.id, stale)
    with pytest.raises(Conflict):  # без згоди орендаря договору не буде
        await s.applications.create_lease(OWNER, app.id)

    fresh = _seen(await s.applications.card(TENANT, app.id))
    assert fresh.rent_amount == 16000
    agreed = await s.applications.agree_terms(TENANT, app.id, fresh)
    assert agreed.deal_turn is DealTurn.AGREED and not agreed.can_create_lease
    assert (await s.applications.card(OWNER, app.id)).can_create_lease
    assert _events(db, await _uid(s, OWNER))[-1] == "terms_agreed"
    ov = await s.overview.property(OWNER, pid)
    assert ov.deals_waiting == 1 and ov.now.code.value == "deals_waiting"
    # Нова ціна квартири вже погодженого не міняє.
    await s.leases.save_rent_offer(OWNER, pid, OFFER.model_copy(update={"rent_amount": 17000}))
    kept = await s.applications.card(TENANT, app.id)
    assert kept.deal is not None and kept.deal.now.rent_amount == 16000


async def test_agreed_rent_follows_application(env: tuple[Services, FakeDb]) -> None:
    """Погоджена ціна видна всюди, де є заявка: у списках обох сторін, в оренді й договорі."""
    s, db = env
    pid, listing = await _listing(s, db)
    app = await s.applications.apply(TENANT, listing, HELLO)
    assert app.rent_amount is None  # про ціну ще не говорили — діє оголошення
    await s.applications.approve(OWNER, app.id)
    base = _seen(await s.applications.card(TENANT, app.id))
    asked = await s.applications.change_terms(
        TENANT, app.id, base.model_copy(update={"rent_amount": 13})
    )
    assert asked.rent_amount == 15000  # власник ще не погодив
    assert asked.deal is not None and asked.deal.proposed_at is not None
    await s.applications.answer_terms(
        OWNER, app.id, DealAnswerIn(accept=True, proposed_at=asked.deal.proposed_at)
    )
    assert [x.rent_amount for x in await s.applications.mine(TENANT)] == [13]

    lease = await s.applications.create_lease(OWNER, app.id)
    assert lease.rent_amount == 13
    assert [x.rent_amount for x in await s.applications.mine(TENANT)] == [13]
    assert [x.rent_amount for x in await s.applications.incoming(OWNER, pid)] == [13]
    assert (await s.overview.property(OWNER, pid)).price_amount == 13

    await s.leases.decline(TENANT, lease.id)
    assert (await s.applications.card(OWNER, app.id)).rent_amount is None


async def test_terms_proposal_and_owner_change(
    env: tuple[Services, FakeDb], clock: FixedClock
) -> None:
    s, db = env
    _, listing = await _listing(s, db)
    app = await s.applications.apply(TENANT, listing, HELLO)
    await s.applications.approve(OWNER, app.id)
    base = _seen(await s.applications.card(TENANT, app.id))
    assert (await s.overview.attention(TENANT)).tenant == 1
    cheaper = base.model_copy(update={"rent_amount": 14000})
    card = await s.applications.change_terms(TENANT, app.id, cheaper)
    assert card.deal is not None and card.deal.proposal is not None and card.deal.proposed_at
    assert (card.deal.now.rent_amount, card.deal.proposal.rent_amount) == (15000, 14000)
    assert card.deal_turn is DealTurn.LANDLORD
    with pytest.raises(Conflict):
        await s.applications.agree_terms(TENANT, app.id, base)
    old = DealAnswerIn(accept=True, proposed_at=card.deal.proposed_at - timedelta(minutes=1))
    with pytest.raises(Conflict):  # власник відповідає саме на ту пропозицію, яку бачив
        await s.applications.answer_terms(OWNER, app.id, old)
    answer = DealAnswerIn(accept=False, proposed_at=card.deal.proposed_at)
    with pytest.raises(PermissionDenied):
        await s.applications.answer_terms(TENANT, app.id, answer)
    declined = await s.applications.answer_terms(OWNER, app.id, answer)
    assert declined.deal_turn is DealTurn.TENANT and declined.deal is not None
    assert declined.deal.proposal is None and declined.deal.now.rent_amount == 15000

    clock.advance(timedelta(minutes=5))
    again = await s.applications.change_terms(TENANT, app.id, cheaper)
    assert again.deal is not None and again.deal.proposed_at is not None
    done = await s.applications.answer_terms(
        OWNER, app.id, DealAnswerIn(accept=True, proposed_at=again.deal.proposed_at)
    )
    assert done.can_create_lease and done.deal is not None
    assert done.deal.now.rent_amount == 14000
    # Власник передумав: згода орендаря знімається, договору ще не буде.
    changed = await s.applications.change_terms(OWNER, app.id, base)
    assert changed.deal_turn is DealTurn.TENANT and not changed.can_create_lease
    # Орендар бачить «було» й «стало»; друга правка поспіль лишає «було», яке він бачив.
    assert changed.deal is not None and changed.deal.before is not None
    assert (changed.deal.before.rent_amount, changed.deal.now.rent_amount) == (14000, 15000)
    dearer = base.model_copy(update={"rent_amount": 15500})
    clock.advance(timedelta(minutes=1))
    twice = await s.applications.change_terms(OWNER, app.id, dearer)
    assert twice.deal is not None and twice.deal.before is not None
    assert twice.deal.before.rent_amount == 14000
    # Повернув як було — показувати нічого.
    clock.advance(timedelta(minutes=1))
    undone = await s.applications.change_terms(OWNER, app.id, cheaper)
    assert undone.deal is not None and undone.deal.before is None
    clock.advance(timedelta(minutes=1))
    await s.applications.change_terms(OWNER, app.id, base)
    with pytest.raises(Conflict):
        await s.applications.create_lease(OWNER, app.id)
    # Орендар «запропонував» те саме, що й так чинне, — це згода.
    same = await s.applications.change_terms(TENANT, app.id, base)
    assert same.deal_turn is DealTurn.AGREED
    assert same.deal is not None and same.deal.before is None
    got = _events(db, await _uid(s, TENANT))
    assert got == ["approved", "terms_declined", "terms_accepted"] + ["terms_updated"] * 4
    owner = _events(db, await _uid(s, OWNER))
    assert owner == ["new", "terms_proposed", "terms_proposed", "terms_agreed"]


async def test_tenant_reverts_last_change(env: tuple[Services, FakeDb], clock: FixedClock) -> None:
    """Повернув значення назад: пропозиції немає, але й згоди теж — її дають окремою дією."""
    s, db = env
    _, listing = await _listing(s, db)
    app = await s.applications.apply(TENANT, listing, HELLO)
    await s.applications.approve(OWNER, app.id)
    base = _seen(await s.applications.card(TENANT, app.id))
    asked = base.model_copy(update={"rent_amount": 14000, "rent_due_day": 3})
    await s.applications.change_terms(TENANT, app.id, asked)
    clock.advance(timedelta(minutes=1))
    one = await s.applications.change_terms(
        TENANT, app.id, asked.model_copy(update={"rent_due_day": base.rent_due_day})
    )
    assert one.deal is not None and one.deal.proposal is not None
    assert one.deal.proposal.rent_due_day == base.rent_due_day  # скасовано лише одну зміну
    clock.advance(timedelta(minutes=1))
    none = await s.applications.change_terms(TENANT, app.id, base)
    assert none.deal is not None and none.deal.proposal is None
    assert none.deal_turn is DealTurn.TENANT and not none.can_create_lease
    assert _events(db, await _uid(s, OWNER))[-1] == "terms_withdrawn"
    assert (await s.applications.agree_terms(TENANT, app.id, base)).deal_turn is DealTurn.AGREED


async def test_other_side_online(env: tuple[Services, FakeDb], clock: FixedClock) -> None:
    """ADR 0048: «у мережі» бачать лише сторони заявки, і лише поки застосунок відкрито."""
    s, db = env
    _, listing = await _listing(s, db)
    app = await s.applications.apply(TENANT, listing, HELLO)
    assert not await s.applications.other_online(TENANT, app.id)
    await s.users.touch(OWNER)
    assert await s.applications.other_online(TENANT, app.id)
    assert not await s.applications.other_online(OWNER, app.id)
    clock.advance(timedelta(minutes=1))
    assert not await s.applications.other_online(TENANT, app.id)
    with pytest.raises(NotFound):
        await s.applications.other_online(OTHER, app.id)


async def test_viewing_until_signed(env: tuple[Services, FakeDb], clock: FixedClock) -> None:
    """Огляд не етап: запис живе й тоді, коли оренду вже оформлюють (ADR 0043)."""
    s, db = env
    pid, listing = await _listing(s, db)
    app = await s.applications.apply(TENANT, listing, HELLO)
    await _agreed(s, app.id)
    day = date(2026, 11, 20)
    await s.showings.set_day(OWNER, pid, DayIn(day=day, first=time(11, 0), last=time(12, 0)))
    slots = (await s.applications.calendar(TENANT, app.id)).slots
    await s.applications.book(TENANT, app.id, ShowingIn(slot_id=slots[0].id))
    lease = await s.applications.create_lease(OWNER, app.id)
    card = await s.applications.card(TENANT, app.id)
    assert card.status is ApplicationStatus.LEASE_CREATED and card.showing is not None
    assert card.can_view and card.can_book and card.can_cancel_showing
    moved = await s.applications.book(TENANT, app.id, ShowingIn(slot_id=slots[1].id))
    assert moved.showing is not None and moved.showing.slot_id == slots[1].id
    board = await s.applications.board(OWNER, pid)
    assert [len(x.booked) for x in board.slots] == [0, 1, 0]
    off = await s.applications.cancel_showing(OWNER, app.id)
    assert off.status is ApplicationStatus.LEASE_CREATED and off.showing is None

    offer = await s.applications.propose(TENANT, app.id, SlotIn(day=day, start=time(18, 0)))
    assert offer.proposed_at is not None
    assert len((await s.applications.board(OWNER, pid)).proposals) == 1
    await s.applications.accept_proposal(
        OWNER, app.id, ProposalAnswerIn(starts_at=offer.proposed_at)
    )
    clock.advance(timedelta(days=2, hours=5))  # за годину до огляду
    assert (await s.applications.showings_tick())["reminders"] == 2
    clock.advance(timedelta(hours=4))  # минув — «як пройшло» не питаємо
    assert (await s.applications.showings_tick())["checks"] == 0
    after = await s.applications.card(TENANT, app.id)
    assert after.showing is None and after.can_book
    await s.applications.propose(
        TENANT, app.id, SlotIn(day=day + timedelta(days=2), start=time(18, 0))
    )
    await s.leases.cancel(OWNER, lease.id)
    closed = await s.applications.card(TENANT, app.id)
    assert closed.proposed_at is None and not closed.can_view


async def test_pulse_grows_with_events(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    _, listing = await _listing(s, db)
    assert await s.notifications.pulse(OWNER) == 0
    app = await s.applications.apply(TENANT, listing, HELLO)
    first = await s.notifications.pulse(OWNER)
    assert first > 0 and await s.notifications.pulse(TENANT) == 0
    await s.applications.withdraw(TENANT, app.id)
    assert await s.notifications.pulse(OWNER) > first


def test_application_texts() -> None:
    render = make_renderer("https://example.test/app/")
    aid = uuid.uuid4()
    msg = render(
        PendingNotification(
            1,
            uuid.uuid4(),
            "application",
            {
                "application_id": str(aid),
                "event": "declined",
                "reason": "rented",
                "street": "вул. Тестова",
                "rooms": 2,
                "price": 15000,
            },
        )
    )
    assert msg is not None and "вже здали" in msg.text and "2-кімн." in msg.text
    assert f"app_{aid}" in (msg.buttons[0].web_app_url or "")
