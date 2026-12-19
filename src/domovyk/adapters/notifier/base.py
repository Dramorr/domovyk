"""Доставка повідомлень користувачу (правило 4). Зараз — Telegram-бот."""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Button:
    """Кнопка під повідомленням: відкрити Mini App (web_app_url) або посилання (url)."""

    text: str
    web_app_url: str | None = None
    url: str | None = None


class NotifierError(Exception):
    """`permanent` — повторювати марно (бот заблоковано, чат не існує)."""

    def __init__(self, message: str, *, permanent: bool = False) -> None:
        super().__init__(message)
        self.permanent = permanent


class Notifier(Protocol):
    async def send_message(
        self, chat_id: int, text: str, buttons: Sequence[Button] = (), *, silent: bool = False
    ) -> None:
        """silent — без звуку (тихі години отримувача, FR-NTF-1)."""
        ...

    async def send_document(
        self, chat_id: int, filename: str, data: bytes, caption: str | None = None
    ) -> int:
        """Повертає ID повідомлення — щоб потім прибрати файл із чату."""
        ...

    async def delete_message(self, chat_id: int, message_id: int) -> None:
        """Telegram дозволяє боту видаляти повідомлення лише перші 48 годин."""
        ...


async def try_delete_message(notifier: Notifier, chat_id: int, message_id: int) -> bool:
    """Прибрати повідомлення з документом. False — тимчасовий збій, варто повторити."""
    try:
        await notifier.delete_message(chat_id, message_id)
    except NotifierError as exc:
        if not exc.permanent:
            return False
        # Уже видалено вручну або минуло 48 годин — повторювати марно.
        log.warning("Копію документа в чаті не видалено: %s", exc)
    return True
