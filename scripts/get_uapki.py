"""Завантажити бібліотеку UAPKI для криптоперевірки підписів (ADR 0057).

    uv run python scripts/get_uapki.py            # у vendor/uapki
    python scripts/get_uapki.py /opt/uapki        # у Dockerfile

Офіційний реліз з GitHub; сума SHA-256 закріплена тут — інший файл не приймемо.
Лише стандартна бібліотека: у Dockerfile скрипт працює до встановлення залежностей.
"""

from __future__ import annotations

import hashlib
import io
import platform
import re
import sys
import urllib.request
import zipfile
from pathlib import Path

VERSION = "2.0.19"
_URL = "https://github.com/specinfo-ua/UAPKI/releases/download/v{v}/uapki-v{v}-{name}.zip"
_BUILDS = {
    ("linux", "x86_64"): (
        "linux-x64-glibc",
        "a1fe57c1c03fd67984f1161e014d685fced7565358967a43fde721f9f7b41dec",
    ),
    ("linux", "aarch64"): (
        "linux-arm64-glibc",
        "0e1c09dd173359669abf9e834347db269d793bce3ca7701dd5e5b7e143f48335",
    ),
    ("windows", "amd64"): (
        "windows-amd64-signed",
        "75b3e942a1e4719b6acade6583afdc9462dbe9c89a41225f7caf9dfe35a05133",
    ),
}
# Лише перевірка: модулі роботи з приватними ключами (cm-*) не беремо.
_LIBRARY = re.compile(r"^(?:(uapki[cf]?\.dll)|(libuapki[cf]?\.so\.\d+)(?:\.\d+)*)$")


def main(target: Path) -> None:
    system = (platform.system().lower(), platform.machine().lower())
    if system not in _BUILDS:
        sys.exit(f"Немає збірки UAPKI для {system}")
    name, digest = _BUILDS[system]
    with urllib.request.urlopen(_URL.format(v=VERSION, name=name), timeout=120) as response:  # noqa: S310
        data = response.read()
    if hashlib.sha256(data).hexdigest() != digest:
        sys.exit("Сума SHA-256 не збіглася — файл не чіпаю")
    target.mkdir(parents=True, exist_ok=True)
    count = 0
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for item in archive.namelist():
            found = _LIBRARY.match(item.rsplit("/", 1)[-1])
            if found:
                (target / (found.group(1) or found.group(2))).write_bytes(archive.read(item))
                count += 1
    if count != 3:
        sys.exit(f"В архіві мало бути 3 бібліотеки, а є {count}")
    print(f"UAPKI {VERSION} ({name}) -> {target}")


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parents[1] / "vendor/uapki")
