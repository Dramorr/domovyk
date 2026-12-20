"""DTO модуля moderation."""

from __future__ import annotations

import uuid
from datetime import datetime
from enum import StrEnum
from typing import Any

from pydantic import BaseModel


class AuditAction(StrEnum):
    ROLE_BOOTSTRAP = "role.bootstrap"
    ROLE_GRANT = "role.grant"
    ROLE_REVOKE = "role.revoke"
    BAN_CREATE = "ban.create"
    BAN_LIFT = "ban.lift"
    ACCOUNT_DELETE = "account.delete"
    OWNERSHIP_APPROVE = "ownership.approve"
    OWNERSHIP_REJECT = "ownership.reject"
    OWNERSHIP_DEV_BYPASS = "ownership.dev_bypass"
    PROPERTY_DELETE = "property.delete"
    PROPERTY_CLOSE = "property.close"  # система прибрала неперевірений об'єкт (ADR 0024)
    SIGNATURE_APPROVE = "signature.approve"
    SIGNATURE_REJECT = "signature.reject"
    LISTING_BLOCK = "listing.block"
    LISTING_UNBLOCK = "listing.unblock"


class RiskSignal(StrEnum):
    """Типи сигналів ризику (risk_signals.signal_type, FR-LST-5, FR-PRP-2)."""

    REREGISTRATION_ATTEMPT = "reregistration_attempt"
    DUPLICATE_ADDRESS = "duplicate_address"
    SIGNATURE_MISMATCH = "signature_mismatch"  # ПІБ у підписі ≠ довідка / договір (FR-CTR-5)
    BANNED_SIGNER = "banned_signer"  # РНОКПП із підпису є в бан-листі
    COMMISSION_KEYWORDS = "commission_keywords"  # «ріелторські» слова в оголошенні (FR-LST-5)
    DUPLICATE_PHOTOS = "duplicate_photos"  # ті самі фото в чужому об'єкті
    MANY_ADDRESSES = "many_addresses"  # багато оголошень на різних адресах за короткий час


class BanIdentifiers(BaseModel):
    """Ідентифікатори для бану/перевірки. Телефон і РНОКПП — лише як HMAC-хеші."""

    telegram_uid: str | None = None
    phone_hash: str | None = None
    identity_hash: str | None = None

    def is_empty(self) -> bool:
        return not (self.telegram_uid or self.phone_hash or self.identity_hash)


class BanOut(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID | None
    reason: str
    created_at: datetime


class AuditEntry(BaseModel):
    actor_id: uuid.UUID | None
    action: str
    entity_type: str
    entity_id: str
    details: dict[str, Any]
