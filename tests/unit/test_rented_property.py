"""Сторінка зданої квартири: «Найближче» й «Надходження» (ADR 0062). Лише вигадані дані."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest

from domovyk.container import Services
from domovyk.core.clock import FixedClock
from domovyk.core.errors import NotFound
from domovyk.core.tx import NullTxManager
from domovyk.domain.contracts import PartyRole
from domovyk.domain.leases import LeaseStatus, PayMethod
from domovyk.domain.overview import (
    DueFact,
    MeterFact,
    Upcoming,
    UpcomingFacts,
    UpcomingKind,
    upcoming,
)
from domovyk.domain.payments import (
    ChargeKind,
    ChargeStatus,
    PaymentStatus,
    YearIncome,
    income_years,
)
from domovyk.domain.properties import OwnershipStatus, PropertyKind
from domovyk.domain.utilities import MeterKind, Window, next_window
from domovyk.modules.leases.schemas import LeaseCreate, PayDetailsIn, TerminationIn
from domovyk.modules.overview.schemas import UpcomingOut
from domovyk.modules.payments.repository import NewCharge, NewPayment
from domovyk.modules.payments.schemas import CashIn, DecisionIn, PropertyIncome, UtilityChargeIn
from domovyk.modules.properties.schemas import AddressIn, PropertyCreate
from domovyk.modules.utilities.schemas import MeterIn
from tests.fakes import PRIVACY_V, TERMS_V, FakeDb, make_fake_services
from tests.fakes_payments import FakePaymentsRepository

OWNER, TENANT, STRANGER = 42, 43, 45
CARD = "4111 1111 1111 1111"  # тестовий номер (Luhn), не справжня картка
WATER, POWER, GAS = 1, 2, 3  # постачальники з tests/fakes_utilities.py
K = UpcomingKind


# ------------------------------------------------------- домен: «Надходження»


def _marks(y: YearIncome) -> str:
    return "".join({"rented": "R", "vacant": "v", "none": "."}[m.state] for m in y.months)


def test_income_years_with_gap_over_new_year() -> None:
    leases = [
        (date(2025, 11, 20), date(2026, 2, 28)),  # лише хвіст листопада — місяць уже зданий
        (date(2026, 5, 31), date(2027, 4, 30)),  # один день травня
    ]
    received = {date(2025, 12, 1): Decimal(100), date(2026, 2, 1): Decimal("50.50")}
    years = income_years(leases, received, date(2027, 1, 2))
    assert [y.year for y in years] == [2027, 2026, 2025]
    assert [_marks(y) for y in years] == ["R...........", "RRvvRRRRRRRR", "..........RR"]
    assert [(y.rented, y.vacant) for y in years] == [(1, 0), (10, 2), (2, 0)]
    assert [y.total for y in years] == [Decimal(0), Decimal("50.50"), Decimal(100)]


def test_income_february_and_termination() -> None:
    # Заїзд 29 лютого високосного року; розірвали 1 березня — березень іще зданий.
    (y,) = income_years([(date(2028, 2, 29), date(2028, 3, 1))], {}, date(2028, 5, 1))
    assert _marks(y) == ".RRvv......."
    assert (y.rented, y.vacant) == (2, 2)


def test_income_prepaid_month_is_not_counted_yet() -> None:
    lease = (date(2026, 12, 1), date(2027, 10, 31))
    paid = {date(2027, 1, 1): Decimal(10), date(2027, 2, 1): Decimal(10)}
    y = income_years([lease], paid, date(2027, 1, 31))[0]
    assert _marks(y) == "RR.........." and y.rented == 1 and y.total == 20


def test_income_without_started_leases() -> None:
    today = date(2027, 1, 2)
    assert income_years([], {}, today) == []
    assert income_years([(date(2027, 1, 3), date(2027, 12, 2))], {}, today) == []
    # Заїзд сьогодні — уже почалась; розірвана до заїзду — ніби й не було.
    assert len(income_years([(today, date(2027, 12, 2))], {}, today)) == 1
    assert income_years([(date(2026, 12, 20), date(2026, 12, 10))], {}, today) == []


# --------------------------------------------------------- домен: «Найближче»


def _facts(
    *dues: DueFact,
    status: LeaseStatus = LeaseStatus.ACTIVE,
    ends_on: date = date(2027, 10, 31),
    meters: tuple[MeterFact, ...] = (),
) -> UpcomingFacts:
    return UpcomingFacts(status, date(2026, 12, 1), ends_on, dues, meters)


def test_upcoming_takes_nearest_due_of_each_kind() -> None:
    today = date(2026, 12, 5)
    rows = upcoming(
        _facts(
            DueFact(K.RENT, date(2027, 1, 5), Decimal(3)),
            DueFact(K.RENT, today, Decimal(2)),  # день оплати — ще не прострочено
            DueFact(K.RENT, date(2026, 12, 4), Decimal(1)),
            DueFact(K.UTILITIES, date(2026, 12, 4), Decimal(1)),
            DueFact(K.DEPOSIT, today, Decimal(4)),
        ),
        today,
        2,
    )
    assert rows == [
        Upcoming(K.RENT, today, amount=Decimal(2)),
        Upcoming(K.DEPOSIT, today, amount=Decimal(4)),
        Upcoming(K.RENEWAL, date(2027, 8, 31)),
    ]


@pytest.mark.parametrize(
    ("status", "ends_on", "today", "row"),
    [
        # Два місяці до 30 квітня — кінець лютого.
        (
            LeaseStatus.ACTIVE,
            date(2027, 4, 30),
            date(2027, 2, 28),
            (K.RENEWAL, date(2027, 2, 28)),
        ),
        (
            LeaseStatus.ACTIVE,
            date(2027, 4, 30),
            date(2027, 3, 1),
            (K.LEASE_END, date(2027, 4, 30)),
        ),
        (LeaseStatus.ACTIVE, date(2027, 1, 31), date(2026, 11, 1), (K.RENEWAL, date(2026, 11, 30))),
        # Розривають — продовжувати нічого, хоч до кінця й далеко.
        (LeaseStatus.ENDING, date(2027, 9, 1), date(2027, 1, 2), (K.LEASE_END, date(2027, 9, 1))),
    ],
)
def test_upcoming_renewal_or_end(
    status: LeaseStatus, ends_on: date, today: date, row: tuple[UpcomingKind, date]
) -> None:
    (only,) = upcoming(_facts(status=status, ends_on=ends_on), today, 2)
    assert (only.kind, only.on) == row


def test_upcoming_only_for_live_lease() -> None:
    today = date(2027, 11, 1)
    assert upcoming(_facts(), today, 2) == []  # строк минув, нічна задача ще не закрила
    for status in (LeaseStatus.ENDED, LeaseStatus.CANCELLED, LeaseStatus.AWAITING_SIGNATURES):
        assert upcoming(_facts(status=status), date(2026, 12, 5), 2) == []


def test_upcoming_groups_meters() -> None:
    dec, jan = (date(2026, 12, 28), date(2027, 1, 3)), (date(2027, 1, 10), date(2027, 1, 29))
    rows = upcoming(
        _facts(
            ends_on=date(2027, 1, 31),
            status=LeaseStatus.ENDING,
            meters=(
                MeterFact(MeterKind.WATER_HOT, *jan, open=False, mine=False),
                MeterFact(MeterKind.WATER_COLD, *jan, open=False, mine=False),
                MeterFact(MeterKind.WATER_COLD, *jan, open=False, mine=False),  # другий стояк
                MeterFact(MeterKind.HEAT, *jan, open=False, mine=True),
                MeterFact(MeterKind.ELECTRICITY, *dec, open=True, mine=False),
                # Після виїзду орендар уже не подає.
                MeterFact(
                    MeterKind.GAS, date(2027, 2, 1), date(2027, 2, 5), open=False, mine=False
                ),
            ),
        ),
        date(2026, 12, 30),
        2,
    )
    assert [(r.kind, r.on, r.now, r.until, r.meter_kinds, r.mine) for r in rows] == [
        (K.METERS, dec[1], True, dec[1], (MeterKind.ELECTRICITY,), False),
        (K.METERS, jan[0], False, jan[1], (MeterKind.WATER_COLD, MeterKind.WATER_HOT), False),
        (K.METERS, jan[0], False, jan[1], (MeterKind.HEAT,), True),
        (K.LEASE_END, date(2027, 1, 31), False, None, (), False),
    ]


def test_next_window_over_new_year() -> None:
    rule = {"from_days_before_month_end": 2, "to_day_next_month": 3}
    now = Window(date(2026, 12, 29), date(2027, 1, 3))
    after = Window(date(2027, 1, 29), date(2027, 2, 3))
    assert next_window(rule, date(2027, 1, 2), submitted=False) == now
    assert next_window(rule, date(2027, 1, 2), submitted=True) == after
    assert next_window(rule, date(2027, 1, 4), submitted=False) == after
    assert next_window({}, date(2027, 1, 2), submitted=True) is None


# --------------------------------------------------------------- оточення


@pytest.fixture
def clock() -> FixedClock:
    return FixedClock(datetime(2026, 11, 6, 10, tzinfo=UTC))


@pytest.fixture
async def env(clock: FixedClock) -> tuple[Services, FakeDb, uuid.UUID]:
    s, db = make_fake_services(clock=clock)
    for tg, name in ((OWNER, "Ірина"), (TENANT, "Андрій"), (STRANGER, "Сусід")):
        await s.users.register(tg, name, terms_version=TERMS_V, privacy_version=PRIVACY_V)
        await s.users.add_phone(tg, f"+38067{tg:07d}")
    prop = await s.properties.create_property(
        OWNER,
        PropertyCreate(
            kind=PropertyKind.APARTMENT,
            address=AddressIn(street="вул. Тестова", house_number="7"),
            apartment="3",
            rooms=2,
        ),
    )
    db.prop.properties[prop.id].ownership = OwnershipStatus.VERIFIED
    return s, db, prop.id


async def _lease(
    s: Services,
    prop_id: uuid.UUID,
    start: date = date(2026, 12, 1),
    months: int = 11,
    *,
    deposit: int | None = None,
    active: bool = True,
) -> uuid.UUID:
    lease, invite = await s.leases.create_lease(
        OWNER,
        LeaseCreate(
            property_id=prop_id,
            start_date=start,
            months=months,
            rent_amount=18000,
            rent_due_day=5,
            deposit_amount=deposit,
            pay_method=PayMethod.CARD,
            pay_details=PayDetailsIn(card=CARD, recipient_name="Ірина Тестова"),
        ),
    )
    await s.leases.accept_invite(TENANT, invite.token)
    await s.leases.accept_terms(TENANT, lease.id)
    if active:
        async with NullTxManager().begin() as tx:
            await s.leases.activate(tx, lease.id)
    return lease.id


async def _pay(
    db: FakeDb,
    lease_id: uuid.UUID,
    period: date,
    amount: int,
    status: PaymentStatus = PaymentStatus.CONFIRMED,
    kind: ChargeKind = ChargeKind.RENT,
) -> None:
    repo = FakePaymentsRepository(db.payment)
    await repo.add_charge(
        NewCharge(
            lease_id, period, kind.value, Decimal(18000), "UAH", period, ChargeStatus.UPCOMING
        )
    )
    charge = next(
        c for c in await repo.charges(lease_id) if c.period_month == period and c.kind == kind.value
    )
    await repo.add_payment(
        NewPayment(
            charge_id=charge.id,
            payer_user_id=uuid.uuid4(),
            method=PayMethod.CASH,
            amount=Decimal(amount),
            paid_at=None,
            receipt_storage_key=None,
            receipt_filename=None,
            receipt_mime=None,
            receipt_sha256=None,
            mismatches=[],
            note=None,
            status=status,
        )
    )


def _states(income: PropertyIncome) -> dict[int, str]:
    return {
        y.year: "".join({"rented": "R", "vacant": "v", "none": "."}[m.state] for m in y.months)
        for y in income.years
    }


# ------------------------------------------------------- сервіс: «Надходження»


async def test_income_counts_only_received_rent(
    env: tuple[Services, FakeDb, uuid.UUID], clock: FixedClock
) -> None:
    s, db, prop_id = env
    assert (await s.payments.income(OWNER, prop_id)).years == []
    lease_id = await _lease(s, prop_id)
    dec, jan = date(2026, 12, 1), date(2027, 1, 1)
    await _pay(db, lease_id, dec, 10000)
    await _pay(db, lease_id, dec, 8000, PaymentStatus.AUTO_ACCEPTED)
    for status in (PaymentStatus.PENDING_LANDLORD, PaymentStatus.REJECTED, PaymentStatus.DISPUTED):
        await _pay(db, lease_id, dec, 500, status)
    await _pay(db, lease_id, dec, 18000, kind=ChargeKind.DEPOSIT)
    await _pay(db, lease_id, dec, 900, kind=ChargeKind.UTILITIES)
    await _pay(db, lease_id, jan, 18000)
    # Заїзд попереду — оренди ще не було, хоч за неї вже й платили.
    assert (await s.payments.income(OWNER, prop_id)).years == []

    # 31.12, 22:30 UTC — у Києві вже новий рік.
    clock.advance(datetime(2026, 12, 31, 22, 30, tzinfo=UTC) - clock.now())
    income = await s.payments.income(OWNER, prop_id)
    assert _states(income) == {2027: "R...........", 2026: "...........R"}
    assert [(y.total, y.rented, y.vacant) for y in income.years] == [
        (Decimal(18000), 1, 0),
        (Decimal(18000), 1, 0),
    ]
    assert income.years[1].months[11].amount == Decimal(18000)


async def test_income_is_for_owner_only(env: tuple[Services, FakeDb, uuid.UUID]) -> None:
    s, _, prop_id = env
    await _lease(s, prop_id)
    for who in (TENANT, STRANGER):
        with pytest.raises(NotFound):
            await s.payments.income(who, prop_id)


async def test_income_over_leases_with_gap_and_hidden(
    env: tuple[Services, FakeDb, uuid.UUID], clock: FixedClock
) -> None:
    s, db, prop_id = env
    first = await _lease(s, prop_id, deposit=18000)
    await _pay(db, first, date(2026, 12, 1), 18000)
    clock.advance(timedelta(days=30))  # 6.12
    await s.leases.request_termination(OWNER, first, TerminationIn(date=date(2027, 1, 10)))
    clock.advance(timedelta(days=40))  # 15.01
    assert await s.leases.finish_due() == 1
    ov = await s.overview.property(OWNER, prop_id)
    assert ov.last_ended_on == date(2027, 1, 10) and ov.upcoming == [] and ov.life is None
    await s.leases.hide(OWNER, first)

    # Скасована до активації — не оренда.
    cancelled = await _lease(s, prop_id, date(2027, 2, 1), active=False)
    await s.leases.cancel(OWNER, cancelled)
    await _lease(s, prop_id, date(2027, 4, 1))
    clock.advance(timedelta(days=90))  # 15.04
    income = await s.payments.income(OWNER, prop_id)
    assert _states(income) == {2027: "RvvR........", 2026: "...........R"}
    assert [y.total for y in income.years] == [Decimal(0), Decimal(18000)]
    # Прибраної зі списку немає і в рядку «Минулі оренди».
    assert (await s.overview.property(OWNER, prop_id)).last_ended_on is None


# --------------------------------------------------------- сервіс: «Найближче»


async def _upcoming(s: Services, prop_id: uuid.UUID) -> list[UpcomingOut]:
    return (await s.overview.property(OWNER, prop_id)).upcoming


async def test_upcoming_follows_rent(
    env: tuple[Services, FakeDb, uuid.UUID], clock: FixedClock
) -> None:
    s, _, prop_id = env
    assert await _upcoming(s, prop_id) == []
    lease_id = await _lease(s, prop_id, deposit=9000, active=False)
    assert await _upcoming(s, prop_id) == []  # договір ще підписують
    async with NullTxManager().begin() as tx:
        await s.leases.activate(tx, lease_id)
    # Ще не нараховано — з графіка договору.
    rent, renewal = await _upcoming(s, prop_id)
    assert (rent.kind, rent.on, rent.amount) == (K.RENT, date(2026, 12, 5), Decimal(18000))
    assert (renewal.kind, renewal.on) == (K.RENEWAL, date(2027, 8, 31))

    clock.advance(timedelta(days=22))  # 28.11
    await s.payments.run_daily()
    deposit, rent, _ = await _upcoming(s, prop_id)
    assert (deposit.kind, deposit.on, deposit.amount) == (K.DEPOSIT, date(2026, 12, 1), 9000)

    charge_id = next(
        c.id for c in (await s.payments.overview(OWNER, lease_id)).charges if c.kind == "rent"
    )
    # Підтверджена частина зменшує суму; повідомлена решта — уже не «попереду».
    await s.payments.mark_received(OWNER, charge_id, CashIn(amount=Decimal(8000)))
    rent = next(x for x in await _upcoming(s, prop_id) if x.kind is K.RENT)
    assert (rent.on, rent.amount) == (date(2026, 12, 5), Decimal(10000))
    view = await s.payments.report_cash(TENANT, charge_id, CashIn(amount=Decimal(4000)))
    rent = next(x for x in await _upcoming(s, prop_id) if x.kind is K.RENT)
    assert rent.on == date(2026, 12, 5)  # повідомили не про все
    await s.payments.report_cash(TENANT, charge_id, CashIn(amount=Decimal(6000)))
    rent = next(x for x in await _upcoming(s, prop_id) if x.kind is K.RENT)
    assert rent.on == date(2027, 1, 5)
    # Власник: «Не отримав» — плата знову попереду.
    part = next(
        p for c in view.charges for p in c.payments if p.status is PaymentStatus.PENDING_LANDLORD
    )
    await s.payments.decide(OWNER, part.id, DecisionIn(accept=False, reason="Не бачу"))
    rent = next(x for x in await _upcoming(s, prop_id) if x.kind is K.RENT)
    assert rent.on == date(2026, 12, 5)

    clock.advance(timedelta(days=8))  # 6.12 — прострочене каже рядок орендаря
    await s.payments.add_utility_charge(
        OWNER,
        lease_id,
        UtilityChargeIn(
            period_month=date(2026, 11, 1), amount=Decimal(1200), due_date=date(2026, 12, 20)
        ),
    )
    utilities, rent, _ = await _upcoming(s, prop_id)
    assert (utilities.kind, utilities.amount) == (K.UTILITIES, Decimal(1200))
    assert (rent.kind, rent.on) == (K.RENT, date(2027, 1, 5))


async def test_upcoming_of_ending_lease(
    env: tuple[Services, FakeDb, uuid.UUID], clock: FixedClock
) -> None:
    s, _, prop_id = env
    lease_id = await _lease(s, prop_id)
    clock.advance(timedelta(days=40))  # 16.12
    await s.leases.request_termination(OWNER, lease_id, TerminationIn(date=date(2027, 1, 31)))
    rent, end = await _upcoming(s, prop_id)
    assert (rent.kind, rent.on) == (K.RENT, date(2027, 1, 5))
    assert (end.kind, end.on) == (K.LEASE_END, date(2027, 1, 31))
    clock.advance(timedelta(days=25))  # 10.01 — останню плату вже минули
    assert [x.kind for x in await _upcoming(s, prop_id)] == [K.LEASE_END]


async def test_upcoming_meters(env: tuple[Services, FakeDb, uuid.UUID], clock: FixedClock) -> None:
    s, _, prop_id = env
    lease_id = await _lease(s, prop_id)
    for kind, provider, submits in (
        (MeterKind.ELECTRICITY, POWER, PartyRole.TENANT),
        (MeterKind.WATER_COLD, WATER, PartyRole.LANDLORD),
        (MeterKind.GAS, GAS, PartyRole.TENANT),
        (MeterKind.HEAT, None, PartyRole.TENANT),  # без постачальника вікна немає
    ):
        view = await s.utilities.add_meter(
            OWNER,
            prop_id,
            MeterIn(kind=kind, provider_id=provider, submits=submits, initial_value=Decimal(1)),
        )
    by_kind = {m.kind: m.id for m in view.meters}
    await s.utilities.remove_meter(OWNER, by_kind[MeterKind.GAS])
    clock.advance(datetime(2026, 12, 31, 22, 30, tzinfo=UTC) - clock.now())  # у Києві 1.01

    power, water = (x for x in await _upcoming(s, prop_id) if x.kind is K.METERS)
    assert (power.on, power.now, power.until) == (date(2027, 1, 3), True, date(2027, 1, 3))
    assert power.meter_kinds == [MeterKind.ELECTRICITY] and not power.mine
    assert (water.on, water.now, water.until) == (date(2027, 1, 10), False, date(2027, 1, 29))
    assert water.meter_kinds == [MeterKind.WATER_COLD] and water.mine

    # Показник подано — далі наступне вікно.
    await s.utilities.submit_reading(TENANT, by_kind[MeterKind.ELECTRICITY], "120")
    meters = {m.kind: m for m in (await s.utilities.for_lease(TENANT, lease_id)).meters}
    ahead = meters[MeterKind.ELECTRICITY].upcoming
    assert ahead is not None and (ahead.start, ahead.open) == (date(2027, 1, 29), False)
    assert meters[MeterKind.HEAT].upcoming is None
    rows = [x for x in await _upcoming(s, prop_id) if x.kind is K.METERS]
    assert [(x.on, x.now) for x in rows] == [
        (date(2027, 1, 10), False),
        (date(2027, 1, 29), False),
    ]
