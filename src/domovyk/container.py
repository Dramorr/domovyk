"""Контейнер залежностей: тут обираються реалізації репозиторіїв і адаптерів (правило 4)."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy.ext.asyncio import AsyncEngine

from domovyk.adapters.geocoder.base import Geocoder
from domovyk.adapters.geocoder.manual import ManualGeocoder
from domovyk.adapters.geocoder.nominatim import NominatimGeocoder
from domovyk.adapters.images.pillow import PillowImageProcessor
from domovyk.adapters.notifier.telegram import TelegramNotifier
from domovyk.adapters.ownership.drrp import DrrpExtractReader
from domovyk.adapters.pdf.weasy import WeasyPrintRenderer
from domovyk.adapters.receipts.pdf import PdfReceiptReader
from domovyk.adapters.signing.base import SignatureVerifier
from domovyk.adapters.signing.diia_portal import DiiaPortalVerifier
from domovyk.adapters.signing.trust_lists import TrustLists
from domovyk.adapters.signing.uapki import UapkiVerifier
from domovyk.adapters.storage.encrypted import EncryptedFileStorage
from domovyk.adapters.storage.local import LocalFileStorage
from domovyk.adapters.streets.bundled import BundledStreets
from domovyk.config import Settings
from domovyk.core.clock import Clock, system_clock
from domovyk.core.crypto import Cipher
from domovyk.core.db import make_engine, make_sessionmaker
from domovyk.core.tx import SqlTxManager, Tx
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
from domovyk.modules.users.service import UsersConfig, UsersService
from domovyk.modules.utilities.repository import SqlUtilitiesRepository
from domovyk.modules.utilities.service import UtilitiesConfig, UtilitiesService


@dataclass
class Services:
    users: UsersService
    auth: AuthService
    moderation: ModerationService
    analytics: AnalyticsService
    notifications: NotificationsService
    properties: PropertiesService
    chat: ChatService
    leases: LeasesService
    contracts: ContractsService
    payments: PaymentsService
    utilities: UtilitiesService
    listings: ListingsService
    search: SearchService
    showings: ShowingsService
    applications: ApplicationsService
    feedback: FeedbackService
    guide: GuideService
    movein: MoveInService
    overview: OverviewService


def users_config(settings: Settings) -> UsersConfig:
    return UsersConfig(
        hmac_secret=settings.hmac_secret.get_secret_value(),
        admin_telegram_ids=frozenset(settings.admin_telegram_ids),
        terms_version=settings.terms_version,
        privacy_version=settings.privacy_version,
        terms_url=settings.terms_url,
        privacy_url=settings.privacy_url,
        min_age=settings.user_min_age,
        online_seconds=settings.user_online_seconds,
    )


def auth_config(settings: Settings) -> AuthConfig:
    return AuthConfig(
        hmac_secret=settings.hmac_secret.get_secret_value(),
        password_min_length=settings.password_min_length,
        session_ttl_days=settings.session_ttl_days,
        login_max_attempts=settings.login_max_attempts,
        login_ip_max_attempts=settings.login_ip_max_attempts,
        login_window_minutes=settings.login_window_minutes,
        phone_confirmation_hours=settings.phone_confirmation_hours,
    )


def properties_config(settings: Settings) -> PropertiesConfig:
    return PropertiesConfig(
        dev_skip_ownership_check=settings.dev_skip_ownership_check and settings.is_dev,
        allow_self_review=settings.is_dev,
        max_document_bytes=settings.ownership_doc_max_mb * 1024 * 1024,
        chat_copy_hours=settings.moderator_chat_copy_hours,
        unverified_ttl_days=settings.unverified_property_ttl_days,
        completeness_medium_from=settings.profile_medium_from,
        completeness_high_from=settings.profile_high_from,
        listing_min_completeness=settings.listing_min_completeness,
        default_city=settings.default_city,
    )


def contracts_config(settings: Settings) -> ContractsConfig:
    return ContractsConfig(
        hmac_secret=settings.hmac_secret.get_secret_value(),
        require_moderator=settings.contracts_require_moderator,
        allow_self_review=settings.is_dev,
        diia_sign_url=settings.diia_sign_url,
        retention_months=settings.contract_retention_months,
        chat_copy_hours=settings.moderator_chat_copy_hours,
    )


def wire_auth(users: UsersService, auth: AuthService, guide: GuideService) -> None:
    """Видалений акаунт лишається без пароля, сесій і кодів від своїх квартир (FR-USR-5)."""

    async def forget(tx: Tx, user_id: uuid.UUID) -> None:
        await auth.forget(tx, user_id)
        await guide.erase_for_owner(tx, user_id)

    users.set_deleted_hook(forget)


def wire_contracts(users: UsersService, leases: LeasesService, contracts: ContractsService) -> None:
    """Договір формується з погоджених умов і йде за ПІБ із профілю."""
    users.set_renamed_hook(contracts.on_renamed)
    leases.set_agreed_hook(contracts.form_if_ready)


def wire_cleanup(
    properties: PropertiesService,
    leases: LeasesService,
    contracts: ContractsService,
    guide: GuideService,
    movein: MoveInService,
) -> None:
    """Що каскад БД не прибере: файли стертої оренди й інструкція архівованої квартири."""

    async def purge_lease_files(lease_id: uuid.UUID) -> None:
        await contracts.delete_files_for_lease(lease_id)
        await movein.delete_files_for_lease(lease_id)

    leases.set_purge_hook(purge_lease_files)
    properties.set_archived_hook(guide.erase)


def wire_guards(users: UsersService, properties: PropertiesService, leases: LeasesService) -> None:
    """Заборони видаляти акаунт і об'єкт з живою орендою — без циклічних імпортів модулів."""
    users.set_delete_guard(leases.has_open_leases)
    properties.set_release_hook(leases.release_property)


