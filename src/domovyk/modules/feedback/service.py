"""Публічний інтерфейс модуля feedback: «Написати нам» (FR-BETA-3).

Відгук про сам Домовик іде адмінам сповіщенням: вони бачать його в стрічці застосунку.
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import timedelta

from domovyk.core.clock import Clock
from domovyk.core.errors import Conflict, InvalidInput, ServiceUnavailable
from domovyk.core.tx import TxManager
from domovyk.modules.analytics.service import AnalyticsService, EventName, EventSource
from domovyk.modules.notifications.service import NotificationsService, NotificationType
from domovyk.modules.users.service import UsersService

__all__ = ["FeedbackConfig", "FeedbackService"]

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class FeedbackConfig:
    max_length: int = 2000
    max_per_hour: int = 20  # від однієї людини: захист від розсилки


class FeedbackService:
    def __init__(
        self,
        tx: TxManager,
        users: UsersService,
        notifications: NotificationsService,
        analytics: AnalyticsService,
        clock: Clock,
        config: FeedbackConfig,
    ) -> None:
        self._tx = tx
        self._users = users
        self._notifications = notifications
        self._analytics = analytics
        self._clock = clock
        self._config = config

    async def send(
        self, telegram_uid: int, text: str, *, source: EventSource = EventSource.MINI_APP
    ) -> None:
        """Передати відгук усім активним адмінам. Немає кому — помилка, а не тиша."""
        user = await self._users.require_active(telegram_uid)
        text = text.strip()
        if not text or len(text) > self._config.max_length:
            raise InvalidInput("Порожній або задовгий відгук", field="text")
        admins = await self._users.admin_ids()
        if not admins:
            log.error("Відгук нікому передати: немає активного адміна")
            raise ServiceUnavailable("Немає активного адміна")
        since = self._clock.now() - timedelta(hours=1)
        prefix = f"feedback:{user.id}:"
        async with self._tx.begin() as tx:
            sent = await self._notifications.count_recent(tx, admins[0], prefix, since)
            if sent >= self._config.max_per_hour:
                raise Conflict("Забагато відгуків за годину", reason="too_many")
            message_id = uuid.uuid4()
            for admin_id in admins:
                await self._notifications.enqueue(
                    tx,
                    admin_id,
                    NotificationType.FEEDBACK,
                    {"name": user.display_name, "telegram_uid": user.telegram_uid, "text": text},
                    dedupe_key=f"{prefix}{message_id}:{admin_id}",
                )
            await self._analytics.record(
                tx, EventName.FEEDBACK_SENT, user_id=user.id, source=source
            )
