"""Перевірка файлу підпису (FR-CTR-5, правило 4).

`uapki.py` — повна криптоперевірка (ADR 0057); `diia_portal.py` — лише розбір файлу, коли
бібліотеки UAPKI немає. Пізніше — пряма інтеграція з API Дія.Підпису (FR-CTR-8): новий
адаптер за цим самим інтерфейсом.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal, Protocol

DocumentMatch = Literal["match", "mismatch", "unknown"]
# Точно недійсний: підпис пошкоджено; сертифікат не від надавача з довірчого списку;
# сертифікат відкликано або прострочено.
Rejection = Literal["signature_broken", "signature_untrusted", "certificate_invalid"]


class SignatureParseError(Exception):
    """Файл не схожий на підпис (не CMS/CAdES і не контейнер ASiC)."""


@dataclass(frozen=True)
class SignerInfo:
    """Дані з сертифіката підписувача. РНОКПП — лише для хешування, ніде не зберігається."""

    full_name: str | None
    tax_id: str | None
    is_legal_entity: bool
    issuer: str | None
    serial: str | None
    valid_from: datetime | None
    valid_to: datetime | None


@dataclass(frozen=True)
class SignatureReport:
    container: Literal["cades", "asice"]
    signer: SignerInfo | None
    signed_at: datetime | None
    document_match: DocumentMatch
    digest_algorithm: str | None
    # True — лише коли адаптер справді перевірив підпис криптографічно (ланцюг, статус).
    crypto_verified: bool = False
    rejected: Rejection | None = None
    signatures_count: int = 1
    notes: list[str] = field(default_factory=list)


class SignatureVerifier(Protocol):
    async def inspect(self, signature: bytes, document: bytes) -> SignatureReport:
        """Розібрати підпис і звірити його з документом, який мали підписати."""
        ...
