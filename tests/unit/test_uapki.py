"""Криптоперевірка підпису справжньою бібліотекою UAPKI (ADR 0057).

Сертифікати вигадані: власний тестовий ЦСК замість довірчого списку ЦЗО. Без бібліотеки
(`scripts/get_uapki.py`) тести пропускаються, але в CI і в Docker вона є завжди.
"""

from __future__ import annotations

import os
import threading
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import pkcs7
from cryptography.x509.oid import NameOID

from domovyk.adapters.signing.diia_portal import signature_der
from domovyk.adapters.signing.trust_lists import TrustLists
from domovyk.adapters.signing.uapki import UapkiVerifier, _list_signers
from tests.signing_fixtures import FAKE_TAX_ID, asice, cades

LIBRARY = Path(os.environ.get("UAPKI_DIR") or Path(__file__).parents[2] / "vendor/uapki")
needs_library = pytest.mark.skipif(
    not os.environ.get("UAPKI_DIR") and not LIBRARY.is_dir(),
    reason="Немає UAPKI: uv run python scripts/get_uapki.py",
)
NAME = "Коваль Ірина Петрівна"
PDF = b"%PDF-1.7 contract"
NOW = datetime.now(UTC)  # бібліотека дивиться на справжній годинник

Signer = tuple[x509.Certificate, ec.EllipticCurvePrivateKey]


def _issue(
    name: str,
    issuer: Signer | None = None,
    *,
    crl: str | None = None,
    serial: int | None = None,
    expired: bool = False,
) -> Signer:
    """Сертифікат людини від `issuer` або, без нього, самопідписаний ЦСК."""
    key = ec.generate_private_key(ec.SECP256R1())
    attrs = [x509.NameAttribute(NameOID.COMMON_NAME, name)]
    if issuer is not None:
        attrs.append(x509.NameAttribute(NameOID.SERIAL_NUMBER, f"TINUA-{FAKE_TAX_ID}"))
    subject = x509.Name(attrs)
    ca = issuer is None
    parent = issuer[1] if issuer else key
    builder = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer[0].subject if issuer else subject)
        .public_key(key.public_key())
        .serial_number(serial or x509.random_serial_number())
        .not_valid_before(NOW - timedelta(days=30))
        .not_valid_after(NOW + timedelta(days=-1 if expired else 30))
        .add_extension(x509.BasicConstraints(ca, None), True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), False)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(parent.public_key()), False
        )
        .add_extension(
            x509.KeyUsage(not ca, not ca, False, False, False, ca, ca, False, False), True
        )
    )
    if crl:
        point = x509.DistributionPoint([x509.UniformResourceIdentifier(crl)], None, None, None)
        builder = builder.add_extension(x509.CRLDistributionPoints([point]), False)
    return builder.sign(parent, hashes.SHA256()), key


def _sign(
    signer: Signer, *, detached: bool = False, extra: tuple[x509.Certificate, ...] = ()
) -> bytes:
    certificate, key = signer
    builder = pkcs7.PKCS7SignatureBuilder().set_data(PDF)
    builder = builder.add_signer(certificate, key, hashes.SHA256())
    for other in extra:
        builder = builder.add_certificate(other)
    options = [pkcs7.PKCS7Options.Binary]
    if detached:
        options.append(pkcs7.PKCS7Options.DetachedSignature)
    return builder.sign(serialization.Encoding.DER, options)


class Authority:
    """Тестовий ЦСК, що роздає список відкликаних сертифікатів на 127.0.0.1."""

    def __init__(self) -> None:
        self.ca = _issue("Тестовий ЦСК")
        self.revoked: list[int] = []
        self.signed_by = self.ca  # ким підписано список відкликаних
        self.requests = 0
        authority = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                authority.requests += 1
                body = authority.crl()
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format: str, *args: object) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}/ca.crl"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def crl(self) -> bytes:
        certificate, key = self.signed_by
        builder = (
            x509.CertificateRevocationListBuilder()
            .issuer_name(certificate.subject)
            .last_update(NOW - timedelta(hours=1))
            .next_update(NOW + timedelta(days=5))
            .add_extension(x509.CRLNumber(1), False)
            .add_extension(
                x509.AuthorityKeyIdentifier.from_issuer_public_key(key.public_key()), False
            )
        )
        for serial in self.revoked:
            builder = builder.add_revoked_certificate(
                x509.RevokedCertificateBuilder()
                .serial_number(serial)
                .revocation_date(NOW - timedelta(hours=2))
                .build()
            )
        return builder.sign(key, hashes.SHA256()).public_bytes(serialization.Encoding.DER)


class NoLists(TrustLists):
    def __init__(self, files: list[Path] | None) -> None:
        self._ready = files

    async def files(self) -> list[Path] | None:
        return self._ready


@pytest.fixture
def authority() -> Iterator[Authority]:
    authority = Authority()
    yield authority
    authority.server.shutdown()
    authority.server.server_close()


@pytest.fixture
def verifier(authority: Authority) -> UapkiVerifier:
    root = authority.ca[0].public_bytes(serialization.Encoding.DER)
    return UapkiVerifier(LIBRARY, NoLists([]), trusted_certs=(root,))


@needs_library
@pytest.mark.parametrize("detached", [True, False])
async def test_genuine_signature(
    authority: Authority, verifier: UapkiVerifier, detached: bool
) -> None:
    person = _issue(NAME, authority.ca, crl=authority.url)
    report = await verifier.inspect(_sign(person, detached=detached), PDF)
    assert report.crypto_verified and report.rejected is None
    assert report.document_match == "match"
    assert report.signer is not None
    assert (report.signer.full_name, report.signer.tax_id) == (NAME, FAKE_TAX_ID)


