"""Окремий процес, що перевіряє один підпис бібліотекою UAPKI (ADR 0057).

Запит — JSON у stdin, відповідь — JSON у stdout. Чому не в процесі API:
- бібліотека написана на C++ і розбирає чужий файл: якщо вона впаде, API живе далі;
- сертифікати з чужого підпису лишаються в її кеші й впливали б на наступні перевірки.

Статусу `TOTAL-VALID` самого по собі замало: його дістає й підпис від вигаданого ЦСК
(поле `trusted` кореня тоді false). Тому ланцюг до довіреного сертифіката проходимо самі,
і лише після цього дозволяємо мережу — адреси OCSP/СВС беруться з сертифіката.
"""

from __future__ import annotations

import base64
import ctypes
import json
import os
import sys
from pathlib import Path
from typing import Any

_BROKEN = {"INVALID_DIGEST", "VERIFY_FAILED"}
_NO_CHAIN = {"CERT_NOT_FOUND", "CERT_CHAIN_NOT_FOUND"}


class Library:
    def __init__(self, directory: str) -> None:
        path = Path(directory).resolve()
        if sys.platform == "win32":
            os.add_dll_directory(str(path))
            self._lib = ctypes.CDLL(str(path / "uapki.dll"))
        else:
            self._lib = ctypes.CDLL(str(path / "libuapki.so.2"))
        self._lib.process.argtypes = [ctypes.c_char_p]
        self._lib.process.restype = ctypes.c_void_p
        self._lib.json_free.argtypes = [ctypes.c_void_p]
        self._lib.json_free.restype = None

    def call(self, method: str, **parameters: Any) -> dict[str, Any]:
        request = json.dumps({"method": method, "parameters": parameters}).encode()
        pointer = self._lib.process(request)
        if not pointer:
            return {"errorCode": -1, "error": "NO_RESPONSE", "result": {}}
        try:
            answer: dict[str, Any] = json.loads(ctypes.string_at(pointer).decode())
            return answer
        finally:
            self._lib.json_free(pointer)


def _answer(verdict: str, reason: str | None = None, **extra: Any) -> dict[str, Any]:
    return {"verdict": verdict, "reason": reason, **extra}


def _start(lib: Library, request: dict[str, Any], *, offline: bool) -> bool:
    """Чи прийнято всі довірчі списки. Підпис кожного списку звіряє сама бібліотека."""
    started = lib.call(
        "INIT",
        certCache={"trustedCerts": request.get("trusted_certs", [])},
        crlCache={},
        trustListCache={"trustListSignerCerts": request["list_signers"]},
        offline=offline,
    )
    if started["errorCode"]:
        raise RuntimeError(f"INIT: {started.get('error')}")
    accepted = [
        lib.call("ADD_TRUST_LIST", bytes=base64.b64encode(Path(p).read_bytes()).decode())
        for p in request["lists"]
    ]
    return all(not a["errorCode"] for a in accepted)


def _all_roots_trusted(info: dict[str, Any]) -> bool:
    """І в позначок часу та відповідей OCSP: за їхніми адресами теж підемо в мережу."""
    roots = [c for c in info.get("certificateChain", []) if c["entity"] == "ROOT"]
    return bool(roots) and all(c["trusted"] for c in roots)


def _signer_trusted(info: dict[str, Any]) -> bool:
    """Чи веде ланцюг підписувача до довіреного сертифіката."""
    chain = {c["subjectCertId"]: c for c in info.get("certificateChain", [])}
    current = chain.get(info.get("signerCertId", ""))
    for _ in range(len(chain)):
        if current is None or current["statusSignature"] != "VALID":
            return False
        current = chain.get(current.get("issuerCertId", ""))
        if current is not None and current["trusted"]:
            return True
    return False


def _valid(info: dict[str, Any]) -> bool:
    return (
        info["status"] == "TOTAL-VALID"
        and info["statusSignature"] == "VALID"
        and _signer_trusted(info)
        and _all_roots_trusted(info)
    )


def check(lib: Library, request: dict[str, Any]) -> dict[str, Any]:
    signature = {"bytes": request["signature"], "content": request["document"]}

    def verify(kind: str) -> dict[str, Any]:
        return lib.call("VERIFY", signature=signature, options={"validationType": kind})

    lists_ok = _start(lib, request, offline=True)
    untrusted = (
        _answer("rejected", "signature_untrusted")
        if lists_ok
        else _answer("unknown", "trust_list_refused")
    )
    first = verify("CHAIN")
    error = first.get("error") if first["errorCode"] else None
    if error in _BROKEN:
        return _answer("rejected", "signature_broken")
    if error in _NO_CHAIN:
        return untrusted
    if error:
        return _answer("unknown", error)
    infos = first["result"]["signatureInfos"]
    if len(infos) != 1:
        return _answer("unknown", "several_signatures")
    info = infos[0]
    content = first["result"].get("content", {}).get("bytes")
    if content is not None and base64.b64decode(content) != base64.b64decode(request["document"]):
        return _answer("other_document")
    if not info["validDigests"]:
        return _answer("rejected", "signature_broken") if content else _answer("other_document")
    if not info["validSignatures"] or info["status"] == "TOTAL-FAILED":
        return _answer("rejected", "signature_broken")
    if not _signer_trusted(info):
        return untrusted
    if not _all_roots_trusted(info):
        return _answer("unknown", "timestamp_untrusted")
    if info["statusSignature"] != "VALID":
        return _answer("unknown", info["statusSignature"])

    # Сертифікат чинний? Підпис із Дії (CAdES-X Long) має всі докази в собі; інакше питаємо ЦСК.
    for offline in (True, False):
        if not offline:
            lib.call("DEINIT")
            _start(lib, request, offline=False)
        full = verify("FULL")
        if full["errorCode"]:
            continue
        info = full["result"]["signatureInfos"][0]
        if _valid(info):
            certificate = lib.call("GET_CERT", certId=info["signerCertId"])
            return _answer(
                "valid",
                certificate=certificate["result"]["bytes"],
                format=info["signatureFormat"],
            )
        signer = next(
            (c for c in info.get("certificateChain", []) if c["entity"] == "SIGNER"), None
        )
        if signer and signer["statusValidation"] in ("INVALID", "EXPIRED"):
            return _answer("rejected", "certificate_invalid")
    return _answer("unknown", "certificate_status")


def main() -> None:
    request = json.load(sys.stdin)
    answer = check(Library(request["library"]), request)
    sys.stdout.write(json.dumps(answer))


if __name__ == "__main__":
    main()
