"""Підказки вулиць зі свого довідника (ADR 0034)."""

from __future__ import annotations

import pytest

from domovyk.adapters.streets.bundled import BundledStreets

streets = BundledStreets()


@pytest.mark.parametrize("query", ["болг", "вул. Болг", "Болгарська, 3"])
def test_suggests_by_prefix(query: str) -> None:
    assert "вул. Болгарська" in streets.suggest(query, city_code="lviv")


def test_type_stays_in_front_and_limit_holds() -> None:
    assert "просп. Свободи" in streets.suggest("свободи", city_code="lviv")
    assert len(streets.suggest("мик", city_code="lviv", limit=3)) == 3


def test_unknown_street_or_city_is_empty() -> None:
    assert streets.suggest("неіснуюча", city_code="lviv") == []
    assert streets.suggest("болг", city_code="atlantis") == []
    assert streets.suggest("вул.", city_code="lviv") == []
