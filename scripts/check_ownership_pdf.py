"""Чи читає Домовик цю довідку про власність (ADR 0055). Файл нікуди не йде.

    uv run python scripts/check_ownership_pdf.py "C:/шлях/до/довідки.pdf"

Друкує лише, які поля прочиталися: ні ПІБ, ні адреси, ні номерів. Вивід можна показувати.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

from domovyk.adapters.ownership.drrp import DrrpExtractReader
from domovyk.domain.ownership import parse_registry_address

_STATE = {True: "є", False: "немає", None: "не прочитано"}


def _yes(ok: object) -> str:
    return "так" if ok else "НІ"


async def main(data: bytes) -> int:
    extract = await DrrpExtractReader().read(data)
    if extract is None:
        print("Не схоже на довідку з реєстру або файл не читається (скан?).")
        return 1
    print(f"Прочитано до кінця: {_yes(extract.complete)}")
    print(f"Номер і дата: {_yes(extract.number and extract.formed_at)}")
    print(f"Пошук: {'за особою' if extract.by_person else 'за об’єктом'}")
    print(f"Арешт чи заборона: {_STATE[extract.encumbered]}")
    print(f"Іпотека: {_STATE[extract.mortgaged]}")
    print(f"Об'єктів: {len(extract.objects)}")
    for number, item in enumerate(extract.objects, start=1):
        address = parse_registry_address(item.address or "")
        print(f"  {number}. Реєстр: {item.registry.value}, тип: {_yes(item.kind)}")
        print(f"     Адреса: {_yes(item.address)}, розібрана: {_yes(address)}")
        print(f"     Місто: {_yes(address and address.city)}")
        print(f"     Незрозуміла частина в адресі: {'є' if address and address.extra else 'немає'}")
        shares = sum(1 for o in item.owners if o.share)
        print(f"     Власників: {len(item.owners)}, з часткою: {shares}")
    print(f"Невідомі підписи полів: {', '.join(extract.unknown_labels) or 'немає'}")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    sys.exit(asyncio.run(main(Path(sys.argv[1]).read_bytes())))
