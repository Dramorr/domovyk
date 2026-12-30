"""Інформаційна довідка з Державного реєстру речових прав (PDF з Дії чи кабінету Мін'юсту).

Формат 2024–2026 рр.: дві колонки (підпис і значення), між полями проміжок більший, ніж між
рядками одного поля; заголовки — жирним. Чотири частини, кожна з «ВІДОМОСТІ»:

    З ДЕРЖАВНОГО РЕЄСТРУ РЕЧОВИХ ПРАВ            — права з 2013 р.
    З РЕЄСТРУ ПРАВ ВЛАСНОСТІ НА НЕРУХОМЕ МАЙНО   — права до 2013 р., інші підписи полів
    З ЄДИНОГО РЕЄСТРУ ЗАБОРОН ВІДЧУЖЕННЯ …
    З ДЕРЖАВНОГО РЕЄСТРУ ІПОТЕК

Чого не впізнали — того не вигадуємо: поле порожнє, `complete` хибне.
"""

from __future__ import annotations

import asyncio
import io
import logging
import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import Enum, auto
from typing import Any

from domovyk.adapters.ownership.base import (
    Registry,
    RegistryExtract,
    RegistryObject,
    RegistryOwner,
)
from domovyk.core.clock import KYIV

log = logging.getLogger(__name__)

MAX_PAGES = 30  # довідка за особою буває довгою; далі не читаємо, `complete` буде False
_BLOCK_GAP = 13.0  # pt: рядки одного поля — через 10, поля — через 15,7

_APOSTROPHES = str.maketrans({"’": "'", "ʼ": "'", "`": "'", "‘": "'"})
_NOISE = re.compile(r"^(?:стор\. \d+ з \d+|RRP-\w+)$")
_WHEN = re.compile(r"(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2}):(\d{2})")
_NAME_WORD = r"[А-ЯІЇЄҐA-Z][А-ЯІЇЄҐа-яіїєґA-Za-z'-]+"
# Новий власник після розриву сторінки: «Прізвище Ім'я По батькові, реєстраційний номер…».
_NEW_OWNER = re.compile(rf"^{_NAME_WORD}(?: {_NAME_WORD}){{1,3}}, (?:реєстраційний|паспорт|країна)")

# Поля, які є в довідках, але для перевірки власності не потрібні.
_IGNORED = (
    "Вид обтяження",
    "Вид іншого речового права",
    "Дата внесення запису",
    "Дата народження",
    "Дата прийняття рішення",
    "Дата, час державної реєстрації",
    "Державний реєстратор",
    "Документи, подані",
    "Заявник",
    "Зміст, характеристика",
    "Кадастровий номер",
    "Обтяжувач",
    "Об'єкт обтяження",
    "Опис",
    "Пошук",
    "Підстава",
    "Причина відсутності коду",
    "РНОКПП",
    "Реєстраційний номер",
    "Роль суб'єкта",
    "Складова частина",
    "Склад угідь",
    "Тип особи",
    "Тип речового права",
    "Форма власності",
    "Ціна нерухомого майна",
    "Цільове призначення",
    "Відомості про суб'єкт",
    "Ідентифікатор об'єкта",
    "Інформаційну довідку сформовано",
    "Об'єкт речових прав",
    "ЄДРПОУ",
    "Назва",
)


class _Part(Enum):
    HEADER = auto()
    CURRENT = auto()
    OLD = auto()
    BANS = auto()
    MORTGAGES = auto()


class _Zone(Enum):
    OBJECT = auto()
    RIGHT = auto()
    OTHER = auto()  # інші речові права, обтяження, складові частини: чужі «Власники» не чіпаємо


@dataclass
class _Block:
    bold: bool
    label: str
    value: str
    text: str
    page_start: bool = False


@dataclass
class _Object:
    registry: Registry
    kind: str | None = None
    address: str | None = None
    owners: list[RegistryOwner] = field(default_factory=list)
    common: bool = False


class DrrpExtractReader:
    async def read(self, data: bytes) -> RegistryExtract | None:
        return await asyncio.to_thread(_read, data)


def _read(data: bytes) -> RegistryExtract | None:
    import pdfplumber

    try:
        with pdfplumber.open(io.BytesIO(data)) as doc:
            truncated = len(doc.pages) > MAX_PAGES
            blocks: list[_Block] = []
            for number, page in enumerate(doc.pages[:MAX_PAGES]):
                found = _blocks(page)
                if number == 0 and not _is_extract(found):
                    return None  # довіреність чи згода: далі не читаємо
                blocks += found
                page.close()
    except Exception as exc:  # пошкоджений чи хитрий PDF — просто «не розпізнано»
        # Лише тип помилки: у тексті можуть бути персональні дані (правило 7).
        log.info("Довідку не вдалося прочитати як PDF: %s", type(exc).__name__)
        return None
    return _Parser(truncated).run(_join_pages(blocks))


