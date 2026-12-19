"""Вулиці з OpenStreetMap (© учасники OpenStreetMap, ODbL): data/<код міста>.txt.

Оновити чи додати місто — `scripts/import_streets.py`.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from domovyk.domain.properties import street_key

_DATA = Path(__file__).parent / "data"


def _words(street: str) -> list[str]:
    """Слова назви без типу вулиці: «просп. Свободи» → ['свободи']."""
    return street_key(street).replace("-", " ").split()[1:]


@lru_cache(maxsize=32)
def _load(city_code: str) -> tuple[tuple[str, tuple[str, ...]], ...]:
    path = _DATA / f"{city_code}.txt"
    if not path.is_file():
        return ()
    names = path.read_text(encoding="utf-8").splitlines()
    return tuple((name, tuple(_words(name))) for name in names if name)


class BundledStreets:
    def suggest(self, query: str, *, city_code: str, limit: int = 8) -> list[str]:
        wanted = _words(query.split(",")[0])
        if not wanted:
            return []
        found = [
            # Спершу ті, де назва починається з набраного: «Шевч» → Шевченка, а не Тараса Шевченка.
            (not words[0].startswith(wanted[0]), len(words), name)
            for name, words in _load(city_code)
            if words and all(any(w.startswith(q) for w in words) for q in wanted)
        ]
        return [name for *_, name in sorted(found)[:limit]]
