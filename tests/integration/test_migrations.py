"""Міграції на реальному PostgreSQL + PostGIS (testcontainers). Потрібен Docker."""

from __future__ import annotations

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, create_engine, text

pytestmark = pytest.mark.integration


def test_upgrade_downgrade_upgrade(migrated_url: str, pg_url: str) -> None:
    cfg = Config("alembic.ini")
    cfg.attributes["database_url"] = migrated_url

    engine = create_engine(pg_url)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT 1 FROM pg_extension WHERE extname='postgis'")).scalar()
        assert conn.execute(text("SELECT to_regclass('public.users')")).scalar()

    command.downgrade(cfg, "base")
    with engine.connect() as conn:
        assert conn.execute(text("SELECT to_regclass('public.users')")).scalar() is None
    command.upgrade(cfg, "0027")
    _seed_before_0028(engine)
    command.upgrade(cfg, "0038")
    with engine.begin() as conn:
        conn.execute(text("UPDATE users SET legal_name = 'Ірина Петрівна Коваль'"))
    command.upgrade(cfg, "head")
    with engine.connect() as conn:  # ПІБ одним рядком стало трьома полями
        names = conn.execute(text("SELECT last_name, first_name, middle_name FROM users")).one()
    assert tuple(names) == ("Коваль", "Ірина", "Петрівна")
    with engine.connect() as conn:
        comfort = conn.execute(text("SELECT details -> 'comfort' FROM properties")).scalar()
        status = conn.execute(text("SELECT status FROM listings")).scalar()
    assert comfort == ["shower", "water_heater"]  # «Гаряча вода: бойлер» стала зручністю
    assert status == "blocked"  # автор забанений
    with engine.connect() as conn:  # «лише котів» стало «котик чи песик до 10 кг»
        pets = conn.execute(text("SELECT details ->> 'pets' FROM properties")).scalar()
        offer = conn.execute(text("SELECT terms ->> 'pets' FROM rent_offers")).scalar()
    assert pets == "small_dogs" and offer == "small_dogs"
    with engine.connect() as conn:  # оренди за заявкою вже немає — заявку закрито
        app = conn.execute(text("SELECT status FROM applications")).scalar()
        last = conn.execute(text("SELECT to_status FROM application_status_history")).scalar()
    assert app == "withdrawn" and last == "withdrawn"
    command.downgrade(cfg, "0038")
    with engine.connect() as conn:
        legal = conn.execute(text("SELECT legal_name FROM users")).scalar()
    assert legal == "Коваль Ірина Петрівна"
    command.downgrade(cfg, "base")
    command.upgrade(cfg, "head")
    engine.dispose()


def _seed_before_0028(engine: Engine) -> None:
    """Вигадані дані до міграції: квартира з бойлером і оголошення забаненого власника."""
    with engine.begin() as conn:
        user = conn.execute(
            text("INSERT INTO users (display_name, status) VALUES ('Тест', 'banned') RETURNING id")
        ).scalar()
        building = conn.execute(
            text(
                "INSERT INTO buildings (city_code, street, house_number, normalized_key) "
                "VALUES ('lviv', 'вул. Тестова', '1', 'lviv|вул тестова|1') RETURNING id"
            )
        ).scalar()
        prop = conn.execute(
            text(
                "INSERT INTO properties (owner_user_id, building_id, apartment_number, "
                "apartment_number_norm, rooms, details) VALUES (:u, :b, '1', '1', 1, "
                '\'{"hot_water": "electric_boiler", "comfort": ["shower"], "pets": "cats"}\') '
                "RETURNING id"
            ),
            {"u": user, "b": building},
        ).scalar()
        conn.execute(
            text(
                "INSERT INTO rent_offers (property_id, rent_amount, pay_method, terms) "
                "VALUES (:p, 9000, 'cash', '{\"pets\": \"cats\"}')"
            ),
            {"p": prop},
        )
        unit = conn.execute(
            text("INSERT INTO units (property_id, name) VALUES (:p, 'Усе') RETURNING id"),
            {"p": prop},
        ).scalar()
        conn.execute(
            text(
                "INSERT INTO listings (unit_id, created_by, price_amount, status, "
                "owner_declaration_at, published_at) VALUES (:n, :u, 9000, 'active', now(), now())"
            ),
            {"n": unit, "u": user},
        )
        conn.execute(
            text(
                "INSERT INTO applications (listing_id, tenant_user_id, status, expires_at) "
                "SELECT id, created_by, 'lease_created', now() FROM listings"
            )
        )