def _is_extract(blocks: list[_Block]) -> bool:
    return bool(blocks) and blocks[0].text.startswith(
        "Інформація з Державного реєстру речових прав"
    )


# ---------------------------------------------------------------- PDF → поля


def _blocks(page: Any) -> list[_Block]:
    """Поля й заголовки сторінки згори вниз."""
    lines: list[list[dict[str, Any]]] = []
    words = page.extract_words(extra_attrs=["fontname"])
    for word in sorted(words, key=lambda w: (w["top"], w["x0"])):
        if lines and abs(lines[-1][0]["top"] - word["top"]) < 3:
            lines[-1].append(word)
        else:
            lines.append([word])
    for line in lines:
        line.sort(key=lambda w: w["x0"])
    lines = [line for line in lines if not _NOISE.match(_text(line))]
    split = _value_column(lines)

    out: list[_Block] = []
    previous: float | None = None
    for line in lines:
        top = float(line[0]["top"])
        label = _text([w for w in line if w["x0"] < split])
        value = _text([w for w in line if w["x0"] >= split])
        if previous is not None and top - previous < _BLOCK_GAP:
            block = out[-1]
            block.label = f"{block.label} {label}".strip()
            block.value = f"{block.value} {value}".strip()
            block.text = f"{block.text} {_text(line)}"
        else:
            bold = "Bold" in line[0]["fontname"]
            out.append(_Block(bold, label, value, _text(line), page_start=previous is None))
        previous = top
    return out


def _text(words: list[dict[str, Any]]) -> str:
    return " ".join(w["text"] for w in words).translate(_APOSTROPHES)


def _value_column(lines: list[list[dict[str, Any]]]) -> float:
    """Де починається колонка значень: найчастіший лівий край у її ділянці."""
    edges = Counter(
        round(w["x0"], 1)
        for line in lines
        if "Bold" not in line[0]["fontname"]
        for w in line
        if 175 <= w["x0"] <= 215
    )
    return edges.most_common(1)[0][0] - 1 if edges else 183.0


def _join_pages(blocks: list[_Block]) -> list[_Block]:
    """Значення без підпису — продовження попереднього поля (часто через розрив сторінки)."""
    out: list[_Block] = []
    for block in blocks:
        if block.bold or block.label or not out or out[-1].bold:
            out.append(block)
            continue
        # Окремий абзац у межах сторінки — новий запис у тому самому полі.
        same = block.page_start and not _NEW_OWNER.match(block.value)
        out[-1].value += (" " if same else "\n") + block.value
    return out


# ---------------------------------------------------------------- поля → довідка


