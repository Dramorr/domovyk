"""Анкета об'єкта й рівень заповненості (FR-PRP-8)."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal

import pytest
from pydantic import ValidationError

from domovyk.container import Services
from domovyk.core.clock import FixedClock
from domovyk.core.errors import ContactsInText, InvalidInput, NotFound, ProfileIncomplete
from domovyk.domain.properties import OwnershipStatus, PropertyKind
from domovyk.domain.property_profile import (
    DESCRIPTION_MIN,
    FIELDS,
    PROFILE_VERSION,
    CompletenessLevel,
    completeness,
    find_contacts,
    is_answered,
    upgrade_building_type,
    upgrade_details,
)
from domovyk.modules.properties.schemas import AddressIn, PropertyCreate, PropertyDetails
from tests.fakes import PRIVACY_V, TERMS_V, FakeDb, make_fake_services

OWNER, OTHER = 42, 43
LEVELS = {"medium_from": 40, "high_from": 75}

FULL = PropertyDetails(
    description="Світла квартира в тихому дворі, вікна на парк. Поруч зупинка, школа й ринок. "
    "Сусіди спокійні, будинок доглянутий.",
    building_type="soviet",
    parking="yard",
    shelter="basement",
    building_features=["elevator"],
    area_kitchen=Decimal("9"),
    layout="separate",
    bathroom="separate",
    balconies=1,
    windows_view="yard",
    repair="cosmetic",
    first_rental=False,
    heating="central",
    stove="gas",
    internet="fiber",
    meters=["electricity", "water", "gas"],
    utilities_winter_uah=3200,
    utilities_summer_uah=1100,
    blackout="Вода й опалення працюють без світла.",
    furnishing="full",
    appliances=["fridge", "washing_machine"],
    comfort=[],
    accessibility=[],
    pets="cats",
    children="yes",
    max_occupants=3,
    residence_registration=False,
)


def test_answered_semantics() -> None:
    assert not is_answered("heating", None)
    assert is_answered("first_rental", False)  # «ні» — теж відповідь
    assert is_answered("comfort", [])  # «нічого з переліку»
    assert is_answered("utilities_summer_uah", 0)
    assert not is_answered("description", "Здам квартиру")
    assert is_answered("description", "x" * DESCRIPTION_MIN)


def test_completeness_levels_and_important_first() -> None:
    empty = completeness({"rooms": 2}, **LEVELS)
    assert empty.level is CompletenessLevel.LOW
    assert "heating" in empty.missing_important
    assert "utilities_winter_uah" in empty.missing_important
    assert "rooms" not in empty.missing_important

    full = FULL.model_dump()
    full.update(rooms=2, area_total=Decimal(54), floor=3)
    result = completeness(full, **LEVELS)
    assert (result.percent, result.level, result.missing_important) == (
        100,
        CompletenessLevel.HIGH,
        (),
    )
    assert result.answered == result.total == len(FIELDS)
    assert set(result.sections.values()) == {100}


def test_important_questions_weigh_more() -> None:
    """Опалення й комуналка взимку важать більше за вид з вікна й балкони."""
    important = completeness({"heating": "central", "utilities_winter_uah": 3000}, **LEVELS)
    minor = completeness({"windows_view": "yard", "balconies": 1}, **LEVELS)
    assert important.percent > minor.percent


def test_blackout_does_not_lower_completeness() -> None:
    full = FULL.model_dump()
    full.update(rooms=2, area_total=Decimal(54), floor=3, blackout=None)
    assert completeness(full, **LEVELS).percent == 100
    assert PropertyDetails(blackout="  ").blackout is None


def test_legacy_blackout_becomes_text() -> None:
    new = upgrade_details(
        {"apartment_backup_power": "inverter", "blackout_ready": ["water", "internet"]}
    )
    assert new["blackout"] == (
        "У квартирі є інвертор з акумулятором. Без світла в будинку працює: вода, інтернет."
    )
    assert "apartment_backup_power" not in new and "blackout_ready" not in new
    assert "blackout" not in upgrade_details(
        {"apartment_backup_power": "none", "blackout_ready": []}
    )
    assert upgrade_details({"blackout": "Генератор", "blackout_ready": ["water"]}) == {
        "blackout": "Генератор"
    }


def test_details_validation() -> None:
    with pytest.raises(ValidationError):
        PropertyDetails(heating="firewood")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        PropertyDetails(balconies=9)
    d = PropertyDetails(appliances=["fridge", "fridge", "tv"])  # type: ignore[list-item]
    assert d.appliances == ["fridge", "tv"]


def test_other_text_lives_only_with_other() -> None:
    d = PropertyDetails(heating="other", heating_other="  тепловий насос ")  # type: ignore[arg-type]
    assert d.heating_other == "тепловий насос"
    # обрали інший варіант — свій текст зникає
    d = PropertyDetails(heating="central", heating_other="тепловий насос")  # type: ignore[arg-type]
    assert d.heating_other is None
    blank = PropertyDetails(heating="other", heating_other="   ")  # type: ignore[arg-type]
    assert blank.heating_other is None
    with pytest.raises(ValidationError):
        PropertyDetails(heating="other", heating_other="х" * 81)  # type: ignore[arg-type]


def test_legacy_profile_upgraded() -> None:
    old = {
        "layout": "kitchen_studio",
        "has_elevator": True,
        "building_features": ["intercom"],
        "year_built": 1985,
    }
    new = upgrade_details(old)
    assert new["layout"] == "studio"
    assert new["building_features"] == ["elevator", "intercom"]
    assert "has_elevator" not in new
    assert upgrade_details({"layout": "mixed"})["layout"] == "adjacent"
    assert upgrade_details({"layout": "multilevel"})["layout"] is None
    # «ні» про ліфт нічого не додає: не вказаний ліфт — не відповідь «немає»
    assert "building_features" not in upgrade_details({"has_elevator": False})
    assert old["has_elevator"] is True  # оригінал не чіпаємо


@pytest.mark.parametrize(
    ("old", "new"),
    [
        ("austrian_polish", "old"),
        ("khrushchovka", "soviet"),
        ("czech", "soviet"),
        ("gostynka", "soviet"),
        ("new_build", "new_build"),
        ("other", None),
        ("щось невідоме", None),
        (None, None),
    ],
)
def test_legacy_building_type_upgraded(old: str | None, new: str | None) -> None:
    assert upgrade_building_type(old) == new


@pytest.fixture
async def env() -> tuple[Services, FakeDb]:
    s, db = make_fake_services(clock=FixedClock(datetime(2026, 11, 6, 12, tzinfo=UTC)))
    for tg in (OWNER, OTHER):
        await s.users.register(tg, "Тарас", terms_version=TERMS_V, privacy_version=PRIVACY_V)
        await s.users.add_phone(tg, f"+38067{tg:07d}")
    return s, db


async def _flat(s: Services) -> object:
    return await s.properties.create_property(
        OWNER,
        PropertyCreate(
            kind=PropertyKind.APARTMENT,
            address=AddressIn(street="Зелена", house_number="40"),
            apartment="5",
            floor=3,
            rooms=2,
            area=Decimal("54"),
        ),
    )


async def test_profile_saved_and_scored(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    prop = await _flat(s)
    assert prop.completeness is not None  # type: ignore[attr-defined]
    assert prop.completeness.level is CompletenessLevel.LOW  # type: ignore[attr-defined]

    updated = await s.properties.update_profile(OWNER, prop.id, FULL)  # type: ignore[attr-defined]
    assert updated.completeness is not None
    assert updated.completeness.percent == 100
    assert updated.details.heating == "central"
    stored = next(iter(db.prop.properties.values())).details
    assert stored["v"] == PROFILE_VERSION and "stove" in stored
    assert "children" not in stored  # правила змінюють умови оренди (ADR 0033)
    listed = await s.properties.list_mine(OWNER)
    assert listed[0].completeness is not None and listed[0].completeness.percent == 100


async def test_profile_consistency_checks(env: tuple[Services, FakeDb]) -> None:
    s, _ = env
    prop = await _flat(s)
    pid = prop.id  # type: ignore[attr-defined]
    with pytest.raises(InvalidInput) as exc:
        await s.properties.update_profile(OWNER, pid, PropertyDetails(area_kitchen=Decimal(80)))
    assert exc.value.details["field"] == "area_kitchen"
    with pytest.raises(NotFound):
        await s.properties.update_profile(OTHER, pid, FULL)


@pytest.mark.parametrize(
    ("text", "kinds"),
    [
        ("Дзвоніть 067 123 45 67", ["phone"]),
        ("+38 (067) 123-45-67 Ірина", ["phone"]),
        ("Фото на olx.ua/obj", ["link"]),
        ("Пишіть у t.me/realtor_lviv", ["link"]),
        ("Мій телеграм @lviv_rent", ["handle"]),
        ("пошта owner@example.com", ["email"]),
    ],
)
def test_find_contacts(text: str, kinds: list[str]) -> None:
    assert find_contacts(text) == kinds


@pytest.mark.parametrize(
    "text",
    [
        "Квартира 54 м², 3 поверх з 9, ремонт 2021 року, комуналка взимку 3200 грн.",
        "Будинок 1985 року, поруч зупинка № 25 і школа № 12.",
    ],
)
def test_no_false_contacts(text: str) -> None:
    assert find_contacts(text) == []


def test_publish_threshold() -> None:
    low = completeness({"rooms": 2}, **LEVELS, publish_from=40)
    assert not low.publishable
    full = FULL.model_dump()
    full.update(rooms=2, area_total=Decimal(54), floor=3)
    assert completeness(full, **LEVELS, publish_from=40).publishable


async def test_contacts_in_description_rejected(env: tuple[Services, FakeDb]) -> None:
    s, _ = env
    prop = await _flat(s)
    text = "Затишна квартира біля парку, тихі сусіди, все нове. Телефонуйте 067 123 45 67, Ірина."
    with pytest.raises(ContactsInText):
        await s.properties.update_profile(OWNER, prop.id, PropertyDetails(description=text))  # type: ignore[attr-defined]


async def test_contacts_in_other_text_rejected(env: tuple[Services, FakeDb]) -> None:
    s, _ = env
    prop = await _flat(s)
    bad = PropertyDetails(heating="other", heating_other="дзвоніть 067 123 45 67")  # type: ignore[arg-type]
    with pytest.raises(ContactsInText):
        await s.properties.update_profile(OWNER, prop.id, bad)  # type: ignore[attr-defined]
    ok = PropertyDetails(heating="other", heating_other="тепловий насос")  # type: ignore[arg-type]
    saved = await s.properties.update_profile(OWNER, prop.id, ok)  # type: ignore[attr-defined]
    assert saved.details.heating_other == "тепловий насос"


async def test_require_listable(env: tuple[Services, FakeDb]) -> None:
    s, db = env
    prop = await _flat(s)
    pid = prop.id  # type: ignore[attr-defined]
    owner = await s.users.find_by_telegram(OWNER)
    assert owner is not None
    # Власність підтверджено (як після модерації), а анкета порожня.
    db.prop.properties[pid].ownership = OwnershipStatus.VERIFIED
    with pytest.raises(ProfileIncomplete) as exc:
        await s.properties.require_listable(owner.id, pid)
    assert exc.value.details["required"] == 40
    await s.properties.update_profile(OWNER, pid, FULL)
    ok = await s.properties.require_listable(owner.id, pid)
    assert ok.completeness is not None and ok.completeness.publishable