def wire_listings(
    users: UsersService,
    properties: PropertiesService,
    leases: LeasesService,
    listings: ListingsService,
) -> None:
    """Оренда ховає оголошення, підписана — робить «здано»; бан автора блокує оголошення."""
    leases.set_opened_hook(listings.on_units_opened)
    leases.set_released_hook(listings.on_units_released)
    leases.set_rented_hook(listings.on_units_rented)
    users.set_ban_hooks(listings.on_author_banned, listings.on_author_unbanned)
    leases.set_offer_hook(listings.on_offer_changed)
    properties.set_listing_guard(listings.guard_property_delete)


def wire_applications(
    listings: ListingsService, showings: ShowingsService, applications: ApplicationsService
) -> None:
    """Здане, заблоковане чи зняте оголошення закриває заявки; календар повідомляє орендарів."""
    listings.set_rented_hook(applications.on_listings_rented)
    listings.set_blocked_hook(applications.on_listings_blocked)
    listings.set_closed_hook(applications.on_listings_closed)
    showings.set_cancelled_hook(applications.on_slot_cancelled)
    showings.set_opened_hook(applications.on_times_opened)


def signature_verifier(settings: Settings) -> SignatureVerifier:
    """Без бібліотеки UAPKI файл лише розбираємо, і підпис іде модератору (ADR 0057)."""
    if not settings.uapki_dir:
        return DiiaPortalVerifier()
    lists = TrustLists(
        Path(settings.storage_dir) / "trust-lists", refresh_hours=settings.trust_list_refresh_hours
    )
    return UapkiVerifier(Path(settings.uapki_dir), lists)


def make_geocoder(settings: Settings) -> Geocoder:
    if settings.geocoder == "manual":
        return ManualGeocoder()
    return NominatimGeocoder(settings.nominatim_url)


