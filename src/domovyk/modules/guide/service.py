"""Публічний інтерфейс модуля guide: «Як тут усе працює» (ADR 0062).

Інструкція належить квартирі й переживає орендарів. Тут паролі й коди дверей, тому вміст
лежить зашифрованим і не потрапляє ні в логи, ні в тексти помилок.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import Callable
from datetime import datetime

from domovyk.core.clock import Clock, to_kyiv
from domovyk.core.crypto import Cipher
from domovyk.core.errors import InvalidInput, NotFound
from domovyk.core.text import clean_text
from domovyk.core.tx import Tx, TxManager
from domovyk.domain.guide import (
    CODE_MAX,
    ITEMS_MAX,
    TEXT_MAX,
    TITLE_MAX,
    TOPICS_WITH_CODE,
    GuideTopic,
)
from domovyk.domain.leases import LeaseStatus
from domovyk.modules.guide.repository import GuideRecord, GuideRepository
from domovyk.modules.guide.schemas import GuideIn, GuideItem, GuideOut
from domovyk.modules.leases.service import LeaseOut, LeasesService
from domovyk.modules.properties.service import PropertiesService

__all__ = ["GuideIn", "GuideItem", "GuideOut", "GuideService"]


class GuideService:
    def __init__(
        self,
        tx: TxManager,
        repo: Callable[[Tx], GuideRepository],
        properties: PropertiesService,
        leases: LeasesService,
        cipher: Cipher,
        clock: Clock,
    ) -> None:
        self._tx = tx
        self._repo = repo
        self._properties = properties
        self._leases = leases
        self._cipher = cipher
        self._clock = clock

    async def for_property(self, telegram_uid: int, property_id: uuid.UUID) -> GuideOut:
        """Інструкція очима власника."""
        await self._properties.get_mine(telegram_uid, property_id)
        return self._out(property_id, await self._record(property_id), can_edit=True)

    async def save(self, telegram_uid: int, property_id: uuid.UUID, data: GuideIn) -> GuideOut:
        """Власник замінює інструкцію цілком."""
        prop = await self._properties.get_mine(telegram_uid, property_id)
        items = _clean(data.items)
        async with self._tx.begin() as tx:
            # Ще раз і під замком: акаунт чи квартиру могли видалити, доки ми сюди дійшли.
            await self._properties.lock_owned(tx, prop.owner_user_id, property_id)
            repo = self._repo(tx)
            if items:
                raw = [i.model_dump(mode="json", exclude_none=True) for i in items]
                secret = self._cipher.encrypt(json.dumps(raw, ensure_ascii=False))
                await repo.put(property_id, secret, self._clock.now())
            else:
                await repo.delete(property_id)
            record = await repo.get(property_id)
        return self._out(property_id, record, can_edit=True)

    async def for_lease(self, telegram_uid: int, lease_id: uuid.UUID) -> GuideOut:
        """Очима учасника оренди: орендарям — лише поки оренда чинна."""
        lease = await self._leases.get(telegram_uid, lease_id)
        if lease.my_role == "landlord":  # архівована квартира — NotFound: інструкції вже немає
            return await self.for_property(telegram_uid, lease.property_id)
        if not self._open_to_tenant(lease):
            raise NotFound("Інструкція зараз недоступна")
        return self._out(lease.property_id, await self._record(lease.property_id), can_edit=False)

    async def updated_at(self, telegram_uid: int, lease_id: uuid.UUID) -> datetime | None:
        """Для рядка на аркуші оренди. None — показувати нічого."""
        try:
            lease = await self._leases.get(telegram_uid, lease_id)
        except NotFound:
            return None
        if lease.my_role != "landlord" and not self._open_to_tenant(lease):
            return None
        record = await self._record(lease.property_id)
        return record.updated_at if record else None

    async def erase(self, tx: Tx, property_id: uuid.UUID) -> None:
        """Квартиру архівують: рядок лишається для історії оренд, а паролі й коди — ні."""
        await self._repo(tx).delete(property_id)

    async def erase_for_owner(self, tx: Tx, user_id: uuid.UUID) -> None:
        """Власник видаляє акаунт: квартири лишаються для історії, паролі й коди — ні."""
        for property_id in await self._properties.property_ids_of_owner(tx, user_id):
            await self._repo(tx).delete(property_id)

    def _open_to_tenant(self, lease: LeaseOut) -> bool:
        """До дня заїзду коди дверей ще не потрібні, після завершення — вже не можна."""
        return (
            lease.status in (LeaseStatus.ACTIVE, LeaseStatus.ENDING)
            and lease.start_date <= to_kyiv(self._clock.now()).date()
        )

    async def _record(self, property_id: uuid.UUID) -> GuideRecord | None:
        async with self._tx.begin() as tx:
            return await self._repo(tx).get(property_id)

    def _out(
        self, property_id: uuid.UUID, record: GuideRecord | None, *, can_edit: bool
    ) -> GuideOut:
        raw = json.loads(self._cipher.decrypt(record.items_enc)) if record else []
        return GuideOut(
            property_id=property_id,
            can_edit=can_edit,
            items=[GuideItem.model_validate(i) for i in raw],
            updated_at=record.updated_at if record else None,
        )


def _clean(items: list[GuideItem]) -> list[GuideItem]:
    """Порожнє відкидаємо мовчки, решту перевіряємо. Вмісту в помилках немає."""
    out: list[GuideItem] = []
    seen: set[GuideTopic] = set()
    for item in items:
        text = clean_text(item.text, "text", TEXT_MAX)
        code = clean_text(item.code, "code", CODE_MAX)
        title = clean_text(item.title, "title", TITLE_MAX)
        if text is None and code is None:
            continue
        if code is not None and item.topic not in TOPICS_WITH_CODE:
            raise InvalidInput("У цій темі коду немає", field="code", reason="not_allowed")
        if item.topic is not GuideTopic.OTHER:
            title = None  # назва в теми вже є
            if item.topic in seen:
                raise InvalidInput("Тема вже є", field="topic", reason="duplicate")
        elif title is None:
            raise InvalidInput("Назви пункт", field="title", reason="required")
        seen.add(item.topic)
        out.append(GuideItem(topic=item.topic, title=title, text=text, code=code))
    if len(out) > ITEMS_MAX:
        raise InvalidInput("Забагато пунктів", field="items", reason="too_many")
    return out
