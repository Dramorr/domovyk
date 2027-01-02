"""Спільний Postgres+PostGIS для інтеграційних тестів (testcontainers). Потрібен Docker."""

from __future__ import annotations

import shutil
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime

import pytest
from alembic import command
from alembic.config import Config
from cryptography.fernet import Fernet
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from domovyk.adapters.geocoder.manual import ManualGeocoder
from domovyk.adapters.images.pillow import PillowImageProcessor
from domovyk.adapters.receipts.pdf import PdfReceiptReader
from domovyk.adapters.signing.diia_portal import DiiaPortalVerifier
from domovyk.adapters.streets.bundled import BundledStreets
from domovyk.container import (
    Services,
    wire_applications,
    wire_auth,
    wire_cleanup,
    wire_contracts,
    wire_guards,
    wire_listings,
)
from domovyk.core.clock import FixedClock
from domovyk.core.crypto import Cipher
from domovyk.core.db import make_engine, make_sessionmaker
from domovyk.core.tx import SqlTxManager
from domovyk.modules.analytics.repository import SqlEventsRepository
from domovyk.modules.analytics.service import AnalyticsService
from domovyk.modules.applications.repository import SqlApplicationsRepository
from domovyk.modules.applications.service import ApplicationsConfig, ApplicationsService
from domovyk.modules.auth.repository import SqlAuthRepository
from domovyk.modules.auth.service import AuthConfig, AuthService
from domovyk.modules.chat.repository import SqlChatRepository
from domovyk.modules.chat.service import ChatService
from domovyk.modules.contracts.repository import SqlContractsRepository
from domovyk.modules.contracts.service import ContractsConfig, ContractsService
from domovyk.modules.feedback.service import FeedbackConfig, FeedbackService
from domovyk.modules.guide.repository import SqlGuideRepository
from domovyk.modules.guide.service import GuideService
from domovyk.modules.leases.repository import SqlLeasesRepository
from domovyk.modules.leases.service import LeasesConfig, LeasesService
from domovyk.modules.listings.repository import SqlListingsRepository
from domovyk.modules.listings.service import ListingsConfig, ListingsService
from domovyk.modules.moderation.repository import SqlModerationRepository
from domovyk.modules.moderation.service import ModerationService
from domovyk.modules.movein.repository import SqlMoveInRepository
from domovyk.modules.movein.service import MoveInConfig, MoveInService
from domovyk.modules.notifications.repository import SqlNotificationsRepository
from domovyk.modules.notifications.service import NotificationsService
from domovyk.modules.overview.service import OverviewService
from domovyk.modules.payments.repository import SqlPaymentsRepository
from domovyk.modules.payments.service import PaymentsConfig, PaymentsService
from domovyk.modules.properties.repository import SqlPropertiesRepository
from domovyk.modules.properties.service import PropertiesConfig, PropertiesService
from domovyk.modules.search.repository import SqlSearchRepository
from domovyk.modules.search.service import SearchConfig, SearchService
from domovyk.modules.showings.repository import SqlShowingsRepository
from domovyk.modules.showings.service import ShowingsConfig, ShowingsService
from domovyk.modules.users.repository import SqlUsersRepository
from domovyk.modules.users.service import UsersService
from domovyk.modules.utilities.repository import SqlUtilitiesRepository
from domovyk.modules.utilities.service import UtilitiesConfig, UtilitiesService
from tests.fakes import fake_config
from tests.fakes_contracts import FakePdfRenderer
from tests.fakes_properties import FakeNotifier, MemoryStorage


@pytest.fixture(scope="session")
def pg_url() -> Iterator[str]:
    """URL з драйвером psycopg (синхронний) — для alembic-тестів і перевірок."""
    if shutil.which("docker") is None:
        pytest.skip("Docker недоступний")
    try:
        from testcontainers.community.postgres import PostgresContainer
    except ImportError:
        from testcontainers.postgres import PostgresContainer

    with PostgresContainer("postgis/postgis:16-3.5", driver="psycopg") as pg:
        yield pg.get_connection_url()


@pytest.fixture(scope="session")
def migrated_url(pg_url: str) -> str:
    async_url = pg_url.replace("+psycopg", "+asyncpg")
    cfg = Config("alembic.ini")
    cfg.attributes["database_url"] = async_url
    command.upgrade(cfg, "head")
    return async_url


@pytest.fixture
async def engine(migrated_url: str) -> AsyncIterator[AsyncEngine]:
    eng = make_engine(migrated_url)
    yield eng
    async with eng.begin() as conn:
        await conn.execute(
            text(
                "TRUNCATE notification_preferences, conversation_reads, messages, "
                "conversations, lease_invites, lease_members, leases, "
                "notifications, risk_signals, verification_documents, "
                "user_verifications, units, properties, buildings, "
                "events, audit_log, bans, user_consents, tenant_profiles, "
                "login_attempts, phone_confirmations, "
                "auth_identities, users RESTART IDENTITY CASCADE"
            )
        )
    await eng.dispose()


