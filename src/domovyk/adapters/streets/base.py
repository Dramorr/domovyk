"""Довідник вулиць для підказок адреси (правило 4, ADR 0034).

Геокодер приймає 1 запит на секунду — підказувати ним під час набору не можна.
Реалізація — `bundled.py`: списки з OpenStreetMap поруч із кодом, по файлу на місто.
"""

from __future__ import annotations

from typing import Protocol


class StreetDirectory(Protocol):
    def suggest(self, query: str, *, city_code: str, limit: int = 8) -> list[str]:
        """Вулиці міста («вул. Болгарська»), що відповідають набраному. Немає — порожньо."""
        ...
