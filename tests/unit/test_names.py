"""ПІБ один раз, відображуване ім'я — з нього (ADR 0037). Лише вигадані дані."""

from __future__ import annotations

from datetime import date

import pytest

from domovyk.core.errors import InvalidInput
from domovyk.domain.names import default_display_name
from domovyk.modules.users.schemas import PersonalIn
from tests.fakes import PRIVACY_V, TERMS_V, make_fake_services

ME = 71


@pytest.mark.parametrize(
    ("legal", "telegram", "shown"),
    [
        ("Коваль Ірина Петрівна", None, "Ірина"),
        ("Ірина Петрівна Коваль", None, "Ірина"),
        ("Коваль Ілля Ілліч", None, "Ілля"),
        ("Маркович Іван Олегович", None, "Іван"),
        ("Коваль Ірина", None, "Ірина"),
        ("Ірина Коваль", "Ірина", "Ірина"),
        ("Тарас Бойченко", None, "Тарас"),
        ("Бойченко Тарас", "taras_b", "Тарас"),
        ("Коваль Анна-Марія Петрівна", None, "Анна-Марія"),
    ],
)
def test_default_display_name(legal: str, telegram: str | None, shown: str) -> None:
    assert default_display_name(legal, telegram) == shown


async def _register(legal: str = "Коваль Ірина Петрівна"):  # type: ignore[no-untyped-def]
    s, _ = make_fake_services()
    user = await s.users.register(
        ME,
        legal_name=legal,
        terms_version=TERMS_V,
        privacy_version=PRIVACY_V,
        birth_date=date(1995, 5, 12),
    )
    return s, user


async def test_register_keeps_legal_name_private_and_shows_first_name() -> None:
    s, user = await _register("  коваль ірина   петрівна ")
    assert user.display_name == "Ірина"
    profile = await s.users.party_profile(user.id)
    assert profile is not None
    assert "Коваль" not in profile.model_dump_json()
    personal = await s.users.personal(ME)
    assert (personal.legal_name, personal.birth_date) == (
        "Коваль Ірина Петрівна",
        date(1995, 5, 12),
    )


@pytest.mark.parametrize("bad", ["Ірина", "Коваль І. П.", "Коваль 123", "а б"])
async def test_register_rejects_bad_legal_name(bad: str) -> None:
    with pytest.raises(InvalidInput) as e:
        await _register(bad)
    assert e.value.details["field"] == "legal_name"


async def test_display_name_follows_legal_name_until_changed() -> None:
    s, _ = await _register()
    await s.users.update_personal(ME, PersonalIn(legal_name="Коваль Олена Петрівна"))
    user = await s.users.find_by_telegram(ME)
    assert user is not None and user.display_name == "Олена"
    # Своє ім'я зміна ПІБ не чіпає.
    await s.users.update_display_name(ME, "Леся")
    await s.users.update_personal(ME, PersonalIn(legal_name="Бондар Олена Петрівна"))
    user = await s.users.find_by_telegram(ME)
    assert user is not None and user.display_name == "Леся"