@pytest.fixture
def users(engine: AsyncEngine) -> UsersService:
    clock = FixedClock(datetime(2026, 11, 4, 12, 0, tzinfo=UTC))
    tx = SqlTxManager(make_sessionmaker(engine))
    moderation = ModerationService(SqlModerationRepository, clock)
    analytics = AnalyticsService(SqlEventsRepository)
    return UsersService(tx, SqlUsersRepository, moderation, analytics, clock, fake_config())


@pytest.fixture
def it_clock() -> FixedClock:
    return FixedClock(datetime(2026, 11, 5, 12, 0, tzinfo=UTC))


@pytest.fixture
def services(engine: AsyncEngine, it_clock: FixedClock) -> Services:
    """Усі сервіси на справжньому Postgres; зовнішнє (сховище, Telegram) — фейки."""
    tx = SqlTxManager(make_sessionmaker(engine))
    moderation = ModerationService(SqlModerationRepository, it_clock)
    analytics = AnalyticsService(SqlEventsRepository)
    users = UsersService(tx, SqlUsersRepository, moderation, analytics, it_clock, fake_config())
    notifications = NotificationsService(tx, SqlNotificationsRepository, users, it_clock)
    properties = PropertiesService(
        tx,
        SqlPropertiesRepository,
        users,
        moderation,
        analytics,
        notifications,
        ManualGeocoder(),
        MemoryStorage(),
        it_clock,
        PropertiesConfig(),
        notifier=FakeNotifier(),
        images=PillowImageProcessor(),
        streets=BundledStreets(),
    )
    chat = ChatService(SqlChatRepository)
    leases = LeasesService(
        tx,
        SqlLeasesRepository,
        users,
        properties,
        chat,
        notifications,
        Cipher(Fernet.generate_key().decode()),
        it_clock,
        LeasesConfig(hmac_secret="test-hmac-secret"),
    )
    contracts = ContractsService(
        tx,
        SqlContractsRepository,
        users,
        properties,
        leases,
        chat,
        notifications,
        moderation,
        MemoryStorage(),
        FakePdfRenderer(),
        DiiaPortalVerifier(),
        it_clock,
        ContractsConfig(hmac_secret="test-hmac-secret"),
        notifier=FakeNotifier(),
    )
    payments = PaymentsService(
        tx,
        SqlPaymentsRepository,
        users,
        leases,
        chat,
        notifications,
        MemoryStorage(),
        it_clock,
        PaymentsConfig(),
        notifier=FakeNotifier(),
        receipts=PdfReceiptReader(),
    )
    utilities = UtilitiesService(
        tx,
        SqlUtilitiesRepository,
        users,
        properties,
        leases,
        notifications,
        MemoryStorage(),
        it_clock,
        UtilitiesConfig(),
        images=PillowImageProcessor(),
    )
    listings = ListingsService(
        tx,
        SqlListingsRepository,
        users,
        properties,
        leases,
        moderation,
        notifications,
        analytics,
        it_clock,
        ListingsConfig(),
    )
    search = SearchService(
        tx,
        SqlSearchRepository,
        users,
        properties,
        listings,
        notifications,
        analytics,
        it_clock,
        SearchConfig(),
    )
    showings = ShowingsService(
        tx, SqlShowingsRepository, users, listings, it_clock, ShowingsConfig()
    )
    applications = ApplicationsService(
        tx,
        SqlApplicationsRepository,
        users,
        properties,
        listings,
        leases,
        showings,
        chat,
        notifications,
        analytics,
        it_clock,
        ApplicationsConfig(),
    )
    wire_guards(users, properties, leases)
    auth = AuthService(
        tx, SqlAuthRepository, users, it_clock, AuthConfig(hmac_secret="test-hmac-secret")
    )
    wire_contracts(users, leases, contracts)
    wire_listings(users, properties, leases, listings)
    listings.set_published_hook(search.on_published)
    leases.set_cancelled_hook(applications.on_lease_cancelled)
    wire_applications(listings, showings, applications)
    guide = GuideService(
        tx,
        SqlGuideRepository,
        properties,
        leases,
        Cipher(Fernet.generate_key().decode()),
        it_clock,
    )
    movein = MoveInService(
        tx,
        SqlMoveInRepository,
        leases,
        notifications,
        MemoryStorage(),
        PillowImageProcessor(),
        it_clock,
        MoveInConfig(),
    )
    wire_auth(users, auth, guide)
    wire_cleanup(properties, leases, contracts, guide, movein)
    return Services(
        users=users,
        auth=auth,
        moderation=moderation,
        analytics=analytics,
        notifications=notifications,
        properties=properties,
        chat=chat,
        leases=leases,
        contracts=contracts,
        payments=payments,
        utilities=utilities,
        listings=listings,
        search=search,
        showings=showings,
        applications=applications,
        feedback=FeedbackService(tx, users, notifications, analytics, it_clock, FeedbackConfig()),
        guide=guide,
        movein=movein,
        overview=OverviewService(
            properties,
            listings,
            applications,
            leases,
            contracts,
            payments,
            utilities,
            guide,
            movein,
            clock=it_clock,
        ),
    )
