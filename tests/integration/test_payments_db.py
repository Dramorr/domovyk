"""Модуль payments на справжньому Postgres: нарахування без дублів, оплати, обмеження."""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from domovyk.container import Services
from domovyk.core.clock import FixedClock
from domovyk.core.errors import Conflict, NotFound
from domovyk.domain.payments import ChargeStatus
from domovyk.modules.payments.schemas import CashIn, DecisionIn
from tests.integration.test_leases_db import OWNER, TENANT, _setup

pytestmark = pytest.mark.integration


async def test_payments_cycle_db(
    services: Services, engine: AsyncEngine, it_clock: FixedClock
) -> None:
    s = services
    data = await _setup(s, engine)  # старт 1.12.2026, день оплати 1, без депозиту
    lease, invite = await s.leases.create_lease(OWNER, data)
    await s.leases.accept_invite(TENANT, invite.token)
    await s.leases.accept_terms(TENANT, lease.id)
    async with engine.begin() as conn:
        await conn.execute(text("UPDATE leases SET status='active' WHERE id=:i"), {"i": lease.id})

    it_clock.advance(timedelta(days=21))  # 26.11 — за 5 днів до 1.12
    await s.payments.run_daily()
    await s.payments.run_daily()  # без дублів (UNIQUE lease, period, kind)
    view = await s.payments.overview(TENANT, lease.id)
    assert len(view.charges) == 1
    charge = view.charges[0]
    assert charge.amount == Decimal("15000.00")

    await s.payments.report_receipt(TENANT, charge.id, Decimal("15000"), "kv.pdf", b"%PDF-1.4 x")
    with pytest.raises(Conflict):
        await s.payments.report_receipt(TENANT, charge.id, Decimal("1"), "kv.pdf", b"%PDF-1.4 x")
    view = await s.payments.overview(OWNER, lease.id)
    payment = view.charges[0].payments[0]
    view = await s.payments.decide(OWNER, payment.id, DecisionIn(accept=True))
    assert view.charges[0].status is ChargeStatus.PAID
    with pytest.raises(Conflict):
        await s.payments.report_cash(TENANT, charge.id, CashIn(amount=Decimal("1")))

    async with engine.connect() as conn:
        with pytest.raises(IntegrityError):  # готівка — так, переказ без квитанції — ні
            await conn.execute(
                text(
                    "INSERT INTO payments (charge_id, payer_user_id, method, amount, status) "
                    "SELECT charge_id, payer_user_id, 'card', 1, 'pending_landlord' "
                    "FROM payments LIMIT 1"
                )
            )
        await conn.rollback()
        with pytest.raises(IntegrityError):  # період — лише перше число місяця
            await conn.execute(
                text("UPDATE rent_charges SET period_month = '2026-12-05' WHERE id=:i"),
                {"i": charge.id},
            )


async def test_receipt_auto_accept_db(
    services: Services, engine: AsyncEngine, it_clock: FixedClock
) -> None:
    """FR-PAY-3 на справжній БД: розпізнана квитанція, унікальний номер, автопідтвердження."""
    from domovyk.domain.payments import PaymentStatus
    from tests.receipt_fixtures import monobank_pdf, signed

    s = services
    data = await _setup(s, engine)
    lease, invite = await s.leases.create_lease(OWNER, data)
    await s.leases.accept_invite(TENANT, invite.token)
    await s.leases.accept_terms(TENANT, lease.id)
    async with engine.begin() as conn:
        await conn.execute(text("UPDATE leases SET status='active' WHERE id=:i"), {"i": lease.id})
    it_clock.advance(timedelta(days=21))
    await s.payments.run_daily()
    charge = (await s.payments.overview(TENANT, lease.id)).charges[0]

    receipt = monobank_pdf(amount="15000.00", when="25.11.2026 10:00", recipient_name="Тарас Ш.")
    await s.payments.report_receipt(TENANT, charge.id, Decimal("1"), "r.pdf", signed(receipt))
    payment = (await s.payments.overview(OWNER, lease.id)).charges[0].payments[0]
    assert payment.status is PaymentStatus.AUTO_ACCEPTED
    with pytest.raises(Conflict):  # той самий номер квитанції в іншому файлі
        await s.payments.report_receipt(TENANT, charge.id, Decimal("1"), "r.pdf", receipt)

    it_clock.advance(timedelta(days=8))  # вікно оскарження — 7 днів (ADR 0028)
    assert await s.payments.confirm_expired() == 1
    view = await s.payments.overview(OWNER, lease.id)
    assert view.charges[0].status is ChargeStatus.PAID
    async with engine.connect() as conn:
        with pytest.raises(IntegrityError):  # номер операції унікальний і на рівні БД
            await conn.execute(
                text(
                    "INSERT INTO payments (charge_id, payer_user_id, method, amount, status, "
                    "receipt_storage_key, bank_reference) SELECT charge_id, payer_user_id, "
                    "'card', 1, 'pending_landlord', 'x', bank_reference FROM payments LIMIT 1"
                )
            )


async def test_income_db(services: Services, engine: AsyncEngine, it_clock: FixedClock) -> None:
    """ADR 0062: сума отриманого за місяцями; прибрана зі списку оренда теж рахується."""
    s = services
    data = await _setup(s, engine)
    lease, invite = await s.leases.create_lease(OWNER, data)
    await s.leases.accept_invite(TENANT, invite.token)
    await s.leases.accept_terms(TENANT, lease.id)
    async with engine.begin() as conn:
        await conn.execute(text("UPDATE leases SET status='active' WHERE id=:i"), {"i": lease.id})
        for month, kind in (
            (date(2026, 12, 1), "rent"),
            (date(2027, 1, 1), "rent"),
            (date(2026, 12, 1), "deposit"),
        ):
            await conn.execute(
                text(
                    "INSERT INTO rent_charges (lease_id, period_month, kind, amount, due_date) "
                    "VALUES (:l, :m, :k, 15000, :m)"
                ),
                {"l": lease.id, "k": kind, "m": month},
            )
        for status in ("confirmed", "auto_accepted", "pending_landlord", "rejected"):
            await conn.execute(
                text(
                    "INSERT INTO payments (charge_id, payer_user_id, method, amount, status) "
                    "SELECT c.id, l.landlord_user_id, 'cash', 5000.50, :s "
                    "FROM rent_charges c JOIN leases l ON l.id = c.lease_id "
                    "WHERE c.period_month = DATE '2026-12-01'"
                ),
                {"s": status},
            )
        await conn.execute(
            text(
                "UPDATE leases SET status='ended', ended_at=now(), "
                "termination_date=DATE '2026-12-31' WHERE id=:i"
            ),
            {"i": lease.id},
        )
    it_clock.advance(timedelta(days=90))  # 3.02.2027
    ov = await s.overview.property(OWNER, lease.property_id)
    assert ov.last_ended_on == date(2026, 12, 31)
    await s.leases.hide(OWNER, lease.id)
    now, before = (await s.payments.income(OWNER, lease.property_id)).years
    assert (before.year, before.total, before.rented) == (2026, Decimal("10001.00"), 1)
    assert before.months[11].amount == Decimal("10001.00")
    assert (now.year, now.total, now.rented, now.vacant) == (2027, Decimal(0), 0, 2)
    with pytest.raises(NotFound):
        await s.payments.income(TENANT, lease.property_id)
