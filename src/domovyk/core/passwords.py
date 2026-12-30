"""Хеш пароля: scrypt зі стандартної бібліотеки (ADR 0054). Сам пароль ніде не зберігаємо.

Параметри лежать у самому рядку хешу, тож їх можна підняти, не ламаючи старих паролів.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os

# OWASP: N=2^14, r=8, p=5 — той самий запас, що й N=2^17, p=1, але 16 МБ пам'яті, а не 128.
_LOG_N, _R, _P = 14, 8, 5
_MAXMEM = 64 * 1024 * 1024


def _derive(password: str, salt: bytes, log_n: int, r: int, p: int) -> bytes:
    return hashlib.scrypt(
        password.encode(), salt=salt, n=1 << log_n, r=r, p=p, maxmem=_MAXMEM, dklen=32
    )


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    key = _derive(password, salt, _LOG_N, _R, _P)
    parts = [base64.b64encode(x).decode() for x in (salt, key)]
    return f"scrypt${_LOG_N}${_R}${_P}${parts[0]}${parts[1]}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, log_n, r, p, salt, key = stored.split("$")
        if scheme != "scrypt":
            return False
        expected = base64.b64decode(key)
        actual = _derive(password, base64.b64decode(salt), int(log_n), int(r), int(p))
    except ValueError:
        return False
    return hmac.compare_digest(actual, expected)
