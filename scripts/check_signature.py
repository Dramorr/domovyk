"""Чи приймає Домовик цей підпис сам, без модератора (ADR 0057).

    uv run python scripts/get_uapki.py
    uv run python scripts/check_signature.py "C:/шлях/до/договір.pdf.p7s" ["C:/шлях/до/договір.pdf"]

Без PDF перевіряється підпис під тим документом, який лежить усередині файлу.
Файл нікуди не йде. З мережі — лише довірчі списки ЦЗО, а коли в підписі немає доказів
чинності сертифіката — ще й запит до його видавця. Друкує без ПІБ і номерів.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

from domovyk.adapters.signing.base import SignatureParseError
from domovyk.adapters.signing.diia_portal import embedded_document
from domovyk.adapters.signing.trust_lists import TrustLists
from domovyk.adapters.signing.uapki import UapkiVerifier

VENDOR = Path(__file__).parents[1] / "vendor"


async def main(signature: bytes, document: bytes | None) -> int:
    try:
        document = document or embedded_document(signature)
        if document is None:
            print("Документа всередині немає — додай PDF другим параметром.")
            return 1
        verifier = UapkiVerifier(VENDOR / "uapki", TrustLists(VENDOR / "trust-lists"))
        report = await verifier.inspect(signature, document)
    except SignatureParseError as exc:
        print(f"Не читається: {exc}")
        return 1
    signer = report.signer
    print(f"Підпис справжній: {'так' if report.crypto_verified else 'НЕ ПІДТВЕРДЖЕНО'}")
    print(f"Документ: {report.document_match}, формат: {report.container}")
    print(f"Відхилено: {report.rejected or 'ні'}; примітки: {', '.join(report.notes) or 'немає'}")
    if signer is not None:
        print(f"ПІБ прочитано: {'так' if signer.full_name else 'НІ'}")
        print(f"РНОКПП прочитано: {'так' if signer.tax_id else 'НІ'}")
        print(f"Печатка організації: {'так' if signer.is_legal_entity else 'ні'}")
        print(f"Видавець: {signer.issuer}")
    return 0 if report.crypto_verified else 1


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
    if len(sys.argv) not in (2, 3):
        sys.exit(__doc__)
    files = [Path(p).read_bytes() for p in sys.argv[1:]]
    sys.exit(asyncio.run(main(files[0], files[1] if len(files) == 2 else None)))