class Container:
    """Справжні залежності: PostgreSQL, геокодер, сховище файлів, Telegram."""

    def __init__(self, settings: Settings, clock: Clock = system_clock) -> None:
        settings.require("hmac_secret", "fernet_key")
        self.settings = settings
        self.engine: AsyncEngine = make_engine(settings.database_url)
        tx = SqlTxManager(make_sessionmaker(self.engine))
        self.geocoder = make_geocoder(settings)
        cipher = Cipher(settings.fernet_key.get_secret_value())
        storage = EncryptedFileStorage(LocalFileStorage(settings.storage_dir), cipher)
        token = settings.telegram_bot_token.get_secret_value()
        self.notifier = TelegramNotifier.from_token(token) if token else None

        analytics = AnalyticsService(SqlEventsRepository)
        moderation = ModerationService(SqlModerationRepository, clock)
        images = PillowImageProcessor()
        users = UsersService(
            tx,
            SqlUsersRepository,
            moderation,
            analytics,
            clock,
            users_config(settings),
            storage=storage,
            images=images,
        )
        auth = AuthService(tx, SqlAuthRepository, users, clock, auth_config(settings))
        notifications = NotificationsService(tx, SqlNotificationsRepository, users, clock)
        properties = PropertiesService(
            tx,
            SqlPropertiesRepository,
            users,
            moderation,
            analytics,
            notifications,
            self.geocoder,
            storage,
            clock,
            properties_config(settings),
            notifier=self.notifier,
            images=images,
            streets=BundledStreets(),
            ownership_reader=DrrpExtractReader(),
        )
        users.set_city_check(properties.has_city)
        chat = ChatService(SqlChatRepository)
        leases = LeasesService(
            tx,
            SqlLeasesRepository,
            users,
            properties,
            chat,
            notifications,
            cipher,
            clock,
            LeasesConfig(
                hmac_secret=settings.hmac_secret.get_secret_value(),
                tenant_max_open_leases=settings.tenant_max_open_leases,
                cancelled_retention_days=settings.lease_cancelled_retention_days,
            ),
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
            storage,
            WeasyPrintRenderer(settings.weasyprint_dll_directories),
            signature_verifier(settings),
            clock,
            contracts_config(settings),
            notifier=self.notifier,
        )
        payments = PaymentsService(
            tx,
            SqlPaymentsRepository,
            users,
            leases,
            chat,
            notifications,
            storage,
            clock,
            PaymentsConfig(),
            notifier=self.notifier,
            receipts=PdfReceiptReader(),
        )
        utilities = UtilitiesService(
            tx,
            SqlUtilitiesRepository,
            users,
            properties,
            leases,
            notifications,
            storage,
            clock,
            UtilitiesConfig(),
            images=images,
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
            clock,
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
            clock,
            SearchConfig(default_city=settings.default_city),
        )
        showings = ShowingsService(
            tx, SqlShowingsRepository, users, listings, clock, ShowingsConfig()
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
            clock,
            ApplicationsConfig(),
        )
        guide = GuideService(tx, SqlGuideRepository, properties, leases, cipher, clock)
        movein = MoveInService(
            tx,
            SqlMoveInRepository,
            leases,
            notifications,
            storage,
            images,
            clock,
            MoveInConfig(retention_months=settings.contract_retention_months),
        )
        wire_guards(users, properties, leases)
        wire_auth(users, auth, guide)
        wire_contracts(users, leases, contracts)
        wire_cleanup(properties, leases, contracts, guide, movein)
        wire_listings(users, properties, leases, listings)
        listings.set_published_hook(search.on_published)
        leases.set_cancelled_hook(applications.on_lease_cancelled)
        wire_applications(listings, showings, applications)
        self.services = Services(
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
            feedback=FeedbackService(tx, users, notifications, analytics, clock, FeedbackConfig()),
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
                clock=clock,
            ),
        )

    async def close(self) -> None:
        if isinstance(self.geocoder, NominatimGeocoder):
            await self.geocoder.aclose()
        if self.notifier is not None:
            await self.notifier.close()
        await self.engine.dispose()
