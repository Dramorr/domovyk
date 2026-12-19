"""Довідник вулиць міста з OpenStreetMap (© учасники OpenStreetMap, ODbL) для підказок адреси.

    uv run python scripts/import_streets.py lviv Львів

Пише src/domovyk/adapters/streets/data/<код міста>.txt — по вулиці на рядок. Запускати раз на
кілька місяців або коли додаємо місто.
"""

from __future__ import annotations

import sys
from pathlib import Path

import httpx

from domovyk.domain.properties import display_street, street_key

OVERPASS = "https://overpass-api.de/api/interpreter"
DATA = Path(__file__).parent.parent / "src" / "domovyk" / "adapters" / "streets" / "data"
QUERY = """
[out:json][timeout:120];
area["boundary"="administrative"]["place"~"^(city|town)$"]["name"="{name}"]->.a;
(
  way(area.a)["highway"]["name"];
  nwr(area.a)["place"="square"]["name"];
);
out tags;
"""


def main(code: str, name: str) -> None:
    response = httpx.post(
        OVERPASS,
        data={"data": QUERY.format(name=name)},
        headers={"User-Agent": "Domovyk/0.1"},
        timeout=180,
    )
    response.raise_for_status()
    streets: dict[str, str] = {}
    for item in response.json()["elements"]:
        tags = item.get("tags", {})
        raw = tags.get("name:uk") or tags.get("name") or ""
        shown = display_street(raw)
        if shown == raw.strip() or not 4 <= len(shown) <= 100:
            continue  # без типу вулиці: назви доріжок, мостів, станцій
        streets.setdefault(street_key(shown), shown)
    if not streets:
        raise SystemExit("OpenStreetMap нічого не повернув: перевір назву міста")
    DATA.mkdir(exist_ok=True)
    lines = sorted(streets.values(), key=lambda s: s.split(" ", 1)[1])
    (DATA / f"{code}.txt").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(f"{code}: {len(lines)} вулиць")


if __name__ == "__main__":
    main(*sys.argv[1:3])
