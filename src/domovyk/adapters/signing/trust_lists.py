"""Довірчі списки ЦЗО: які надавачі електронних підписів справжні (ADR 0057).

Список підписаний, і підпис звіряє UAPKI за `trust_list_signers.crt`, тож підмінити його
дорогою чи на диску не вийде. Тут — лише завантажити й тримати свіжу копію.
"""

from __future__ import annotations

import asyncio
import logging
import time
from pathlib import Path

import httpx

log = logging.getLogger(__name__)

TRUST_LIST_URLS = (
    "https://czo.gov.ua/download/tl/TL-UA-DSTU.xml",  # ДСТУ 4145
    "https://czo.gov.ua/download/tl/TL-UA.xml",  # ECDSA і RSA
)
_MAX_BYTES = 30 * 1024 * 1024
_RETRY_SECONDS = 600  # сайт лежить — не чекаємо на нього при кожному підписі


class TrustLists:
    def __init__(
        self,
        directory: Path,
        *,
        refresh_hours: int = 24,
        urls: tuple[str, ...] = TRUST_LIST_URLS,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._dir = directory
        self._max_age = refresh_hours * 3600
        self._urls = urls
        self._transport = transport
        self._lock = asyncio.Lock()
        self._failed_at: dict[str, float] = {}

    async def files(self) -> list[Path] | None:
        """Шляхи до всіх списків; None — якогось немає зовсім."""
        async with self._lock:
            paths = [await self._file(url) for url in self._urls]
        ready = [p for p in paths if p is not None]
        return ready if len(ready) == len(self._urls) else None

    async def _file(self, url: str) -> Path | None:
        path = self._dir / url.rsplit("/", 1)[-1]
        exists = path.is_file()
        if exists and time.time() - path.stat().st_mtime < self._max_age:
            return path
        if time.monotonic() - self._failed_at.get(url, float("-inf")) > _RETRY_SECONDS:
            try:
                await self._download(url, path)
                self._failed_at.pop(url, None)
                return path
            except (httpx.HTTPError, OSError, ValueError) as exc:
                self._failed_at[url] = time.monotonic()
                log.warning("Довірчий список %s не оновився: %s", path.name, type(exc).__name__)
        return path if exists else None

    async def _download(self, url: str, path: Path) -> None:
        async with httpx.AsyncClient(timeout=20, transport=self._transport) as client:
            response = await client.get(url)
            response.raise_for_status()
        data = response.content
        if len(data) > _MAX_BYTES or b"TrustServiceStatusList" not in data:
            raise ValueError("Це не довірчий список")
        self._dir.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(".tmp")
        temporary.write_bytes(data)
        temporary.replace(path)
