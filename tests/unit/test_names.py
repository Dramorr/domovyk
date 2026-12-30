"""Прізвище, ім'я, по батькові — трьома полями; іншим видно лише ім'я (ADR 0037, ADR 0054)."""

from __future__ import annotations

import importlib.util
from datetime import date
from pathlib import Path

import pytest

from domovyk.core.errors import InvalidInput
from domovyk.domain.names import clean_name_part, full_name
from domovyk.domain.users import clean_email
from domovyk.modules.users.schemas import PersonalIn
from tests.fakes import PRIVACY_V, TERMS_V, make_fake_services, named

ME = 71


def test_clean_name_part() -> None:
    assert clean_name_part("  коваль ", "last_name") == "Коваль"
    assert clean_name_part("Д’Артаньян", "last_name") == "Д'Артаньян"
    assert clean_name_part("квітка-основ'яненко", "last_name") == "Квітка-основ'яненко"
    assert clean_name_part("Лі", "last_name") == "Лі"
    for bad in ("", "К", "І.", "Коваль 3", "<b>", "а" * 39, "О Генрі"):
        with pytest.raises(InvalidInput) as e:
            clean_name_part(bad, "last_name")
        assert e.value.details["field"] == "last_name"


def test_full_name_skips_missing_patronymic() -> None:
    assert full_name("Коваль", "Ірина", "Петрівна") == "Коваль Ірина Петрівна"
    assert full_name("Коваль", "Ірина", None) == "Коваль Ірина"
    assert full_name(None, "Ірина", None) is None


def test_clean_email() -> None:
    assert clean_email(" Olena@Example.TEST ") == "Olena@example.test"
    for bad in ("olena", "a@b", "a b@example.test", "@example.test", "a@.test"):
        with pytest.raises(InvalidInput):
            clean_email(bad)


@pytest.mark.parametrize(
    ("legal", "shown", "parts"),
    [
        ("Коваль Ірина Петрівна", "Ірина", ("Коваль", "Ірина", "Петрівна")),
        ("Ірина Петрівна Коваль", "Ірина", ("Коваль", "Ірина", "Петрівна")),
        ("Маркович Іван Олегович", "Ваня", ("Маркович", "Іван", "Олегович")),
        ("Ірина Коваль", "Ірина", ("Коваль", "Ірина", None)),
        ("Коваль Ірина", "Іра", ("Коваль", "Ірина", None)),
        ("Мельник Алі Огли", "Алі", ("Мельник", "Алі", "Огли")),
        ("Нечуй Левицький Іван Семенович", "Іван", ("Нечуй Левицький", "Іван", "Семенович")),
        ("Ірина", "Ірина", (None, "Ірина", None)),
    ],
)
def test_migration_splits_old_names(
    legal: str, shown: str, parts: tuple[str | None, str, str | None]
) -> None:
    path = Path("migrations/versions/20261230_0039_own_login.py")
    spec = importlib.util.spec_from_file_location("own_login", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.split_name(legal, shown) == parts


async def _register(full: str = "Коваль Ірина Петрівна"):  # type: ignore[no-untyped-def]
    s, _ = make_fake_services()
    user = await s.users.register(
        ME,
        **named(full).model_dump(include={"last_name", "first_name", "middle_name"}),
        terms_version=TERMS_V,
        privacy_version=PRIVACY_V,
        birth_date=date(1995, 5, 12),
    )
    return s, user


async def test_register_keeps_surname_private_and_shows_first_name() -> None:
    s, user = await _register("коваль ірина петрівна")
    assert user.display_name == "Ірина" and user.has_name
    profile = await s.users.party_profile(user.id)
    assert profile is not None
    assert "Коваль" not in profile.model_dump_json()
    me = await s.users.personal(ME)
    assert (me.last_name, me.first_name, me.middle_name) == ("Коваль", "Ірина", "Петрівна")
    assert await s.users.legal_name(user.id) == "Коваль Ірина Петрівна"


async def test_name_cannot_be_cleared() -> None:
    s, _ = await _register("Коваль Ірина")
    for bad in (PersonalIn(), PersonalIn(last_name="Коваль"), PersonalIn(first_name="Ірина")):
        with pytest.raises(InvalidInput):
            await s.users.update_personal(ME, bad)


async def test_display_name_follows_first_name_until_changed() -> None:
    s, _ = await _register()
    await s.users.update_personal(ME, named("Коваль Олена Петрівна"))
    user = await s.users.find_by_telegram(ME)
    assert user is not None and user.display_name == "Олена"
    # Своє ім'я для інших зміна ПІБ не чіпає.
    await s.users.update_display_name(ME, "Леся")
    await s.users.update_personal(ME, named("Бондар Ольга"))
    user = await s.users.find_by_telegram(ME)
    assert user is not None and user.display_name == "Леся"
