"""Прізвище, ім'я, по батькові. Чиста логіка без I/O (ADR 0037, ADR 0054).

Людина вводить їх трьома полями один раз — вони для договору. По батькові необов'язкове.
Іншим показуємо відображуване ім'я: за замовчуванням — лише ім'я.
"""

from __future__ import annotations

import re

from domovyk.core.errors import InvalidInput

# Три частини з пробілами мають влізти в contract_parties.full_name (5–120).
NAME_PART_MIN = 2
NAME_PART_MAX = 38

_LETTERS = "A-Za-zА-Яа-яІіЇїЄєҐґ"
_NAME_WORD = re.compile(rf"^[{_LETTERS}]+(?:[-'][{_LETTERS}]+)*$")
_APOSTROPHES = str.maketrans({"’": "'", "ʼ": "'", "`": "'", "‘": "'"})


def clean_name_part(raw: str, field: str) -> str:
    """Одне поле: літери, апостроф і дефіс; без ініціалів — у договорі потрібне повне ім'я."""
    name = " ".join(raw.translate(_APOSTROPHES).split())
    if not NAME_PART_MIN <= len(name) <= NAME_PART_MAX:
        raise InvalidInput("Вкажи повністю", field=field)
    words = name.split(" ")
    if not all(_NAME_WORD.fullmatch(w) for w in words):
        raise InvalidInput("Лише літери, апостроф і дефіс", field=field)
    if any(len(w.replace("-", "").replace("'", "")) < 2 for w in words):
        raise InvalidInput("Без ініціалів", field=field)
    return " ".join(w[:1].upper() + w[1:] for w in words)


def full_name(last_name: str | None, first_name: str | None, middle_name: str | None) -> str | None:
    """«Прізвище Ім'я По батькові» для договору; None — ще не вказано."""
    if not last_name or not first_name:
        return None
    return " ".join(p for p in (last_name, first_name, middle_name) if p)


def name_tokens(name: str) -> list[str]:
    cleaned = re.sub(r"[.,]", " ", name.translate(_APOSTROPHES)).casefold()
    return sorted(cleaned.split())
