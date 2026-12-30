"""Читання довідки про власність (FR-PRP-4, ADR 0055). Правило 4: за Protocol.

Адаптер лише каже, що написано в документі. Чи це та квартира й та людина, вирішує
модуль properties (через domain/ownership.py), а рішення про власність — лише модератор.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Protocol


class Registry(StrEnum):
    CURRENT = "current"  # Державний реєстр речових прав (з 2013 р.)
    OLD = "old"  # Реєстр прав власності на нерухоме майно (до 2013 р.)


@dataclass(frozen=True)
class RegistryOwner:
    """Власник із довідки. РНОКПП, паспорт і адресу проживання не беремо (правило 7)."""

    name: str
    share: str | None


@dataclass(frozen=True)
class RegistryObject:
    registry: Registry
    kind: str | None  # «квартира»
    address: str | None
    owners: tuple[RegistryOwner, ...]
    common: bool  # є поле «Вид спільної власності»


@dataclass(frozen=True)
class RegistryExtract:
    number: str | None
    formed_at: datetime | None  # UTC
    by_person: bool  # пошук за особою: у довідці може бути все її майно
    objects: tuple[RegistryObject, ...]
    # True — є запис; False — довідка прямо каже «відсутні»; None — не прочитали.
    encumbered: bool | None
    mortgaged: bool | None
    # Прочитано всі чотири реєстри до кінця.
    complete: bool
    # Підписи полів, яких розбір не знає (без значень) — для звірки зі справжньою довідкою.
    unknown_labels: tuple[str, ...] = ()


class OwnershipReader(Protocol):
    async def read(self, data: bytes) -> RegistryExtract | None:
        """None — це не довідка з реєстру (довіреність, згода, скан) або файл не читається."""
        ...
