"""Криптографічна перевірка підпису бібліотекою UAPKI (FR-CTR-5, ADR 0057).

Розбір файлу — від `DiiaPortalVerifier`; зверху — сам підпис, ланцюг до надавача з довірчого
списку ЦЗО і чинність сертифіката. Підписувача беремо з того сертифіката, яким підпис справді
перевірено: у файл можна докласти ще один, на чуже ім'я.

Не вдалося перевірити (контейнер .asice, немає списків, ЦСК не відповідає) — `crypto_verified`
лишається False, і вирішує модератор. Відхиляємо лише те, що точно недійсне.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import re
import subprocess
import sys
from dataclasses import replace
from pathlib import Path
from typing import Any

from asn1crypto import x509

from domovyk.adapters.signing.base import SignatureReport
from domovyk.adapters.signing.diia_portal import DiiaPortalVerifier, signature_der, signer_info
from domovyk.adapters.signing.trust_lists import TrustLists

log = logging.getLogger(__name__)

_PEM = re.compile(r"-----BEGIN CERTIFICATE-----(.+?)-----END CERTIFICATE-----", re.S)
_TIMEOUT = 60  # секунд; зі списками з диска й доказами в підписі вистачає однієї-двох
_PARALLEL = 2
# Секретів застосунку цьому процесу не передаємо: лише те, без чого не стартує Python.
_ENV = ("PATH", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR", "LANG")


def _list_signers() -> list[str]:
    text = Path(__file__).with_name("trust_list_signers.crt").read_text(encoding="utf-8")
    return ["".join(body.split()) for body in _PEM.findall(text)]


class UapkiVerifier:
    def __init__(
        self, library: Path, lists: TrustLists, *, trusted_certs: tuple[bytes, ...] = ()
    ) -> None:
        self._library = library
        self._lists = lists
        self._trusted = [base64.b64encode(c).decode() for c in trusted_certs]  # лише для тестів
        self._signers = _list_signers()
        self._parser = DiiaPortalVerifier()
        self._slots = asyncio.Semaphore(_PARALLEL)

    async def inspect(self, signature: bytes, document: bytes) -> SignatureReport:
        report = await self._parser.inspect(signature, document)
        if report.container != "cades" or report.document_match == "mismatch":
            return report
        lists = await self._lists.files()
        if lists is None:
            return _unknown(report, "trust_list_unavailable")
        request = {
            "library": str(self._library),
            "lists": [str(p) for p in lists],
            "list_signers": self._signers,
            "trusted_certs": self._trusted,
            "signature": base64.b64encode(signature_der(signature)).decode(),
            "document": base64.b64encode(document).decode(),
        }
        async with self._slots:
            answer = await asyncio.to_thread(_run, request)
        match answer["verdict"]:
            case "valid":
                certificate = x509.Certificate.load(base64.b64decode(answer["certificate"]))
                return replace(
                    report,
                    signer=signer_info(certificate),
                    document_match="match",
                    crypto_verified=True,
                )
            case "rejected":
                return replace(report, rejected=answer["reason"])
            case "other_document":
                return replace(report, document_match="mismatch")
        return _unknown(report, str(answer["reason"]))


def _unknown(report: SignatureReport, reason: str) -> SignatureReport:
    log.warning("Підпис не перевірено криптографічно: %s", reason)
    return replace(report, notes=[*report.notes, f"crypto:{reason}"])


def _run(request: dict[str, Any]) -> dict[str, Any]:
    env = {k: v for k in _ENV if (v := os.environ.get(k))}
    try:
        done = subprocess.run(
            [sys.executable, "-I", "-m", "domovyk.adapters.signing.uapki_process"],
            input=json.dumps(request).encode(),
            capture_output=True,
            timeout=_TIMEOUT,
            env=env,
            check=True,
        )
        answer: dict[str, Any] = json.loads(done.stdout)
        return answer
    except subprocess.TimeoutExpired:
        return {"verdict": "unknown", "reason": "timeout"}
    except subprocess.CalledProcessError as exc:
        last = exc.stderr.decode(errors="replace").strip().splitlines()[-1:]
        log.error("Перевірка підпису впала (код %s): %s", exc.returncode, " ".join(last)[:300])
        return {"verdict": "unknown", "reason": "crashed"}
    except (OSError, ValueError):
        return {"verdict": "unknown", "reason": "no_answer"}