class _Parser:
    def __init__(self, truncated: bool) -> None:
        self._truncated = truncated
        self._part = _Part.HEADER
        self._zone = _Zone.OTHER
        self._seen: set[_Part] = set()
        self._objects: list[_Object] = []
        self._share: str | None = None
        self._special = False  # спеціальний розділ: арешти без прив'язки до об'єкта
        self._number: str | None = None
        self._formed_at: datetime | None = None
        self._by_person = False
        self._encumbered = False
        self._mortgaged = False
        self._clear: set[tuple[_Part, str]] = set()
        self._unknown: list[str] = []

    def run(self, blocks: list[_Block]) -> RegistryExtract:
        self._by_person = "щодо суб'єкта" in blocks[0].text
        for block in blocks[1:]:
            if block.bold:
                self._heading(block.text)
            else:
                self._field(block.label.rstrip(":").strip(), block.value)
        complete = not self._truncated and self._seen >= {
            _Part.CURRENT,
            _Part.OLD,
            _Part.BANS,
            _Part.MORTGAGES,
        }
        return RegistryExtract(
            number=self._number,
            formed_at=self._formed_at,
            by_person=self._by_person,
            objects=tuple(
                RegistryObject(o.registry, o.kind, o.address, tuple(o.owners), o.common)
                for o in self._objects
            ),
            encumbered=self._state(self._encumbered, _Part.BANS, "enc", complete),
            mortgaged=self._state(self._mortgaged, _Part.MORTGAGES, "mort", complete),
            complete=complete,
            unknown_labels=tuple(dict.fromkeys(self._unknown)),
        )

    def _state(self, found: bool, old: _Part, what: str, complete: bool) -> bool | None:
        """«Немає» — лише якщо про це прямо сказано і в новому реєстрі, і в старому.

        У довідці за особою порожні розділи просто пропущені, а «відсутні» біля одного об'єкта
        нічого не каже про інший — тоді None.
        """
        if found:
            return True
        clear = {(_Part.CURRENT, what), (old, what)} <= self._clear
        single = sum(o.registry is Registry.CURRENT for o in self._objects) <= 1
        return False if clear and single and complete else None

    # --------------------------------------------------------------- заголовки

    def _heading(self, text: str) -> None:
        part = _part_of(text)
        if part is not None:
            self._part, self._zone = part, _Zone.OTHER
            self._seen.add(part)
        elif text.startswith("За вказаними параметрами") and text.endswith("відсутні"):
            self._nothing_found()
        elif self._part is _Part.CURRENT:
            self._current_heading(text)
        elif self._part is _Part.OLD:
            self._old_heading(text)
        elif self._part is _Part.BANS and text.startswith("Тип обтяження"):
            self._encumbered = True
        elif self._part is _Part.MORTGAGES and not text.startswith("Інформаційну довідку"):
            self._mortgaged = True

    def _nothing_found(self) -> None:
        if self._part in (_Part.CURRENT, _Part.BANS):
            self._clear.add((self._part, "enc"))
        if self._part in (_Part.CURRENT, _Part.MORTGAGES):
            self._clear.add((self._part, "mort"))

    def _current_heading(self, text: str) -> None:
        if text.startswith("Відомості про державну реєстрацію") and text.endswith("відсутні"):
            self._clear.add((_Part.CURRENT, "mort" if "іпотек" in text else "enc"))
        elif text.startswith("Актуальна інформація про об'єкт"):
            if not self._special:  # інакше це майно під арештом, без власника
                self._objects.append(_Object(Registry.CURRENT))
                self._zone = _Zone.OBJECT
        elif re.match(r"Актуальна інформація про (?:речове право|право власності)", text):
            self._zone = _Zone.RIGHT
        elif text.startswith("Актуальна інформація"):
            self._zone = _Zone.OTHER
            self._special = self._special or "спеціального розділу" in text
            if "обтяжен" in text:
                self._encumbered = True
            elif "іпотек" in text:
                self._mortgaged = True
        elif not text.startswith("Номер "):
            self._zone = _Zone.OTHER
        self._share = None

    def _old_heading(self, text: str) -> None:
        if text.startswith("ВІДОМОСТІ ПРО ОБ'ЄКТ"):
            self._objects.append(_Object(Registry.OLD))
            self._zone = _Zone.OBJECT
        elif text.startswith("ВІДОМОСТІ ПРО ПРАВА ВЛАСНОСТІ"):
            self._zone = _Zone.RIGHT
        elif self._zone is _Zone.OBJECT:
            label, _, value = text.partition(": ")
            if label == "Тип майна":
                self._objects[-1].kind = value
            elif label.startswith("Адреса"):
                self._objects[-1].address = value
        else:
            self._zone = _Zone.OTHER

    # -------------------------------------------------------------------- поля

    def _field(self, label: str, value: str) -> None:
        if self._part is _Part.HEADER:
            if label.startswith("Номер інформаційної"):
                self._number = value
            elif label.startswith("Дата, час формування"):
                self._formed_at = _moment(value)
            return
        if label.startswith("Вид обтяження"):
            self._encumbered = True
        if self._part not in (_Part.CURRENT, _Part.OLD) or self._zone is _Zone.OTHER:
            return
        current = self._objects[-1]
        if self._zone is _Zone.OBJECT and label.startswith("Тип об'єкта"):
            current.kind = value.split(",")[0]
        elif self._zone is _Zone.OBJECT and label.startswith("Адреса"):
            current.address = " ".join(value.split())
        elif label.startswith("Вид спільної власності"):
            current.common = True
        elif label.startswith("Розмір частки"):
            self._share = value
        elif label.startswith("Власник"):
            for entry in value.split("\n"):
                self._owner(current, entry, self._share)
            self._share = None
        elif label == "ПІБ" or (label == "Назва" and self._part is _Part.OLD):
            self._owner(current, value, None)
        elif label.startswith("Частка власності") and current.owners:
            current.owners[-1] = RegistryOwner(current.owners[-1].name, value)
        elif not label.startswith(_IGNORED):
            self._unknown.append(label)

    @staticmethod
    def _owner(current: _Object, entry: str, share: str | None) -> None:
        # Далі після коми — РНОКПП, паспорт, адреса проживання: їх не беремо.
        name = " ".join(entry.split(",")[0].split())
        if name:
            current.owners.append(RegistryOwner(name, share))


def _part_of(text: str) -> _Part | None:
    if not text.startswith("ВІДОМОСТІ З "):
        return None
    if "РЕЄСТРУ РЕЧОВИХ ПРАВ" in text:
        return _Part.CURRENT
    if "РЕЄСТРУ ПРАВ ВЛАСНОСТІ" in text:
        return _Part.OLD
    if "РЕЄСТРУ ЗАБОРОН" in text:
        return _Part.BANS
    return _Part.MORTGAGES if "РЕЄСТРУ ІПОТЕК" in text else None


def _moment(value: str) -> datetime | None:
    found = _WHEN.search(value)
    if found is None:
        return None
    day, month, year, hour, minute, second = (int(x) for x in found.groups())
    try:
        return datetime(year, month, day, hour, minute, second, tzinfo=KYIV).astimezone(UTC)
    except ValueError:
        return None
