"""Alembic env: async-двигун, URL з налаштувань застосунку."""

from __future__ import annotations

import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy.engine import Connection

# Імпорти ORM-моделей модулів — щоб autogenerate їх бачив. Нові модулі додавай сюди.
import domovyk.modules.analytics.models
import domovyk.modules.auth.models
import domovyk.modules.chat.models
import domovyk.modules.leases.models
import domovyk.modules.moderation.models
import domovyk.modules.notifications.models
import domovyk.modules.properties.models
import domovyk.modules.users.models  # noqa: F401
from domovyk.config import get_settings
from domovyk.core.db import Base, make_engine

config = context.config
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def _database_url() -> str:
    return config.attributes.get("database_url") or get_settings().database_url


def run_migrations_offline() -> None:
    context.configure(url=_database_url(), target_metadata=target_metadata, literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()


def _do_run(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=target_metadata)
    with context.begin_transaction():
        context.run_migrations()


async def run_migrations_online() -> None:
    engine = make_engine(_database_url())
    async with engine.connect() as connection:
        await connection.run_sync(_do_run)
    await engine.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    asyncio.run(run_migrations_online())
