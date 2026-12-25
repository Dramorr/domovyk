"""Умови оренди квартири й запрошення від квартири (ADR 0027). Лише вигадані дані."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest

from domovyk.container import Services
from domovyk.core.clock import FixedClock
from domovyk.core.errors import (
    Conflict,
    InvalidInput,
    InviteInvalid,
    NotFound,
    OwnershipNotVerified,
    PermissionDenied,
)
from domovyk.domain.leases import LeaseStatus, PayMethod
from domovyk.domain.properties import OwnershipStatus, PropertyKind
from domovyk.modules.leases.schemas import (
    LeaseCreate,
    LeaseTerms,
    PayDetailsIn,
    RentOfferIn,
)
from domovyk.modules.properties.schemas import AddressIn, PropertyCreate, PropertyDetails
from tests.fakes import PRIVACY_V, TERMS_V, FakeDb, make_fake_services

OWNER, TENANT, STRANGER = 52, 53, 54
CARD = "4111 1111 1111 1111"  # тестовий номер (проходить Luhn), не справжня картка
IBAN = "UA213223130000026007233566001"  # приклад IBAN з документації, вигаданий


@pytest.fixture
def clock() -> FixedClock:
    return FixedClock(datetime(2026, 12, 15, 10, tzinfo=UTC))


@pytest.fixture
async def env(clock: FixedClock) -> tuple[Services, FakeDb]:
    s, db = make_fake_services(clock=clock)
    for tg, name in ((OWNER, "Ірина"), (TENANT, "Андрій"), (STRANGER, "Іван")):
        await s.users.register(tg, name, terms_version=TERMS_V, privacy_version=PRIVACY_V)
        await s.users.add_phone(tg, f"+38067{tg:07d}")
    return s, db


async def _flat(s: Services, db: FakeDb, *, verified: bool = True, apt: str = "3") -> uuid.UUID:
    prop = await s.properties.create_property(
        OWNER,
        PropertyCreate(
            kind=PropertyKind.APARTMENT,
            address=AddressIn(street="вул. Тестова", house_number="7"),
            apartment=apt,
            rooms=2,
            area=Decimal("50"),
        ),
    )
    if verified:
        db.prop.properties[prop.id].ownership = OwnershipStatus.VERIFIED
    return prop.id


def _secret(db: FakeDb, enc: str | None) -> dict[str, str]:
    """Реквізити перешифровуються при кожному збереженні — порівнюємо вміст, не шифротекст."""
    return json.loads(db.cipher.decrypt(enc)) if enc else {}


def _offer(**kw: object) -> RentOfferIn:
    data: dict[str, object] = {
        "min_months": 11,
        "rent_amount": 16000,
        "deposit_amount": 16000,
        "pay_method": PayMethod.CARD,
        "pay_details": PayDetailsIn(card=CARD, recipient_name="Ірина Коваль"),
        "terms": LeaseTerms(utilities_payer="included"),
    }
    data.update(kw)
    return RentOfferIn.model_validate(data)


# ------------------------------------------------------------- умови квартири


async def test_offer_saved_masked_and_encrypted(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    pid = await _flat(s, db, verified=False)  # умови можна задати й до перевірки власності
    assert await s.leases.rent_offer(OWNER, pid) is None
    out = await s.leases.save_rent_offer(OWNER, pid, _offer())
    assert (out.rent_amount, out.min_months, out.pay.masked) == (16000, 11, "**** 1111")
    stored = db.lease.offers[pid]
    assert "4111" not in json.dumps(stored.pay_details)
    assert stored.pay_details_enc is not None
    assert json.loads(db.cipher.decrypt(stored.pay_details_enc))["card"] == "4111111111111111"
    with pytest.raises(NotFound):  # чужа квартира
        await s.leases.rent_offer(STRANGER, pid)


async def test_offer_keeps_pay_details_when_not_resent(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    pid = await _flat(s, db)
    await s.leases.save_rent_offer(OWNER, pid, _offer())
    before = _secret(db, db.lease.offers[pid].pay_details_enc)
    out = await s.leases.save_rent_offer(OWNER, pid, _offer(rent_amount=17000, pay_details=None))
    assert out.rent_amount == 17000 and out.pay.masked == "**** 1111"
    assert _secret(db, db.lease.offers[pid].pay_details_enc) == before
    # Інший спосіб оплати — реквізити потрібні заново.
    with pytest.raises(InvalidInput):
        await s.leases.save_rent_offer(
            OWNER, pid, _offer(pay_method=PayMethod.IBAN, pay_details=None)
        )
    iban = PayDetailsIn(iban=IBAN, recipient_name="Ірина Коваль")
    out = await s.leases.save_rent_offer(
        OWNER, pid, _offer(pay_method=PayMethod.IBAN, pay_details=iban)
    )
    assert out.pay.masked == "UA** **** 6001"


async def test_offer_validation(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    pid = await _flat(s, db)
    with pytest.raises(InvalidInput):
        await s.leases.save_rent_offer(OWNER, pid, _offer(rent_amount=0))
    with pytest.raises(ValueError):  # правило 6: понад 35 місяців — ні
        _offer(min_months=36)
    with pytest.raises(ValueError):  # хоч один спосіб оплати
        _offer(pay_method=None, pay_methods=[])
    # Мінімальний строк «не визначено» — можна.
    assert (await s.leases.save_rent_offer(OWNER, pid, _offer(min_months=None))).min_months is None


# ------------------------------------------------------- запрошення від квартири


async def test_invite_needs_ownership_and_offer(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    pid = await _flat(s, db, verified=False)
    await s.leases.save_rent_offer(OWNER, pid, _offer())
    with pytest.raises(OwnershipNotVerified):
        await s.leases.new_property_invite(OWNER, pid)
    other = await _flat(s, db, apt="4")
    with pytest.raises(Conflict) as exc:
        await s.leases.new_property_invite(OWNER, other)
    assert exc.value.details["field"] == "rent_offer"


async def test_invite_does_not_create_lease(env: tuple[Services, FakeDb]) -> None:
    """Поки ніхто не прийняв — оренди немає, квартира вільна."""
    s, db = env
    pid = await _flat(s, db)
    await s.leases.save_rent_offer(OWNER, pid, _offer())
    invite = await s.leases.new_property_invite(OWNER, pid)
    assert invite.expires_at == datetime(2026, 12, 22, 10, tzinfo=UTC)
    assert db.lease.leases == {}
    assert invite.token not in {i.token_hash for i in db.lease.invites}  # у базі лише хеш
    offer = await s.leases.rent_offer(OWNER, pid)
    assert offer is not None and offer.invite_expires_at == invite.expires_at


async def test_new_invite_revokes_previous(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    pid = await _flat(s, db)
    await s.leases.save_rent_offer(OWNER, pid, _offer())
    first = await s.leases.new_property_invite(OWNER, pid)
    second = await s.leases.new_property_invite(OWNER, pid)
    assert (await s.leases.preview_invite(TENANT, first.token)).reason == "revoked"
    assert (await s.leases.preview_invite(TENANT, second.token)).valid
    await s.leases.revoke_property_invite(OWNER, pid)
    assert (await s.leases.preview_invite(TENANT, second.token)).reason == "revoked"


async def test_preview_shows_offer(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    pid = await _flat(s, db)
    later = date(2027, 1, 1)
    await s.leases.save_rent_offer(OWNER, pid, _offer(available_from=later))
    invite = await s.leases.new_property_invite(OWNER, pid)
    p = await s.leases.preview_invite(TENANT, invite.token)
    assert p.valid and p.lease_id is None and p.property_id == pid
    # Строк — мінімальний (11 ≥ типових 6), день оплати — день початку.
    assert (p.rent_amount, p.months, p.deposit_amount, p.rent_due_day) == (16000, 11, 16000, 1)
    assert p.start_date == later and p.end_date == date(2027, 11, 30)
    assert p.terms is not None and p.terms.utilities_payer == "included"
    assert (await s.leases.preview_invite(OWNER, invite.token)).reason == "own_lease"


async def test_accept_creates_lease_from_snapshot(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    pid = await _flat(s, db)
    await s.leases.save_rent_offer(OWNER, pid, _offer())
    invite = await s.leases.new_property_invite(OWNER, pid)
    with pytest.raises(InviteInvalid):
        await s.leases.accept_invite(OWNER, invite.token)

    lease = await s.leases.accept_invite(TENANT, f"inv_{invite.token}")
    assert lease.status is LeaseStatus.AWAITING_TENANT and lease.my_role == "responsible"
    assert lease.start_date == date(2026, 12, 15) and lease.months_total == 11
    assert (lease.rent_amount, lease.deposit_amount, lease.pay.masked) == (
        16000,
        16000,
        "**** 1111",
    )
    assert lease.agreement.landlord == "agreed" and lease.agreement.tenant == "none"
    stored = db.lease.leases[lease.id]
    assert stored.pay_details_enc == db.lease.offers[pid].pay_details_enc
    with pytest.raises(InviteInvalid):  # одноразове
        await s.leases.accept_invite(STRANGER, invite.token)

    # Нові умови квартири не чіпають уже створену оренду — це знімок.
    await s.leases.save_rent_offer(OWNER, pid, _offer(rent_amount=20000, pay_details=None))
    assert db.lease.leases[lease.id].rent_amount == 16000
    # На квартирі вже оренда — нове посилання не дати.
    with pytest.raises(Conflict):
        await s.leases.new_property_invite(OWNER, pid)


async def test_lease_by_other_way_revokes_property_invite(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    pid = await _flat(s, db)
    await s.leases.save_rent_offer(OWNER, pid, _offer())
    invite = await s.leases.new_property_invite(OWNER, pid)
    await s.leases.create_lease(
        OWNER,
        LeaseCreate(
            property_id=pid,
            start_date=date(2027, 1, 1),
            months=11,
            rent_amount=15000,
            rent_due_day=5,
            pay_method=PayMethod.CASH,
        ),
    )
    assert (await s.leases.preview_invite(TENANT, invite.token)).reason == "revoked"


async def test_lease_conditions_saved_as_offer(env: tuple[Services, FakeDb]) -> None:
    """«Зберегти ці умови для наступних орендарів?» — так."""
    s, db = env
    pid = await _flat(s, db)
    await s.leases.save_rent_offer(OWNER, pid, _offer(available_from=date(2027, 1, 1)))
    invite = await s.leases.new_property_invite(OWNER, pid)
    lease = await s.leases.accept_invite(TENANT, invite.token)
    await s.leases.update_conditions(
        OWNER,
        lease.id,
        LeaseCreate(
            property_id=pid,
            start_date=date(2027, 1, 1),
            months=12,
            rent_amount=15500,
            rent_due_day=10,
            pay_method=PayMethod.CASH,
            terms=LeaseTerms(pets="cats"),  # type: ignore[arg-type]
        ),
    )
    with pytest.raises(PermissionDenied):  # орендар умови квартири не змінює
        await s.leases.save_lease_as_offer(TENANT, lease.id)
    out = await s.leases.save_lease_as_offer(OWNER, lease.id)
    assert out.rent_amount == 15500
    assert out.min_months == 11  # мінімальний строк — про квартиру, з оренди не береться
    assert out.pay.method is PayMethod.CASH
    assert out.available_from == date(2027, 1, 1)  # «вільна з» лишається з умов квартири
    # «Лише котів» квартирам більше не пропонуємо, а сама оренда лишається як була (ADR 0042).
    assert out.terms.pets == "small_dogs"
    assert (await s.properties.get_mine(OWNER, pid)).details.pets == "small_dogs"
    assert db.lease.leases[lease.id].terms["pets"] == "cats"


# ------------------------------------------------------------------ оголошення


async def test_listing_takes_terms_from_offer(
    env: tuple[Services, FakeDb], clock: FixedClock
) -> None:
    s, db = env
    pid = await _flat(s, db)
    state = await s.listings.state(OWNER, pid)
    assert not state.readiness.terms_ok and not state.readiness.ready
    with pytest.raises(Conflict) as exc:
        await s.listings.save(OWNER, pid)
    assert exc.value.details["field"] == "rent_offer"

    await s.leases.save_rent_offer(OWNER, pid, _offer(available_from=date(2027, 1, 1)))
    state = await s.listings.save(OWNER, pid)
    listing = state.listing
    assert listing is not None and state.readiness.terms_ok
    assert (listing.price_amount, listing.deposit_amount, listing.min_term_months) == (
        16000,
        16000,
        11,
    )
    assert listing.utilities_included and listing.available_from == date(2027, 1, 1)

    # Змінились умови квартири — чернетка оголошення бере нові.
    clock.advance(timedelta(minutes=1))
    await s.leases.save_rent_offer(
        OWNER, pid, _offer(rent_amount=17500, pay_details=None, terms=LeaseTerms())
    )
    fresh = (await s.listings.state(OWNER, pid)).listing
    assert fresh is not None and fresh.price_amount == 17500 and not fresh.utilities_included


async def test_new_lease_reuses_offer_pay_details(env: tuple[Services, FakeDb]) -> None:
    """Нова оренда без реквізитів — беруться збережені з умов квартири (той самий спосіб)."""
    s, db = env
    pid = await _flat(s, db)
    await s.leases.save_rent_offer(OWNER, pid, _offer())
    lease, _ = await s.leases.create_lease(
        OWNER,
        LeaseCreate(
            property_id=pid,
            start_date=date(2027, 1, 1),
            months=11,
            rent_amount=16000,
            rent_due_day=5,
            pay_method=PayMethod.CARD,
        ),
    )
    assert lease.pay.masked == "**** 1111"
    assert _secret(db, db.lease.leases[lease.id].pay_details_enc) == _secret(
        db, db.lease.offers[pid].pay_details_enc
    )


async def test_invite_term_and_due_day_defaults(env: tuple[Services, FakeDb]) -> None:
    """Мінімальний не визначено — 6 міс; день оплати — день початку оренди (ADR 0028)."""
    s, db = env
    pid = await _flat(s, db)
    await s.leases.save_rent_offer(OWNER, pid, _offer(min_months=None))
    invite = await s.leases.new_property_invite(OWNER, pid)
    lease = await s.leases.accept_invite(TENANT, invite.token)
    assert lease.months_total == 6 and lease.rent_due_day == 15
    assert lease.end_date == date(2027, 6, 14)


async def test_several_pay_methods(env: tuple[Services, FakeDb]) -> None:
    """Картка й готівка, потім ще IBAN без повторного вводу картки (ADR 0028)."""
    s, db = env
    pid = await _flat(s, db)
    out = await s.leases.save_rent_offer(
        OWNER, pid, _offer(pay_method=None, pay_methods=[PayMethod.CASH, PayMethod.CARD])
    )
    assert out.pay.method is PayMethod.CARD  # основний — безготівковий
    assert out.pay.methods == [PayMethod.CARD, PayMethod.CASH]
    assert out.pay.masks == {"card": "**** 1111"}
    out = await s.leases.save_rent_offer(
        OWNER,
        pid,
        _offer(
            pay_method=None,
            pay_methods=[PayMethod.CARD, PayMethod.IBAN],
            pay_details=PayDetailsIn(iban=IBAN),
        ),
    )
    assert out.pay.masks == {"card": "**** 1111", "iban": "UA** **** 6001"}
    secret = json.loads(db.cipher.decrypt(db.lease.offers[pid].pay_details_enc or ""))
    assert secret["card"] == "4111111111111111" and secret["iban"] == IBAN
    # Прибрали картку — її номер більше не зберігається.
    out = await s.leases.save_rent_offer(
        OWNER, pid, _offer(pay_method=PayMethod.IBAN, pay_details=None)
    )
    secret = json.loads(db.cipher.decrypt(db.lease.offers[pid].pay_details_enc or ""))
    assert "card" not in secret and out.pay.methods == [PayMethod.IBAN]
    # Рахунок ФОП — окремий спосіб зі своїм IBAN.
    with pytest.raises(InvalidInput) as err:
        await s.leases.save_rent_offer(
            OWNER, pid, _offer(pay_method=PayMethod.FOP, pay_details=None)
        )
    assert err.value.details["field"] == "fop_iban"
    out = await s.leases.save_rent_offer(
        OWNER,
        pid,
        _offer(pay_method=PayMethod.FOP, pay_details=PayDetailsIn(fop_iban=IBAN)),
    )
    secret = json.loads(db.cipher.decrypt(db.lease.offers[pid].pay_details_enc or ""))
    assert out.pay.masks == {"fop": "UA** **** 6001"}
    assert secret["fop_iban"] == IBAN and "iban" not in secret
    # Лише готівка — жодних реквізитів.
    out = await s.leases.save_rent_offer(
        OWNER, pid, _offer(pay_method=PayMethod.CASH, pay_details=None)
    )
    assert db.lease.offers[pid].pay_details_enc is None and out.pay.masks == {}


# ---------------------------------------------------- правила проживання (ADR 0033)


async def test_offer_rules_land_on_the_property(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    pid = await _flat(s, db)
    terms = LeaseTerms(pets="small_dogs", residence_registration=True)  # type: ignore[arg-type]
    assert terms.pets_allowed
    out = await s.leases.save_rent_offer(
        OWNER, pid, _offer(terms=terms, children="yes", max_occupants=3)
    )
    assert out.terms.pets == "small_dogs"
    d = (await s.properties.get_mine(OWNER, pid)).details
    assert (d.pets, d.children, d.max_occupants) == ("small_dogs", "yes", 3)
    assert d.residence_registration is True
    # Анкета правил не затирає, навіть якщо прийшла зі старими.
    await s.properties.update_profile(OWNER, pid, PropertyDetails(heating="central", pets="no"))  # type: ignore[arg-type]
    d = (await s.properties.get_mine(OWNER, pid)).details
    assert (d.heating, d.pets, d.max_occupants) == ("central", "small_dogs", 3)
    # Не передали — лишається; передали порожнє — стирається.
    await s.leases.save_rent_offer(OWNER, pid, _offer(pay_details=None, max_occupants=None))
    d = (await s.properties.get_mine(OWNER, pid)).details
    assert (d.pets, d.children, d.max_occupants) == ("small_dogs", "yes", None)
