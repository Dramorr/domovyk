"""ПІБ і відображуване ім'я. Чиста логіка без I/O (ADR 0037).

ПІБ людина вводить один раз — воно для договору. Іншим показуємо відображуване ім'я:
за замовчуванням лише ім'я з ПІБ, без прізвища.
"""

from __future__ import annotations

import re

from domovyk.core.errors import InvalidInput

LEGAL_NAME_MIN = 5  # як CHECK у contract_parties.full_name
LEGAL_NAME_MAX = 120

_LETTERS = "A-Za-zА-Яа-яІіЇїЄєҐґ"
_NAME_WORD = re.compile(rf"^[{_LETTERS}]+(?:[-'][{_LETTERS}]+)*$")
_APOSTROPHES = str.maketrans({"’": "'", "ʼ": "'", "`": "'", "‘": "'"})

_PATRONYMIC = re.compile(r"(?:ович|евич|євич|йович|івна|ївна)$")
_SURNAME = re.compile(r"(?:енко|єнко|чук|юк|ський|ська|цький|цька|зький|зька)$")


def clean_legal_name(raw: str, field: str = "full_name") -> str:
    """ПІБ для договору: 2–4 слова з літер, апостроф і дефіс усередині слова."""
    name = " ".join(raw.translate(_APOSTROPHES).split())
    words = name.split(" ")
    if not 2 <= len(words) <= 4 or not LEGAL_NAME_MIN <= len(name) <= LEGAL_NAME_MAX:
        raise InvalidInput("Вкажи прізвище, ім'я та по батькові", field=field)
    if any(len(w.replace("-", "").replace("'", "")) < 2 for w in words):
        # Ініціали («К. Р.») у договорі не підходять: потрібне повне ім'я, як у документах.
        raise InvalidInput("Вкажи повне ПІБ, без ініціалів", field=field)
    if not all(_NAME_WORD.fullmatch(w) for w in words):
        raise InvalidInput("ПІБ — лише літери, апостроф і дефіс", field=field)
    return " ".join(w[:1].upper() + w[1:] for w in words)


def name_tokens(name: str) -> list[str]:
    cleaned = re.sub(r"[.,]", " ", name.translate(_APOSTROPHES)).casefold()
    return sorted(cleaned.split())


def default_display_name(legal_name: str, first_name: str | None = None) -> str:
    """Ім'я з ПІБ — те, що бачать інші. `first_name` — ім'я з Telegram, лише підказка.

    Порядок слів у ПІБ буває різний: спершу шукаємо ім'я перед по батькові, далі — збіг з
    Telegram, далі відкидаємо слово, схоже на прізвище. Інакше — «Прізвище Ім'я», як у паспорті.
    """
    words = legal_name.split()
    if len(words) == 1:
        return words[0]
    for i, word in enumerate(words):
        # Перше слово по батькові не буває: «Маркович Іван» — це прізвище.
        if i > 0 and len(words) > 2 and _PATRONYMIC.search(word.casefold()):
            return words[i - 1]
    hint = name_tokens(first_name or "")
    for word in words:
        if word.casefold() in hint:
            return word
    if _SURNAME.search(words[1].casefold()) and not _SURNAME.search(words[0].casefold()):
        return words[0]
    return words[1]
