"""«Як тут усе працює»: теми інструкції до квартири (ADR 0062)."""

from __future__ import annotations

from enum import StrEnum


class GuideTopic(StrEnum):
    WIFI = "wifi"
    ENTRANCE = "entrance"  # домофон, під'їзд
    TRASH = "trash"  # смітники: де і який код
    WATER = "water"  # де перекрити воду
    HEATING = "heating"
    ELECTRICITY = "electricity"  # щиток, що робити без світла
    APPLIANCES = "appliances"
    PARKING = "parking"
    CONTACTS = "contacts"  # майстри, консьєрж
    OTHER = "other"  # своя назва; таких може бути кілька


# Теми, де є що ввести: пароль, код домофона чи смітника. Показуємо окремо, щоб копіювати тапом.
TOPICS_WITH_CODE = frozenset(
    {
        GuideTopic.WIFI,
        GuideTopic.ENTRANCE,
        GuideTopic.TRASH,
        GuideTopic.PARKING,
        GuideTopic.OTHER,
    }
)
TEXT_MAX = 500
CODE_MAX = 64
TITLE_MAX = 60
ITEMS_MAX = 20
