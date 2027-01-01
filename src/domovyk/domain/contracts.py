"""Доменні правила договорів (FR-CTR-1..7). Чиста логіка без I/O.

Договір генерується з погоджених умов оренди; кожна сторона підписує той самий PDF
на порталі Дії. Оренда стає активною, коли прийнято обидва підписи (або орендар
підтвердив «договір поза Домовиком»).
"""

from __future__ import annotations

import hashlib
import json
import re
from datetime import date
from enum import StrEnum
from typing import Any

from domovyk.domain.leases import add_months
from domovyk.domain.names import name_tokens
from domovyk.domain.state_machine import TransitionTable

TEMPLATE_CODE = "lease_v2"
SIGNATURE_MAX_BYTES = 5 * 1024 * 1024  # CTR-SIGN: файл підпису до 5 МБ
EXTERNAL_PDF_MAX_BYTES = 10 * 1024 * 1024  # CTR-EXT: готовий договір до 10 МБ


def contract_kept_until(ended_on: date, months: int) -> date:
    """Останній день, коли договір завершеної оренди ще можна завантажити (FR-CTR-9)."""
    return add_months(ended_on, months)


class ContractSource(StrEnum):
    GENERATED = "generated"
    UPLOADED_EXTERNAL = "uploaded_external"


class ContractStatus(StrEnum):
    DRAFT = "draft"
    SENT = "sent"  # PDF у сторін, чекаємо підписи (або підтвердження орендаря — CTR-EXT)
    PARTIALLY_SIGNED = "partially_signed"
    SIGNED = "signed"
    VOID = "void"  # замінений новою версією, скасований або відхилений


class SignatureCheck(StrEnum):
    NOT_CHECKED = "not_checked"  # розібрали, але автоматично підтвердити не можемо → модератор
    AUTO_OK = "auto_ok"  # підпис перевірено криптографічно, документ і ПІБ збіглися (ADR 0057)
    MISMATCH = "mismatch"  # ПІБ не збігся з довідкою / договором → модератор
    MANUAL_OK = "manual_ok"  # модератор перевірив підпис (наприклад, на czo.gov.ua)
    INVALID = "invalid"  # модератор відхилив — сторона завантажує підпис знову


class PartyRole(StrEnum):
    TENANT = "tenant"
    LANDLORD = "landlord"


CONTRACT = TransitionTable[ContractStatus](
    "contract",
    {
        ContractStatus.DRAFT: frozenset({ContractStatus.SENT, ContractStatus.VOID}),
        ContractStatus.SENT: frozenset(
            {ContractStatus.PARTIALLY_SIGNED, ContractStatus.SIGNED, ContractStatus.VOID}
        ),
        ContractStatus.PARTIALLY_SIGNED: frozenset(
            {ContractStatus.SENT, ContractStatus.SIGNED, ContractStatus.VOID}
        ),
        ContractStatus.SIGNED: frozenset(),
        ContractStatus.VOID: frozenset(),
    },
)

LIVE_STATUSES = frozenset(
    {ContractStatus.DRAFT, ContractStatus.SENT, ContractStatus.PARTIALLY_SIGNED}
)


def accepted_checks(require_moderator: bool) -> frozenset[SignatureCheck]:
    """Які перевірки зараховують підпис: модератор або ще й криптоперевірка (ADR 0057)."""
    if require_moderator:
        return frozenset({SignatureCheck.MANUAL_OK})
    return frozenset({SignatureCheck.AUTO_OK, SignatureCheck.MANUAL_OK})


# ----------------------------------------------------------------- ПІБ сторін


def names_match(a: str | None, b: str | None) -> bool:
    """ПІБ із сертифіката й з договору/довідки: регістр, порядок слів і апостроф не важливі.

    Якщо в одному з імен немає по батькові (2 слова проти 3), достатньо збігу прізвища й імені.
    """
    if not a or not b:
        return False
    ta, tb = name_tokens(a), name_tokens(b)
    if ta == tb:
        return True
    short, long_ = (ta, tb) if len(ta) < len(tb) else (tb, ta)
    return len(short) >= 2 and len(long_) - len(short) == 1 and set(short) <= set(long_)


# Модератор вписує співвласників одним рядком: «Коваль Ірина Петрівна, Коваль Олег Іванович».
_OWNERS_SEPARATOR = re.compile(r"[,;/&]|\s(?:і|й|та)\s", re.IGNORECASE)


def owner_matches(name: str | None, owners: str | None) -> bool:
    """Чи є людина серед власників з довідки: досить збігу з одним із них (FR-PRP-4, п. 5)."""
    if not owners:
        return False
    # Увесь рядок теж пробуємо: «Коваль, Ірина Петрівна» — це одна людина.
    return any(names_match(name, o) for o in (owners, *_OWNERS_SEPARATOR.split(owners)))


# ----------------------------------------------------------- відбиток умов


def conditions_fingerprint(conditions: dict[str, Any]) -> str:
    """Відбиток погоджених умов: змінилися умови — договір треба сформувати заново."""
    canonical = json.dumps(conditions, sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def looks_like_pdf(data: bytes) -> bool:
    return data[:5] == b"%PDF-"
