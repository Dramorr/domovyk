"""DTO модуля guide — те, що повертає й приймає service.py."""

from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel

from domovyk.domain.guide import GuideTopic


class GuideItem(BaseModel):
    """Один пункт інструкції. Крім «Свого», кожна тема — не більше одного разу."""

    # Довжину перевіряє сервіс: помилка схеми повернула б сам код у тілі відповіді.

    topic: GuideTopic
    title: str | None = None  # лише для other
    text: str | None = None
    code: str | None = None  # лише TOPICS_WITH_CODE


class GuideIn(BaseModel):
    """Уся інструкція цілком: порядок у списку — порядок на екрані."""

    items: list[GuideItem]


class GuideOut(BaseModel):
    property_id: uuid.UUID
    can_edit: bool
    items: list[GuideItem]
    updated_at: datetime | None