@needs_library
async def test_revoked_and_expired(authority: Authority, verifier: UapkiVerifier) -> None:
    revoked = _issue(NAME, authority.ca, crl=authority.url)
    authority.revoked.append(revoked[0].serial_number)
    expired = _issue(NAME, authority.ca, crl=authority.url, expired=True)
    for person in (revoked, expired):
        report = await verifier.inspect(_sign(person), PDF)
        assert (report.crypto_verified, report.rejected) == (False, "certificate_invalid")


@needs_library
async def test_fake_authority_with_same_name(authority: Authority, verifier: UapkiVerifier) -> None:
    """Вигаданий ЦСК з власним списком відкликаних: бібліотека сама каже TOTAL-VALID."""
    fake = _issue("Тестовий ЦСК")
    authority.signed_by = fake
    forged = _sign(_issue(NAME, fake, crl=authority.url), extra=(fake[0],))
    report = await verifier.inspect(forged, PDF)
    assert (report.crypto_verified, report.rejected) == (False, "signature_untrusted")
    assert authority.requests == 0  # за адресами з чужого сертифіката не ходимо


@needs_library
async def test_self_signed(verifier: UapkiVerifier) -> None:
    for detached in (True, False):
        report = await verifier.inspect(cades(PDF, NAME, detached=detached), PDF)
        assert (report.crypto_verified, report.rejected) == (False, "signature_untrusted")


@needs_library
async def test_tampered_signature(authority: Authority, verifier: UapkiVerifier) -> None:
    from asn1crypto import cms

    data = _sign(_issue(NAME, authority.ca, crl=authority.url))
    value = cms.ContentInfo.load(data)["content"]["signer_infos"][0]["signature"].native
    broken = bytearray(data)
    broken[data.rindex(value) + len(value) - 1] ^= 1
    report = await verifier.inspect(bytes(broken), PDF)
    assert (report.crypto_verified, report.rejected) == (False, "signature_broken")


@needs_library
async def test_other_document(authority: Authority, verifier: UapkiVerifier) -> None:
    person = _issue(NAME, authority.ca, crl=authority.url)
    for detached in (True, False):
        report = await verifier.inspect(_sign(person, detached=detached), b"%PDF other")
        assert report.document_match == "mismatch" and not report.crypto_verified


@needs_library
async def test_name_comes_from_checked_certificate(
    authority: Authority, verifier: UapkiVerifier
) -> None:
    """У файл доклали чужий сертифікат з тим самим видавцем і номером."""
    person = _issue("Сидоренко Олег Іванович", authority.ca, crl=authority.url)
    decoy_ca = _issue("Тестовий ЦСК")
    decoy = _issue(NAME, decoy_ca, serial=person[0].serial_number)
    report = await verifier.inspect(_sign(person, extra=(decoy[0],)), PDF)
    assert not report.crypto_verified and report.rejected == "signature_broken"


@needs_library
async def test_unknown_goes_to_moderator(authority: Authority, verifier: UapkiVerifier) -> None:
    """Видавець не відповідає або це .asice: не приймаємо, але й не відхиляємо."""
    silent = _issue(NAME, authority.ca, crl="http://127.0.0.1:9/none.crl")
    for data in (_sign(silent), asice(PDF, NAME)):
        report = await verifier.inspect(data, PDF)
        assert not report.crypto_verified and report.rejected is None
        assert report.document_match == "match"


async def test_without_lists_or_library(tmp_path: Path) -> None:
    for lists in (NoLists(None), NoLists([])):
        report = await UapkiVerifier(tmp_path, lists).inspect(cades(PDF, NAME), PDF)
        assert not report.crypto_verified and report.rejected is None


def test_signature_der_accepts_base64() -> None:
    import base64

    data = cades(PDF, NAME)
    assert signature_der(data) == signature_der(base64.encodebytes(data)) == data


def test_pinned_list_signers() -> None:
    import base64

    from asn1crypto import x509 as asn1

    signers = [asn1.Certificate.load(base64.b64decode(c)) for c in _list_signers()]
    assert len(signers) == 2
    assert all(c["tbs_certificate"]["validity"]["not_after"].native.year == 2028 for c in signers)


# ------------------------------------------------------------ довірчі списки

LIST = b"<?xml version='1.0'?><TrustServiceStatusList/>"


def _lists(directory: Path, answers: list[httpx.Response]) -> TrustLists:
    transport = httpx.MockTransport(lambda _: answers.pop(0))
    return TrustLists(directory, urls=("https://czo.example/TL.xml",), transport=transport)


async def test_lists_are_cached(tmp_path: Path) -> None:
    answers = [httpx.Response(200, content=LIST)]
    lists = _lists(tmp_path / "trust", answers)
    first = await lists.files()
    assert first == [tmp_path / "trust" / "TL.xml"] and first[0].read_bytes() == LIST
    assert await lists.files() == first and not answers


async def test_stale_list_survives_outage(tmp_path: Path) -> None:
    path = tmp_path / "TL.xml"
    path.write_bytes(LIST)
    os.utime(path, (0, 0))
    answers = [httpx.Response(503)]
    lists = _lists(tmp_path, answers)
    assert await lists.files() == [path]
    assert await lists.files() == [path]  # вдруге одразу не питаємо
    assert path.read_bytes() == LIST


async def test_garbage_is_not_a_list(tmp_path: Path) -> None:
    lists = _lists(tmp_path, [httpx.Response(200, content=b"<html>maintenance</html>")])
    assert await lists.files() is None
    assert not (tmp_path / "TL.xml").exists()
