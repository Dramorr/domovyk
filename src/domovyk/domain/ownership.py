"""Звірка довідки про власність з об'єктом і акаунтом (FR-PRP-4, ADR 0055). Без I/O.

Це підказки модератору. Жодна з них сама не підтверджує й не відхиляє власність.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from enum import StrEnum

from domovyk.core.errors import InvalidInput
from domovyk.domain.properties import normalize_apartment, normalize_house_number, street_key


class OwnershipFlag(StrEnum):
    """На що модератору глянути самому."""

    ADDRESS_MISMATCH = "address_mismatch"
    ADDRESS_UNSURE = "address_unsure"
    OWNER_MISMATCH = "owner_mismatch"  # потрібна довіреність
    OWNER_UNSURE = "owner_unsure"  # в акаунті немає ПІБ або власника не прочитано
    CO_OWNED = "co_owned"  # потрібна згода співвласників
    ENCUMBERED = "encumbered"
    MORTGAGED = "mortgaged"
    BY_PERSON = "by_person"
    NOTHING_FOUND = "nothing_found"  # права в реєстрах немає
    INCOMPLETE = "incomplete"  # прочитано не все


@dataclass(frozen=True)
class RegistryAddress:
    city: str | None
    street: str
    house_number: str
    apartment: str | None
    # Є частина, якої не розуміємо («корпус 2»): збіг решти ще не означає ту саму квартиру.
    extra: bool


_REGION = re.compile(r"\s(?:обл\.?|область|р-н\.?|р\.|район)$|\bРеспубліка\b", re.IGNORECASE)
_CITY = re.compile(r"^(?:місто|м\.|смт\.?|селище|село|с-ще|с\.)\s*(.+)$", re.IGNORECASE)
_HOUSE = re.compile(r"^(?:будинок|буд\.)\s*(.+)$", re.IGNORECASE)
_APARTMENT = re.compile(r"^(?:квартира|кв\.)\s*(.+)$", re.IGNORECASE)


def parse_registry_address(raw: str) -> RegistryAddress | None:
    """«Львівська обл., м. Львів, вулиця Тестова, будинок 3, квартира 12»."""
    city = house = apartment = None
    rest: list[str] = []
    for part in (p.strip() for p in raw.split(",")):
        if not part or _REGION.search(part):
            continue
        if found := _CITY.match(part):
            city = found.group(1).strip()
        elif found := _HOUSE.match(part):
            house = found.group(1)
        elif found := _APARTMENT.match(part):
            apartment = found.group(1)
        else:
            rest.append(part)
    if house is None or not rest:
        return None
    try:
        return RegistryAddress(
            city=city,
            street=rest[0],
            house_number=normalize_house_number(house),
            apartment=normalize_apartment(apartment),
            extra=len(rest) > 1,
        )
    except InvalidInput:
        return None


def address_matches(
    raw: str | None, *, city: str, street: str, house_number: str, apartment: str | None
) -> bool | None:
    """True / False; None — адресу не зрозуміли, хай гляне людина."""
    found = parse_registry_address(raw) if raw else None
    if found is None:
        return None
    try:
        same = normalize_house_number(house_number) == found.house_number and (
            normalize_apartment(apartment) == found.apartment
        )
    except InvalidInput:
        return None
    # Порядок слів у назві буває різний: «Романової Галини» й «Галини Романової».
    same = same and sorted(street_key(street).split()) == sorted(street_key(found.street).split())
    if found.city is not None:
        same = same and found.city.casefold() == city.strip().casefold()
    if not same:
        return False
    return None if found.extra or found.city is None else True


def is_co_owned(names: list[str], shares: list[str | None], *, common: bool) -> bool:
    """Є інші власники: спільна власність, кілька людей або частка менша за цілу."""
    if common or len({n.casefold() for n in names}) > 1:
        return True
    return any(s is not None and not _is_whole(s) for s in shares)


def _is_whole(share: str) -> bool:
    top, _, bottom = share.replace(" ", "").partition("/")
    return top == (bottom or "1")
