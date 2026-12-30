"""Розбір довідки про власність і підказки модератору (FR-PRP-4, ADR 0055)."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal

import pytest

from domovyk.adapters.ownership.base import Registry
from domovyk.adapters.ownership.drrp import DrrpExtractReader
from domovyk.core.clock import FixedClock
from domovyk.core.errors import NotStaff
from domovyk.domain.ownership import OwnershipFlag, address_matches, is_co_owned
from domovyk.domain.properties import PropertyKind
from domovyk.modules.properties.schemas import AddressIn, OwnershipReading, PropertyCreate
from tests.fakes import ADMIN_TG, PRIVACY_V, TERMS_V, make_fake_services, named
from tests.fakes_properties import PDF
from tests.ownership_fixtures import FakeOwner, ownership_pdf

IRYNA = FakeOwner("Тестова Ірина Вигаданівна", "1/2", with_passport=True)
ANDRII = FakeOwner("Зразковий Андрій Тестович", "1/2")
OWNER_TG = 42

# ------------------------------------------------------------------ адаптер


async def test_reads_single_owner_flat() -> None:
    x = await DrrpExtractReader().read(ownership_pdf())
    assert x is not None and x.complete and not x.by_person
    assert x.number == "000000001"
    assert x.formed_at == datetime(2026, 12, 4, 19, 4, 11, tzinfo=UTC)
    assert (x.encumbered, x.mortgaged) == (False, False)
    [flat] = x.objects
    assert (flat.registry, flat.kind, flat.common) == (Registry.CURRENT, "квартира", False)
    assert flat.address == "Львівська обл., м. Львів, вулиця Тестова, будинок 3, квартира 12"
    assert [(o.name, o.share) for o in flat.owners] == [("Тестова Ірина Вигаданівна", "1/1")]
    assert x.unknown_labels == ()


async def test_co_owners_keep_their_shares_and_no_private_data() -> None:
    x = await DrrpExtractReader().read(ownership_pdf(owners=(IRYNA, ANDRII)))
    assert x is not None
    [flat] = x.objects
    assert flat.common
    assert [(o.name, o.share) for o in flat.owners] == [(IRYNA.name, "1/2"), (ANDRII.name, "1/2")]
    # РНОКПП, паспорт і адреса проживання далі адаптера не йдуть (правило 7).
    assert "0000000000" not in repr(x.objects)
    assert "ТТ000000" not in repr(x) and "Інша" not in repr(x)


@pytest.mark.parametrize("count", [3, 4, 5, 6, 7, 8])
async def test_owners_survive_page_breaks(count: int) -> None:
    last = ("Вигаданівна", "Зразківна")
    owners = tuple(
        FakeOwner(f"Тестова Ірина {last[i % 2]}", f"1/{count}", with_passport=True)
        for i in range(count)
    )
    x = await DrrpExtractReader().read(ownership_pdf(owners=owners))
    assert x is not None and x.complete
    assert [o.name for o in x.objects[0].owners] == [o.name for o in owners]


async def test_old_registry() -> None:
    no_code = FakeOwner(ANDRII.name, "1/2", tax_id=None)
    x = await DrrpExtractReader().read(ownership_pdf(old_registry=True, owners=(IRYNA, no_code)))
    assert x is not None and x.complete
    [flat] = x.objects
    assert (flat.registry, flat.kind) == (Registry.OLD, "квартира")
    assert flat.address is not None and flat.address.endswith("будинок 3, квартира 12")
    assert [(o.name, o.share) for o in flat.owners] == [(IRYNA.name, "1/2"), (ANDRII.name, "1/2")]
    assert x.encumbered is False


async def test_arrest_is_seen() -> None:
    x = await DrrpExtractReader().read(ownership_pdf(arrested=True))
    assert x is not None and x.encumbered is True and x.mortgaged is False
    assert len(x.objects) == 1


async def test_extract_by_person_does_not_claim_there_are_no_arrests() -> None:
    x = await DrrpExtractReader().read(ownership_pdf(by_object=False))
    assert x is not None and x.by_person
    assert (x.encumbered, x.mortgaged) == (None, None)


async def test_other_files_are_not_recognized() -> None:
    from weasyprint import HTML

    letter = bytes(HTML(string="<p>Довіреність. Я, Тестова Ірина, довіряю…</p>").write_pdf())
    for data in (PDF, b"%PDF-1.7 broken", letter):
        assert await DrrpExtractReader().read(data) is None


# ------------------------------------------------------------------- домен


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("Львівська обл., м. Львів, вулиця Тестова, будинок 3-А, квартира 12", True),
        ("м.Львів, вулиця Тестова, будинок 3а, квартира 12", True),
        ("Львівська обл., м. Львів, вулиця Тестова, будинок 3а, квартира 13", False),
        ("Львівська обл., м. Львів, вулиця Тестова, будинок 5, квартира 12", False),
        ("Львівська обл., м. Львів, проспект Тестова, будинок 3а, квартира 12", False),
        ("м. Київ, вулиця Тестова, будинок 3а, квартира 12", False),
        ("Львівська обл., Львівський р-н, м. Львів, вулиця Тестова, будинок 3а, квартира 12", True),
        # Не зрозуміли до кінця — не стверджуємо нічого.
        ("м. Львів, вулиця Тестова, будинок 3а, корпус 2, квартира 12", None),
        ("вулиця Тестова, будинок 3а, квартира 12", None),
        ("Львів, Тестова 3а", None),
        (None, None),
    ],
)
def test_address_matches(raw: str | None, expected: bool | None) -> None:
    got = address_matches(
        raw, city="Львів", street="вул. Тестова", house_number="3а", apartment="12"
    )
    assert got is expected


def test_address_word_order() -> None:
    raw = "м. Львів, вулиця Романової Галини, будинок 1, квартира 1"
    assert address_matches(
        raw, city="Львів", street="Галини Романової", house_number="1", apartment="1"
    )


def test_is_co_owned() -> None:
    assert not is_co_owned(["А"], ["1"], common=False)
    assert not is_co_owned(["А"], ["1/1"], common=False)
    assert is_co_owned(["А"], ["1/2"], common=False)
    assert is_co_owned(["А", "Б"], [None, None], common=False)
    assert is_co_owned(["А"], ["1/1"], common=True)
    # Дві частки однієї людини: чи це вся квартира, хай гляне модератор.
    assert is_co_owned(["А", "А"], ["1/2", "1/2"], common=False)


# ------------------------------------------------------------------ сервіс


async def _read(
    *files: bytes, legal_name: str | None = IRYNA.name, apartment: str = "12"
) -> OwnershipReading:
    s, _ = make_fake_services(clock=FixedClock(datetime(2026, 12, 5, 12, 0, tzinfo=UTC)))
    for tg in (OWNER_TG, ADMIN_TG):
        await s.users.register(tg, "Ірина", terms_version=TERMS_V, privacy_version=PRIVACY_V)
        await s.users.add_phone(tg, f"+38067{tg:07d}")
    if legal_name is not None:
        await s.users.update_personal(OWNER_TG, named(legal_name))
    prop = await s.properties.create_property(
        OWNER_TG,
        PropertyCreate(
            kind=PropertyKind.APARTMENT,
            address=AddressIn(street="вул. Тестова", house_number="3", district=None),
            apartment=apartment,
            rooms=2,
            area=Decimal("50"),
        ),
    )
    for i, data in enumerate(files):
        await s.properties.upload_document(OWNER_TG, prop.id, f"{i}.pdf", data)
    out = await s.properties.submit_ownership(OWNER_TG, prop.id)
    assert out.verification is not None
    with pytest.raises(NotStaff):
        await s.properties.read_ownership_documents(OWNER_TG, out.verification.id)
    reading = await s.properties.read_ownership_documents(ADMIN_TG, out.verification.id)
    # Після рішення файлів немає — і читати нічого.
    await s.properties.approve(ADMIN_TG, out.verification.id, "Тестова Ірина")
    after = await s.properties.read_ownership_documents(ADMIN_TG, out.verification.id)
    assert after == OwnershipReading(documents=[])
    return reading


async def test_everything_matches() -> None:
    r = await _read(ownership_pdf())
    assert r.owner_name == IRYNA.name
    [d] = r.documents
    assert (d.recognized, d.address_match, d.flags) == (True, True, [])
    assert d.owners[0].is_account


async def test_co_owner_name_is_the_one_from_account() -> None:
    r = await _read(ownership_pdf(owners=(ANDRII, IRYNA)))
    assert r.documents[0].flags == [OwnershipFlag.CO_OWNED]
    assert r.owner_name == IRYNA.name


async def test_attorney_case() -> None:
    r = await _read(ownership_pdf(), PDF, legal_name="Інший Петро Петрович")
    assert r.documents[0].flags == [OwnershipFlag.OWNER_MISMATCH]
    assert not r.documents[1].recognized
    assert r.owner_name == IRYNA.name  # власник за довідкою, а не той, хто здає


async def test_no_legal_name_and_wrong_flat() -> None:
    r = await _read(ownership_pdf(), legal_name=None, apartment="99")
    assert r.documents[0].flags == [OwnershipFlag.ADDRESS_MISMATCH, OwnershipFlag.OWNER_UNSURE]
    assert r.owner_name is None


async def test_by_person_hides_other_property() -> None:
    r = await _read(ownership_pdf(by_object=False), apartment="99")
    [d] = r.documents
    assert (d.address, d.owners) == (None, [])
    assert d.flags == [
        OwnershipFlag.BY_PERSON,
        OwnershipFlag.ADDRESS_MISMATCH,
        OwnershipFlag.INCOMPLETE,
    ]


async def test_arrest_flag() -> None:
    r = await _read(ownership_pdf(arrested=True))
    assert r.documents[0].flags == [OwnershipFlag.ENCUMBERED]
