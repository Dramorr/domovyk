"""Правила пароля. Чиста логіка без I/O (ADR 0054, NIST SP 800-63B).

Без вимог «велика літера, цифра, символ»: вони дають «Password1!», а не стійкість.
Відсікаємо те, що підбирають першим: короткі, поширені й складені з даних самої людини.
"""

from __future__ import annotations

import re
from collections.abc import Iterable

from domovyk.core.errors import WeakPassword

PASSWORD_MAX = 128

# Основа поширених паролів: порівнюємо без регістру й без цифр та знаків на кінці.
_COMMON_WORDS = frozenset(
    """
    password passw0rd parol paroll qwerty qwertyui qwertyuiop qwertz asdfgh asdfghjk asdfghjkl
    zxcvbn zxcvbnm qazwsx qazwsxedc qweasd qweasdzxc abcdef abcdefg abcdefgh abcd iloveyou
    welcome admin administrator letmein football baseball basketball superman batman sunshine
    princess dragon monkey master shadow starwars computer internet samsung google facebook
    telegram instagram domovyk domovik domivka ukraine ukraina ukrayina slavaukraini lviv kyiv
    kiev kharkiv odesa dnipro hello changeme secret trustno marina natasha oksana andriy
    пароль парольпароль йцукен йцукенг йцукенгшщз фівапр фівапролд ячсмить україна
    славаукраїні львів київ домовик домівка привіт кохання любов сонечко зайчик котик
    """.split()  # noqa: SIM905 — список слів так читається
)
_SEQUENCES = (
    "01234567890123456789",
    "98765432109876543210",
    "abcdefghijklmnopqrstuvwxyz",
    "qwertyuiopasdfghjklzxcvbnm",
    "1qaz2wsx3edc4rfv5tgb",
    "1q2w3e4r5t6y7u8i9o0p",
    "йцукенгшщзхїфівапролджєячсмитьбю",
)
_TAIL = re.compile(r"[\W\d_]+$")
_HEAD = re.compile(r"^[\W\d_]+")


def check_password(raw: str, *, min_length: int, personal: Iterable[str | None] = ()) -> str:
    """Повертає пароль як є (пробіли — частина пароля) або каже, що з ним не так."""
    if len(raw) < min_length:
        raise WeakPassword("Пароль закороткий", field="password", reason="short")
    if len(raw) > PASSWORD_MAX:
        raise WeakPassword("Пароль задовгий", field="password", reason="long")
    low = raw.casefold()
    if _is_common(low):
        raise WeakPassword("Надто поширений пароль", field="password", reason="common")
    if _is_personal(low, personal):
        raise WeakPassword("Пароль із твоїх даних", field="password", reason="personal")
    return raw


def _is_common(low: str) -> bool:
    if len(set(low)) <= 2:  # 11111111, abababab
        return True
    if any(low in s for s in _SEQUENCES):
        return True
    for size in range(1, len(low) // 2 + 1):  # 12341234, qwerqwer
        if len(low) % size == 0 and low[:size] * (len(low) // size) == low and size <= 4:
            return True
    core = _HEAD.sub("", _TAIL.sub("", low))
    return core in _COMMON_WORDS


def _is_personal(low: str, personal: Iterable[str | None]) -> bool:
    """Номер телефону або ім'я з кількома цифрами — перше, що спробує знайомий."""
    digits = re.sub(r"\D", "", low)
    core = _HEAD.sub("", _TAIL.sub("", low))
    for value in personal:
        if not value:
            continue
        own = value.casefold()
        own_digits = re.sub(r"\D", "", own)
        if len(own_digits) >= 9 and len(digits) >= 7 and digits == low.lstrip("+"):
            if own_digits.endswith(digits[-9:]) or digits in own_digits:
                return True
        elif core and core == own:
            return True
    return False
