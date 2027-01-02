"""FastAPI-застосунок для Mini App. Тонкий: лише виклики сервісів модулів.

Без `from __future__ import annotations`: FastAPI має бачити локальні залежності (Auth).
"""

import logging
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import timedelta
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import (
    Depends,
    FastAPI,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

import domovyk
from domovyk.config import Settings, get_settings
from domovyk.container import Container, Services
from domovyk.core.clock import Clock, system_clock
from domovyk.core.errors import (
    Conflict,
    DomainError,
    InvalidInput,
    NotFound,
    NotRegistered,
    PermissionDenied,
    ServiceUnavailable,
    TooManyAttempts,
)
from domovyk.domain.contracts import EXTERNAL_PDF_MAX_BYTES, SIGNATURE_MAX_BYTES
from domovyk.domain.leases import MemberRole
from domovyk.domain.payments import RECEIPT_MAX_BYTES
from domovyk.interfaces.api.download_links import DownloadLinks
from domovyk.interfaces.api.feed import FeedOut, PresenceOut, PulseOut, UnreadOut, feed_item
from domovyk.interfaces.api.telegram_auth import (
    InitDataError,
    TelegramAuth,
    validate_init_data,
)
from domovyk.interfaces.telegram.notifications import make_renderer
from domovyk.modules.applications.service import (
    ApplicationCard,
    ApplicationIn,
    ApplicationOut,
    DealAnswerIn,
    DeclineIn,
    ProposalAnswerIn,
    ShowingAnswerIn,
    ShowingCalendar,
    ShowingIn,
    ShowingsBoard,
)
from domovyk.modules.auth.service import (
    AuthState,
    ChangePasswordIn,
    LoginIn,
    NewPasswordIn,
    RegistrationIn,
    SessionOut,
)
from domovyk.modules.contracts.service import (
    ContractState,
    ExternalDecisionIn,
    ReviewIn,
    SignatureCase,
)
from domovyk.modules.guide.service import GuideIn, GuideOut
from domovyk.modules.leases.service import (
    InviteOut,
    InvitePreview,
    LeaseConditions,
    LeaseCreate,
    LeaseNotificationPrefs,
    LeaseOut,
    LeaseSummary,
    MessageOut,
    MessagesPage,
    ProposalIn,
    RentOfferIn,
    RentOfferOut,
    RespondIn,
    TenantCard,
    TerminationIn,
)
from domovyk.modules.listings.service import (
    BlockedListing,
    BlockIn,
    ListingIn,
    ListingOut,
    ListingState,
)
from domovyk.modules.movein.service import CaptionIn, ConfirmIn, MoveInIn, MoveInOut
from domovyk.modules.overview.service import AttentionOut, LeaseOverview, PropertyOverview
from domovyk.modules.payments.service import (
    CashIn,
    DecisionIn,
    PayInfo,
    PaymentsOverview,
    PropertyIncome,
    UtilityChargeIn,
)
from domovyk.modules.properties.service import (
    AddressCandidate,
    CityOut,
    OwnershipOut,
    OwnershipReading,
    PhotoOut,
    PropertyCreate,
    PropertyDetails,
    PropertyOut,
    PropertyUpdate,
    QueueItem,
    VerificationCase,
)
from domovyk.modules.search.service import (
    ListingCard,
    ListingSummary,
    MapPin,
    SearchAlertIn,
    SearchAlertOut,
    SearchIn,
    SearchOptions,
    SearchPage,
)
from domovyk.modules.showings.service import DayIn, GroupIn, SlotIn
from domovyk.modules.users.service import (
    AppMode,
    ConsentInfo,
    PersonalIn,
    PersonalOut,
    TenantProfile,
    UserOut,
)
from domovyk.modules.utilities.service import MeterIn, MetersOverview, ReadingResult

log = logging.getLogger(__name__)

PHOTO_MAX_BYTES = 15 * 1024 * 1024  # як PropertiesConfig.max_photo_bytes
_TELEGRAM_SCHEME = "tma "  # initData від Telegram
_SESSION_SCHEME = "Bearer "  # власна сесія Домовика

# Порядок важливий: перший збіг isinstance визначає HTTP-статус.
_ERROR_STATUS: list[tuple[type[DomainError], int]] = [
    (NotFound, status.HTTP_404_NOT_FOUND),
    (NotRegistered, status.HTTP_403_FORBIDDEN),
    (PermissionDenied, status.HTTP_403_FORBIDDEN),
    (InvalidInput, 422),
    (Conflict, status.HTTP_409_CONFLICT),
    (TooManyAttempts, status.HTTP_429_TOO_MANY_REQUESTS),
    (ServiceUnavailable, status.HTTP_503_SERVICE_UNAVAILABLE),
]


class NotifyIn(BaseModel):
    notify: bool


class HealthOut(BaseModel):
    status: str
    version: str
    env: str


class MeOut(BaseModel):
    user: UserOut
    consent: ConsentInfo


class NameIn(BaseModel):
    display_name: str


class ModeIn(BaseModel):
    mode: AppMode


class ApproveIn(BaseModel):
    owner_name: str


class RejectIn(BaseModel):
    reason: str


class ModerationSummaryOut(BaseModel):
    ownership_pending: int
    signatures_pending: int = 0


class SendFilesIn(BaseModel):
    what: Literal["pdf", "package"] = "pdf"


class SentOut(BaseModel):
    sent: int


class DownloadLinkOut(BaseModel):
    """Шлях відносно адреси API (без авторизації, живе кілька хвилин) та ім'я файлу."""

    path: str
    file_name: str


class LeaseCreatedOut(BaseModel):
    lease: LeaseOut
    invite: InviteOut


class InviteIn(BaseModel):
    role: MemberRole


class TextIn(BaseModel):
    text: str


class MessageIn(BaseModel):
    body: str


class ReadIn(BaseModel):
    message_id: int


def create_app(
    settings: Settings | None = None,
    clock: Clock = system_clock,
    services: Services | None = None,
) -> FastAPI:
    settings = settings or get_settings()
    settings.require("telegram_bot_token")
    bot_token = settings.telegram_bot_token.get_secret_value()
    max_age = timedelta(seconds=settings.init_data_max_age_seconds)
    upload_limit = settings.ownership_doc_max_mb * 1024 * 1024
    links = DownloadLinks(bot_token, settings.download_link_ttl_seconds)

    container: Container | None = None
    if services is None:
        container = Container(settings, clock)
        services = container.services
    svc = services

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        yield
        if container is not None:
            await container.close()

    app = FastAPI(
        title="Домовик API",
        version=domovyk.__version__,
        docs_url="/docs" if settings.is_dev else None,
        redoc_url=None,
        lifespan=lifespan,
    )

    @app.middleware("http")
    async def _unexpected_errors(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        """Несподівана помилка → JSON 500 з CORS-заголовками.

        Без цього браузер не бачить відповіді (CORS додається зовнішнім шаром), і Mini App
        показує «немає зв'язку», хоча сервер працює. Зареєстровано до CORS — тобто всередині.
        """
        try:
            return await call_next(request)
        except Exception:
            log.exception("Необроблена помилка API: %s %s", request.method, request.url.path)
            return JSONResponse(status_code=500, content={"error": "internal"})

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type", "ngrok-skip-browser-warning"],
        expose_headers=["X-Contract-Draft"],
    )

    @app.exception_handler(DomainError)
    async def _domain_error(_: Request, exc: DomainError) -> JSONResponse:
        code = next(
            (s for cls, s in _ERROR_STATUS if isinstance(exc, cls)),
            status.HTTP_400_BAD_REQUEST,
        )
        body: dict[str, object] = {"error": exc.code}
        for key in ("field", "reason"):
            if key in exc.details:
                body[key] = exc.details[key]
        return JSONResponse(status_code=code, content=body)

    @app.exception_handler(RequestValidationError)
    async def _bad_request(_: Request, exc: RequestValidationError) -> JSONResponse:
        """Без `input`: типова відповідь повертає надіслане, а там бувають паролі й коди."""
        detail = [{key: e[key] for key in ("type", "loc", "msg")} for e in exc.errors()]
        return JSONResponse(status_code=422, content={"detail": detail})

    def telegram_auth(
        authorization: Annotated[str | None, Header()] = None,
    ) -> TelegramAuth:
        """Доказ «я з цього Telegram» — лише до входу: реєстрація й новий пароль (ADR 0054)."""
        if not authorization or not authorization.startswith(_TELEGRAM_SCHEME):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="missing")
        try:
            return validate_init_data(
                authorization.removeprefix(_TELEGRAM_SCHEME),
                bot_token=bot_token,
                max_age=max_age,
                clock=clock,
            )
        except InitDataError as exc:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail=exc.reason) from exc

    def session_token(
        authorization: Annotated[str | None, Header()] = None,
    ) -> str:
        if not authorization or not authorization.startswith(_SESSION_SCHEME):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="missing")
        return authorization.removeprefix(_SESSION_SCHEME)

    async def current_uid(token: Annotated[str, Depends(session_token)]) -> int:
        """Хто це: Telegram ID акаунта, якому належить сесія Домовика."""
        uid = await svc.auth.authenticate(token)
        if uid is None:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="session")
        return uid

    Telegram = Annotated[TelegramAuth, Depends(telegram_auth)]
    Token = Annotated[str, Depends(session_token)]
    Auth = Annotated[int, Depends(current_uid)]

    @app.get("/health")
    async def health() -> HealthOut:
        return HealthOut(status="ok", version=domovyk.__version__, env=settings.app_env)

    # ------------------------------------------------ вхід у Домовик (ADR 0054)

    @app.get("/api/v1/auth/state")
    async def auth_state(telegram: Telegram) -> AuthState:
        return await svc.auth.state(telegram.user.id)

    @app.post("/api/v1/auth/register", status_code=status.HTTP_201_CREATED)
    async def register(telegram: Telegram, body: RegistrationIn) -> SessionOut:
        return await svc.auth.register(telegram.user.id, body)

    @app.post("/api/v1/auth/password")
    async def reset_password(telegram: Telegram, body: NewPasswordIn) -> SessionOut:
        return await svc.auth.reset_password(telegram.user.id, body)

    @app.post("/api/v1/auth/login")
    async def login(request: Request, body: LoginIn) -> SessionOut:
        return await svc.auth.login(body, request.client.host if request.client else None)

    @app.post("/api/v1/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
    async def logout(token: Token) -> Response:
        await svc.auth.logout(token)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @app.put("/api/v1/me/password", status_code=status.HTTP_204_NO_CONTENT)
    async def change_password(uid: Auth, token: Token, body: ChangePasswordIn) -> Response:
        await svc.auth.change_password(uid, token, body)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @app.get("/api/v1/me")
    async def me(uid: Auth) -> MeOut:
        user = await svc.users.find_by_telegram(uid)
        if user is None:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="session")
        return MeOut(user=user, consent=svc.users.consent_info())

    @app.patch("/api/v1/me")
    async def update_me(uid: Auth, body: NameIn) -> UserOut:
        return await svc.users.update_display_name(uid, body.display_name)

    @app.put("/api/v1/me/mode")
    async def set_mode(uid: Auth, body: ModeIn) -> UserOut:
        return await svc.users.set_mode(uid, body.mode)

    @app.delete("/api/v1/me", status_code=status.HTTP_204_NO_CONTENT)
    async def delete_me(uid: Auth) -> Response:
        await svc.users.delete_account(uid)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @app.get("/api/v1/me/tenant-profile")
    async def get_tenant_profile(uid: Auth) -> TenantProfile:
        return await svc.users.get_tenant_profile(uid)

    @app.put("/api/v1/me/tenant-profile")
    async def put_tenant_profile(uid: Auth, body: TenantProfile) -> TenantProfile:
        return await svc.users.update_tenant_profile(uid, body)

    # ------------------------------------- персональні дані й аватар (ADR 0016)

    @app.get("/api/v1/me/personal")
    async def get_personal(uid: Auth) -> PersonalOut:
        return await svc.users.personal(uid)

    @app.put("/api/v1/me/personal")
    async def put_personal(uid: Auth, body: PersonalIn) -> PersonalOut:
        return await svc.users.update_personal(uid, body)

    @app.put("/api/v1/me/avatar")
    async def put_avatar(uid: Auth, file: Annotated[UploadFile, File()]) -> UserOut:
        data = await file.read(PHOTO_MAX_BYTES + 1)  # завелике відхилить сервіс
        return await svc.users.set_avatar(uid, data)

    @app.delete("/api/v1/me/avatar")
    async def delete_avatar(uid: Auth) -> UserOut:
        return await svc.users.remove_avatar(uid)

    @app.get("/api/v1/users/{user_id}/avatar")
    async def user_avatar(uid: Auth, user_id: uuid.UUID) -> Response:
        # Нова версія — новий ключ і ?v=… у посиланні, тож кеш не застаріє.
        return _photo(await svc.users.avatar(uid, user_id))

    # ------------------------------------------------ об'єкти (M2, FR-PRP-1..3)

    @app.get("/api/v1/cities")
    async def list_cities() -> list[CityOut]:
        """Довідник міст — без входу: місто обирають ще на реєстрації."""
        return await svc.properties.cities()

    @app.get("/api/v1/streets")
    async def suggest_streets(
        uid: Auth,
        q: Annotated[str, Query(max_length=120)],
        city: Annotated[str | None, Query(max_length=32)] = None,
    ) -> list[str]:
        return await svc.properties.suggest_streets(uid, q, city)

    @app.get("/api/v1/addresses")
    async def search_addresses(
        uid: Auth,
        q: Annotated[str, Query(max_length=200)],
        city: Annotated[str | None, Query(max_length=32)] = None,
    ) -> list[AddressCandidate]:
        return await svc.properties.search_address(uid, q, city)

    @app.get("/api/v1/properties")
    async def list_properties(uid: Auth) -> list[PropertyOut]:
        return await svc.properties.list_mine(uid)

    @app.post("/api/v1/properties", status_code=status.HTTP_201_CREATED)
    async def create_property(uid: Auth, body: PropertyCreate) -> PropertyOut:
        return await svc.properties.create_property(uid, body)

    @app.get("/api/v1/properties/{property_id}")
    async def get_property(uid: Auth, property_id: uuid.UUID) -> PropertyOut:
        return await svc.properties.get_mine(uid, property_id)

    @app.get("/api/v1/me/attention")
    async def my_attention(uid: Auth) -> AttentionOut:
        """Скільки речей чекає дії в кожному режимі — крапка біля перемикача (ADR 0023)."""
        return await svc.overview.attention(uid)

    @app.get("/api/v1/properties/{property_id}/overview")
    async def property_overview(uid: Auth, property_id: uuid.UUID) -> PropertyOverview:
        """Етап квартири й картка «Зараз» (ADR 0023)."""
        return await svc.overview.property(uid, property_id)

    @app.put("/api/v1/properties/{property_id}")
    async def update_property(
        uid: Auth, property_id: uuid.UUID, body: PropertyUpdate
    ) -> PropertyOut:
        return await svc.properties.update_details(uid, property_id, body)

    @app.delete("/api/v1/properties/{property_id}", status_code=status.HTTP_204_NO_CONTENT)
    async def delete_property(uid: Auth, property_id: uuid.UUID) -> Response:
        await svc.properties.delete_property(uid, property_id)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @app.put("/api/v1/properties/{property_id}/details")
    async def update_property_profile(
        uid: Auth, property_id: uuid.UUID, body: PropertyDetails
    ) -> PropertyOut:
        return await svc.properties.update_profile(uid, property_id, body)

    # --------------------------------------------- оголошення (M6, FR-LST-1..5)

    @app.get("/api/v1/listings")
    async def my_listings(uid: Auth) -> list[ListingOut]:
        return await svc.listings.mine(uid)

    @app.get("/api/v1/properties/{property_id}/listing")
    async def listing_state(uid: Auth, property_id: uuid.UUID) -> ListingState:
        return await svc.listings.state(uid, property_id)

    @app.put("/api/v1/properties/{property_id}/listing")
    async def save_listing(
        uid: Auth, property_id: uuid.UUID, body: ListingIn | None = None
    ) -> ListingState:
        # Без тіла — ціна й умови з умов оренди квартири (ADR 0027).
        return await svc.listings.save(uid, property_id, body)

    @app.post("/api/v1/properties/{property_id}/listing/publish")
    async def publish_listing(uid: Auth, property_id: uuid.UUID) -> ListingState:
        return await svc.listings.publish(uid, property_id)

    @app.post("/api/v1/properties/{property_id}/listing/pause")
    async def pause_listing(uid: Auth, property_id: uuid.UUID) -> ListingState:
        return await svc.listings.pause(uid, property_id)

    @app.post("/api/v1/properties/{property_id}/listing/close")
    async def close_listing(uid: Auth, property_id: uuid.UUID) -> ListingState:
        return await svc.listings.close(uid, property_id)

    # ------------------------------------------------- пошук (M6, FR-SRC-1..6)

    @app.get("/api/v1/search/options")
    async def search_options(
        uid: Auth, city: Annotated[str | None, Query(max_length=32)] = None
    ) -> SearchOptions:
        return await svc.search.options(uid, city)

    @app.post("/api/v1/search")
    async def search(uid: Auth, body: SearchIn) -> SearchPage:
        return await svc.search.search(uid, body)

    @app.post("/api/v1/search/map")
    async def search_map(uid: Auth, body: SearchIn) -> list[MapPin]:
        return await svc.search.pins(uid, body)

    @app.get("/api/v1/search/alert")
    async def search_alert(uid: Auth) -> SearchAlertOut:
        return await svc.search.alert(uid)

    @app.put("/api/v1/search/alert")
    async def set_search_alert(uid: Auth, body: SearchAlertIn) -> SearchAlertOut:
        return await svc.search.set_alert(uid, body)

    @app.get("/api/v1/listings/{listing_id}")
    async def listing_card(uid: Auth, listing_id: uuid.UUID) -> ListingCard:
        return await svc.search.card(uid, listing_id)

    @app.get("/api/v1/listings/{listing_id}/photos/{photo_id}")
    async def listing_photo(uid: Auth, listing_id: uuid.UUID, photo_id: uuid.UUID) -> Response:
        data = await svc.search.photo(uid, listing_id, photo_id)
        return _photo(data)

    @app.get("/api/v1/favorites")
    async def favorites(uid: Auth) -> list[ListingSummary]:
        return await svc.search.favorites(uid)

    @app.put("/api/v1/favorites/{listing_id}", status_code=status.HTTP_204_NO_CONTENT)
    async def add_favorite(uid: Auth, listing_id: uuid.UUID) -> Response:
        await svc.search.add_favorite(uid, listing_id)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @app.delete("/api/v1/favorites/{listing_id}", status_code=status.HTTP_204_NO_CONTENT)
    async def remove_favorite(uid: Auth, listing_id: uuid.UUID) -> Response:
        await svc.search.remove_favorite(uid, listing_id)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    # ------------------------------------------------- фото об'єкта (FR-PRP-10)

    @app.get("/api/v1/properties/{property_id}/photos")
    async def property_photos(uid: Auth, property_id: uuid.UUID) -> list[PhotoOut]:
        return await svc.properties.photos(uid, property_id)

    @app.post("/api/v1/properties/{property_id}/photos", status_code=status.HTTP_201_CREATED)
    async def add_property_photo(
        uid: Auth, property_id: uuid.UUID, file: Annotated[UploadFile, File()]
    ) -> list[PhotoOut]:
        data = await file.read(PHOTO_MAX_BYTES + 1)  # завелике відхилить сервіс
        return await svc.properties.add_photo(uid, property_id, data)

    @app.get("/api/v1/properties/{property_id}/photos/{photo_id}")
    async def property_photo(uid: Auth, property_id: uuid.UUID, photo_id: uuid.UUID) -> Response:
        return _photo(await svc.properties.photo_file(uid, property_id, photo_id))

    @app.delete("/api/v1/properties/{property_id}/photos/{photo_id}")
    async def delete_property_photo(
        uid: Auth, property_id: uuid.UUID, photo_id: uuid.UUID
    ) -> list[PhotoOut]:
        return await svc.properties.delete_photo(uid, property_id, photo_id)

    @app.post("/api/v1/properties/{property_id}/photos/{photo_id}/cover")
    async def property_photo_cover(
        uid: Auth, property_id: uuid.UUID, photo_id: uuid.UUID
    ) -> list[PhotoOut]:
        return await svc.properties.make_cover(uid, property_id, photo_id)

    # ------------------------------------------ власність (FR-PRP-4, FR-PRP-5)

    @app.get("/api/v1/properties/{property_id}/ownership")
    async def get_ownership(uid: Auth, property_id: uuid.UUID) -> OwnershipOut:
        return await svc.properties.ownership(uid, property_id)

    @app.post(
        "/api/v1/properties/{property_id}/ownership/documents",
        status_code=status.HTTP_201_CREATED,
    )
    async def upload_ownership_document(
        uid: Auth, property_id: uuid.UUID, file: Annotated[UploadFile, File()]
    ) -> OwnershipOut:
        # Читаємо не більше ліміту + 1 байт: завеликий файл відхилить сервіс.
        data = await file.read(upload_limit + 1)
        return await svc.properties.upload_document(
            uid, property_id, file.filename or "document.pdf", data
        )

    @app.delete("/api/v1/properties/{property_id}/ownership/documents/{document_id}")
    async def remove_ownership_document(
        uid: Auth, property_id: uuid.UUID, document_id: uuid.UUID
    ) -> OwnershipOut:
        return await svc.properties.remove_document(uid, property_id, document_id)

    @app.post("/api/v1/properties/{property_id}/ownership/submit")
    async def submit_ownership(uid: Auth, property_id: uuid.UUID) -> OwnershipOut:
        return await svc.properties.submit_ownership(uid, property_id)

    @app.post("/api/v1/properties/{property_id}/ownership/dev-verify")
    async def dev_verify_ownership(uid: Auth, property_id: uuid.UUID) -> OwnershipOut:
        return await svc.properties.dev_verify(uid, property_id)

    # ------------------------------- умови квартири й запрошення від неї (ADR 0027)

    @app.get("/api/v1/properties/{property_id}/rent-offer")
    async def get_rent_offer(uid: Auth, property_id: uuid.UUID) -> RentOfferOut | None:
        return await svc.leases.rent_offer(uid, property_id)

    @app.put("/api/v1/properties/{property_id}/rent-offer")
    async def save_rent_offer(uid: Auth, property_id: uuid.UUID, body: RentOfferIn) -> RentOfferOut:
        return await svc.leases.save_rent_offer(uid, property_id, body)

    @app.post("/api/v1/properties/{property_id}/invite", status_code=status.HTTP_201_CREATED)
    async def new_property_invite(uid: Auth, property_id: uuid.UUID) -> InviteOut:
        return await svc.leases.new_property_invite(uid, property_id)

    @app.delete("/api/v1/properties/{property_id}/invite", status_code=status.HTTP_204_NO_CONTENT)
    async def revoke_property_invite(uid: Auth, property_id: uuid.UUID) -> Response:
        await svc.leases.revoke_property_invite(uid, property_id)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @app.post("/api/v1/leases/{lease_id}/save-as-offer")
    async def save_lease_as_offer(uid: Auth, lease_id: uuid.UUID) -> RentOfferOut:
        return await svc.leases.save_lease_as_offer(uid, lease_id)

    # ---------------------------------------------- оренди (M3, FR-LSE-1..5)

    @app.get("/api/v1/leases")
    async def list_leases(uid: Auth) -> list[LeaseSummary]:
        return await svc.leases.list_mine(uid)

    @app.post("/api/v1/leases", status_code=status.HTTP_201_CREATED)
    async def create_lease(uid: Auth, body: LeaseCreate) -> LeaseCreatedOut:
        lease, invite = await svc.leases.create_lease(uid, body)
        return LeaseCreatedOut(lease=lease, invite=invite)

    @app.get("/api/v1/leases/{lease_id}")
    async def get_lease(uid: Auth, lease_id: uuid.UUID) -> LeaseOut:
        return await svc.leases.get(uid, lease_id)

    @app.get("/api/v1/leases/{lease_id}/tenant")
    async def lease_tenant(uid: Auth, lease_id: uuid.UUID) -> TenantCard:
        return await svc.leases.tenant_card(uid, lease_id)

    @app.get("/api/v1/leases/{lease_id}/photos")
    async def lease_photos(uid: Auth, lease_id: uuid.UUID) -> list[PhotoOut]:
        return await svc.leases.photos(uid, lease_id)

    @app.get("/api/v1/leases/{lease_id}/photos/{photo_id}")
    async def lease_photo(uid: Auth, lease_id: uuid.UUID, photo_id: uuid.UUID) -> Response:
        return _photo(await svc.leases.photo(uid, lease_id, photo_id))

    @app.put("/api/v1/leases/{lease_id}/conditions")
    async def update_lease_conditions(
        uid: Auth, lease_id: uuid.UUID, body: LeaseConditions
    ) -> LeaseOut:
        return await svc.leases.update_conditions(uid, lease_id, body)

    @app.post("/api/v1/leases/{lease_id}/accept-terms")
    async def accept_lease_terms(uid: Auth, lease_id: uuid.UUID) -> LeaseOut:
        return await svc.leases.accept_terms(uid, lease_id)

    @app.post("/api/v1/leases/{lease_id}/termination")
    async def request_termination(uid: Auth, lease_id: uuid.UUID, body: TerminationIn) -> LeaseOut:
        return await svc.leases.request_termination(uid, lease_id, body)

    @app.delete("/api/v1/leases/{lease_id}/termination")
    async def withdraw_termination(uid: Auth, lease_id: uuid.UUID) -> LeaseOut:
        return await svc.leases.withdraw_termination(uid, lease_id)

    @app.post("/api/v1/leases/{lease_id}/proposal")
    async def propose_changes(uid: Auth, lease_id: uuid.UUID, body: ProposalIn) -> LeaseOut:
        return await svc.leases.propose_changes(uid, lease_id, body)

    @app.post("/api/v1/leases/{lease_id}/proposal/respond")
    async def respond_proposal(uid: Auth, lease_id: uuid.UUID, body: RespondIn) -> LeaseOut:
        return await svc.leases.respond_proposal(uid, lease_id, body.accept)

    @app.post("/api/v1/leases/{lease_id}/request-changes")
    async def request_lease_changes(uid: Auth, lease_id: uuid.UUID, body: TextIn) -> LeaseOut:
        return await svc.leases.request_changes(uid, lease_id, body.text)

    @app.post("/api/v1/leases/{lease_id}/leave", status_code=status.HTTP_204_NO_CONTENT)
    async def leave_lease(uid: Auth, lease_id: uuid.UUID) -> Response:
        await svc.leases.decline(uid, lease_id)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @app.delete("/api/v1/leases/{lease_id}", status_code=status.HTTP_204_NO_CONTENT)
    async def hide_lease(uid: Auth, lease_id: uuid.UUID) -> Response:
        await svc.leases.hide(uid, lease_id)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @app.post("/api/v1/leases/{lease_id}/cancel")
    async def cancel_lease(uid: Auth, lease_id: uuid.UUID) -> LeaseOut:
        return await svc.leases.cancel(uid, lease_id)

    @app.post("/api/v1/leases/{lease_id}/invites", status_code=status.HTTP_201_CREATED)
    async def new_lease_invite(uid: Auth, lease_id: uuid.UUID, body: InviteIn) -> InviteOut:
        return await svc.leases.new_invite(uid, lease_id, body.role)

    @app.delete("/api/v1/leases/{lease_id}/invites/{role}", status_code=status.HTTP_204_NO_CONTENT)
    async def revoke_lease_invite(uid: Auth, lease_id: uuid.UUID, role: MemberRole) -> Response:
        await svc.leases.revoke_invite(uid, lease_id, role)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @app.get("/api/v1/invites/{token}")
    async def preview_invite(uid: Auth, token: str) -> InvitePreview:
        return await svc.leases.preview_invite(uid, token)

    @app.post("/api/v1/invites/{token}/accept")
    async def accept_invite(uid: Auth, token: str) -> LeaseOut:
        return await svc.leases.accept_invite(uid, token)

    # ------------------------------------------------- чат оренди (FR-CHT-1)

    # ------------------------------------------------ заявки (M6, FR-APP-1..3, 6)

    @app.post("/api/v1/listings/{listing_id}/applications", status_code=status.HTTP_201_CREATED)
    async def apply(uid: Auth, listing_id: uuid.UUID, body: ApplicationIn) -> ApplicationCard:
        return await svc.applications.apply(uid, listing_id, body)

    @app.get("/api/v1/applications")
    async def my_applications(uid: Auth) -> list[ApplicationOut]:
        return await svc.applications.mine(uid)

    @app.get("/api/v1/applications/incoming")
    async def incoming_applications(
        uid: Auth, property_id: Annotated[uuid.UUID | None, Query()] = None
    ) -> list[ApplicationOut]:
        return await svc.applications.incoming(uid, property_id)

    @app.get("/api/v1/applications/{application_id}")
    async def application_card(uid: Auth, application_id: uuid.UUID) -> ApplicationCard:
        return await svc.applications.card(uid, application_id)

    @app.post("/api/v1/applications/{application_id}/approve")
    async def approve_application(uid: Auth, application_id: uuid.UUID) -> ApplicationCard:
        return await svc.applications.approve(uid, application_id)

    @app.post("/api/v1/applications/{application_id}/decline")
    async def decline_application(
        uid: Auth, application_id: uuid.UUID, body: DeclineIn
    ) -> ApplicationCard:
        return await svc.applications.decline(uid, application_id, body)

    @app.post("/api/v1/applications/{application_id}/withdraw")
    async def withdraw_application(uid: Auth, application_id: uuid.UUID) -> ApplicationCard:
        return await svc.applications.withdraw(uid, application_id)

    @app.post("/api/v1/applications/{application_id}/lease", status_code=status.HTTP_201_CREATED)
    async def lease_from_application(uid: Auth, application_id: uuid.UUID) -> LeaseOut:
        """«Сформувати договір»: оренда з умовами, погодженими в заявці (ADR 0043)."""
        return await svc.applications.create_lease(uid, application_id)

    @app.put("/api/v1/applications/{application_id}/terms")
    async def change_application_terms(
        uid: Auth, application_id: uuid.UUID, body: ProposalIn
    ) -> ApplicationCard:
        return await svc.applications.change_terms(uid, application_id, body)

    @app.post("/api/v1/applications/{application_id}/terms/agree")
    async def agree_application_terms(
        uid: Auth, application_id: uuid.UUID, body: ProposalIn
    ) -> ApplicationCard:
        return await svc.applications.agree_terms(uid, application_id, body)

    @app.post("/api/v1/applications/{application_id}/terms/answer")
    async def answer_application_terms(
        uid: Auth, application_id: uuid.UUID, body: DealAnswerIn
    ) -> ApplicationCard:
        return await svc.applications.answer_terms(uid, application_id, body)

    @app.get("/api/v1/applications/{application_id}/messages")
    async def application_messages(
        uid: Auth,
        application_id: uuid.UUID,
        after_id: Annotated[int, Query(ge=0)] = 0,
        before_id: Annotated[int | None, Query(ge=1)] = None,
    ) -> MessagesPage:
        return await svc.applications.messages(
            uid, application_id, after_id=after_id, before_id=before_id
        )

    @app.post("/api/v1/applications/{application_id}/messages", status_code=status.HTTP_201_CREATED)
    async def post_application_message(
        uid: Auth, application_id: uuid.UUID, body: MessageIn
    ) -> MessageOut:
        return await svc.applications.post_message(uid, application_id, body.body)

    @app.post("/api/v1/applications/{application_id}/read", status_code=status.HTTP_204_NO_CONTENT)
    async def mark_application_read(uid: Auth, application_id: uuid.UUID, body: ReadIn) -> Response:
        await svc.applications.mark_read(uid, application_id, body.message_id)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    # ------------------------------------------------ огляди (FR-APP-4, 5)

    @app.get("/api/v1/properties/{property_id}/showings")
    async def showings_board(uid: Auth, property_id: uuid.UUID) -> ShowingsBoard:
        return await svc.applications.board(uid, property_id)

    @app.put("/api/v1/properties/{property_id}/showings/day")
    async def set_showing_day(uid: Auth, property_id: uuid.UUID, body: DayIn) -> ShowingsBoard:
        await svc.showings.set_day(uid, property_id, body)
        return await svc.applications.board(uid, property_id)

    @app.put("/api/v1/properties/{property_id}/showings/group")
    async def set_group_showings(uid: Auth, property_id: uuid.UUID, body: GroupIn) -> ShowingsBoard:
        await svc.showings.set_group(uid, property_id, body)
        return await svc.applications.board(uid, property_id)

    @app.get("/api/v1/applications/{application_id}/calendar")
    async def showing_calendar(uid: Auth, application_id: uuid.UUID) -> ShowingCalendar:
        return await svc.applications.calendar(uid, application_id)

    @app.post("/api/v1/applications/{application_id}/proposal")
    async def propose_showing(
        uid: Auth, application_id: uuid.UUID, body: SlotIn
    ) -> ApplicationCard:
        return await svc.applications.propose(uid, application_id, body)

    @app.delete("/api/v1/applications/{application_id}/proposal")
    async def withdraw_proposal(uid: Auth, application_id: uuid.UUID) -> ApplicationCard:
        return await svc.applications.withdraw_proposal(uid, application_id)

    @app.post("/api/v1/applications/{application_id}/proposal/accept")
    async def accept_proposal(
        uid: Auth, application_id: uuid.UUID, body: ProposalAnswerIn
    ) -> ApplicationCard:
        return await svc.applications.accept_proposal(uid, application_id, body)

    @app.post("/api/v1/applications/{application_id}/proposal/decline")
    async def decline_proposal(
        uid: Auth, application_id: uuid.UUID, body: ProposalAnswerIn
    ) -> ApplicationCard:
        return await svc.applications.decline_proposal(uid, application_id, body)

    @app.post("/api/v1/applications/{application_id}/showing")
    async def book_showing(
        uid: Auth, application_id: uuid.UUID, body: ShowingIn
    ) -> ApplicationCard:
        return await svc.applications.book(uid, application_id, body)

    @app.post("/api/v1/applications/{application_id}/showing/cancel")
    async def cancel_showing(uid: Auth, application_id: uuid.UUID) -> ApplicationCard:
        return await svc.applications.cancel_showing(uid, application_id)

    @app.post("/api/v1/applications/{application_id}/showing/answer")
    async def answer_showing(
        uid: Auth, application_id: uuid.UUID, body: ShowingAnswerIn
    ) -> ApplicationCard:
        return await svc.applications.answer_showing(uid, application_id, body)

    @app.get("/api/v1/leases/{lease_id}/messages")
    async def lease_messages(
        uid: Auth,
        lease_id: uuid.UUID,
        after_id: Annotated[int, Query(ge=0)] = 0,
        before_id: Annotated[int | None, Query(ge=1)] = None,
    ) -> MessagesPage:
        return await svc.leases.messages(uid, lease_id, after_id=after_id, before_id=before_id)

    @app.post("/api/v1/leases/{lease_id}/messages", status_code=status.HTTP_201_CREATED)
    async def post_lease_message(uid: Auth, lease_id: uuid.UUID, body: MessageIn) -> MessageOut:
        return await svc.leases.post_message(uid, lease_id, body.body)

    @app.post("/api/v1/leases/{lease_id}/read", status_code=status.HTTP_204_NO_CONTENT)
    async def mark_lease_read(uid: Auth, lease_id: uuid.UUID, body: ReadIn) -> Response:
        await svc.leases.mark_read(uid, lease_id, body.message_id)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    # ------------------------------------------------- стрічка сповіщень (дзвіночок)

    render = make_renderer(settings.mini_app_url)

    @app.get("/api/v1/notifications")
    async def notification_feed(uid: Auth) -> FeedOut:
        entries = await svc.notifications.feed(uid)
        items = [x for e in entries if (x := feed_item(e, render)) is not None]
        return FeedOut(items=items, unread=await svc.notifications.unread_count(uid))

    @app.get("/api/v1/notifications/unread")
    async def notification_unread(uid: Auth) -> UnreadOut:
        return UnreadOut(unread=await svc.notifications.unread_count(uid))

    @app.get("/api/v1/pulse")
    async def pulse(uid: Auth) -> PulseOut:
        """Легке питання відкритого екрана «чи є нове»; воно ж позначає «у мережі»."""
        await svc.users.touch(uid)
        return PulseOut(version=await svc.notifications.pulse(uid))

    @app.post("/api/v1/feedback", status_code=status.HTTP_204_NO_CONTENT)
    async def send_feedback(uid: Auth, body: TextIn) -> Response:
        """«Написати нам» (FR-BETA-3)."""
        await svc.feedback.send(uid, body.text)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @app.get("/api/v1/applications/{application_id}/online")
    async def application_online(uid: Auth, application_id: uuid.UUID) -> PresenceOut:
        return PresenceOut(online=await svc.applications.other_online(uid, application_id))

    @app.get("/api/v1/leases/{lease_id}/online")
    async def lease_online(uid: Auth, lease_id: uuid.UUID) -> PresenceOut:
        return PresenceOut(online=await svc.leases.other_online(uid, lease_id))

    @app.post("/api/v1/notifications/read", status_code=status.HTTP_204_NO_CONTENT)
    async def notifications_read(uid: Auth) -> Response:
        await svc.notifications.mark_all_read(uid)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @app.get("/api/v1/leases/{lease_id}/overview")
    async def lease_overview(uid: Auth, lease_id: uuid.UUID) -> LeaseOverview:
        """Етап оренди й картка «Зараз» для сторінки оренди (ADR 0023)."""
        return await svc.overview.lease(uid, lease_id)

    @app.get("/api/v1/leases/{lease_id}/notifications")
    async def lease_notification_prefs(uid: Auth, lease_id: uuid.UUID) -> LeaseNotificationPrefs:
        return await svc.leases.notification_prefs(uid, lease_id)

    @app.put("/api/v1/leases/{lease_id}/notifications")
    async def set_lease_notification_prefs(
        uid: Auth, lease_id: uuid.UUID, body: LeaseNotificationPrefs
    ) -> LeaseNotificationPrefs:
        return await svc.leases.set_notification_prefs(uid, lease_id, body)

    # ------------------------------------------------- модерація (MOD-OWN)

    @app.get("/api/v1/moderation/summary")
    async def moderation_summary(uid: Auth) -> ModerationSummaryOut:
        return ModerationSummaryOut(
            ownership_pending=await svc.properties.pending_count(uid),
            signatures_pending=await svc.contracts.review_count(uid),
        )

    @app.get("/api/v1/moderation/ownership")
    async def ownership_queue(uid: Auth) -> list[QueueItem]:
        return await svc.properties.verification_queue(uid)

    @app.get("/api/v1/moderation/ownership/{verification_id}")
    async def ownership_case(uid: Auth, verification_id: uuid.UUID) -> VerificationCase:
        return await svc.properties.verification_case(uid, verification_id)

    @app.get("/api/v1/moderation/ownership/{verification_id}/reading")
    async def read_ownership(uid: Auth, verification_id: uuid.UUID) -> OwnershipReading:
        return await svc.properties.read_ownership_documents(uid, verification_id)

    @app.post("/api/v1/moderation/ownership/{verification_id}/send-documents")
    async def send_ownership_documents(uid: Auth, verification_id: uuid.UUID) -> SentOut:
        sent = await svc.properties.send_documents_to_chat(uid, verification_id)
        return SentOut(sent=sent)

    @app.post("/api/v1/moderation/ownership/{verification_id}/approve")
    async def approve_ownership(
        uid: Auth, verification_id: uuid.UUID, body: ApproveIn
    ) -> VerificationCase:
        return await svc.properties.approve(uid, verification_id, body.owner_name)

    @app.post("/api/v1/moderation/ownership/{verification_id}/reject")
    async def reject_ownership(
        uid: Auth, verification_id: uuid.UUID, body: RejectIn
    ) -> VerificationCase:
        return await svc.properties.reject(uid, verification_id, body.reason)

    # ------------------------------------------------ блокування оголошень (FR-MOD-2)

    @app.get("/api/v1/moderation/listings/blocked")
    async def blocked_listings(uid: Auth) -> list[BlockedListing]:
        return await svc.listings.blocked(uid)

    @app.post("/api/v1/moderation/listings/{listing_id}/block", status_code=204)
    async def block_listing(uid: Auth, listing_id: uuid.UUID, body: BlockIn) -> None:
        await svc.listings.block(uid, listing_id, body.reason)

    @app.post("/api/v1/moderation/listings/{listing_id}/unblock", status_code=204)
    async def unblock_listing(uid: Auth, listing_id: uuid.UUID) -> None:
        await svc.listings.unblock(uid, listing_id)

    # ------------------------------------------------ модерація підписів (ADR 0010)

    @app.get("/api/v1/moderation/signatures")
    async def signature_queue(uid: Auth) -> list[SignatureCase]:
        return await svc.contracts.review_queue(uid)

    @app.get("/api/v1/moderation/signatures/{signature_id}")
    async def signature_case(uid: Auth, signature_id: uuid.UUID) -> SignatureCase:
        return await svc.contracts.review_case(uid, signature_id)

    @app.post("/api/v1/moderation/signatures/{signature_id}/send-files")
    async def send_signature_files(uid: Auth, signature_id: uuid.UUID) -> SentOut:
        return SentOut(sent=await svc.contracts.send_review_files(uid, signature_id))

    @app.post("/api/v1/moderation/signatures/{signature_id}/review")
    async def review_signature(uid: Auth, signature_id: uuid.UUID, body: ReviewIn) -> SignatureCase:
        return await svc.contracts.review_signature(uid, signature_id, body.approve, body.reason)

    # ------------------------------------------------------ договори (M4, FR-CTR)

    # ------------------------------------------------------- оплати (M5, FR-PAY)

    @app.get("/api/v1/leases/{lease_id}/payments")
    async def payments_overview(uid: Auth, lease_id: uuid.UUID) -> PaymentsOverview:
        return await svc.payments.overview(uid, lease_id)

    @app.get("/api/v1/charges/{charge_id}/pay-info")
    async def pay_info(uid: Auth, charge_id: uuid.UUID) -> PayInfo:
        return await svc.payments.pay_info(uid, charge_id)

    @app.post("/api/v1/charges/{charge_id}/cash")
    async def report_cash(uid: Auth, charge_id: uuid.UUID, body: CashIn) -> PaymentsOverview:
        return await svc.payments.report_cash(uid, charge_id, body)

    @app.post("/api/v1/charges/{charge_id}/receipt")
    async def report_receipt(
        uid: Auth,
        charge_id: uuid.UUID,
        file: Annotated[UploadFile, File()],
        amount: Annotated[Decimal, Form(gt=0)],
        note: Annotated[str | None, Form(max_length=300)] = None,
    ) -> PaymentsOverview:
        data = await file.read(RECEIPT_MAX_BYTES + 1)
        return await svc.payments.report_receipt(
            uid, charge_id, amount, file.filename or "kvytantsiia", data, note
        )

    @app.post("/api/v1/charges/{charge_id}/received")
    async def mark_received(uid: Auth, charge_id: uuid.UUID, body: CashIn) -> PaymentsOverview:
        return await svc.payments.mark_received(uid, charge_id, body)

    @app.post("/api/v1/payments/{payment_id}/decision")
    async def decide_payment(
        uid: Auth, payment_id: uuid.UUID, body: DecisionIn
    ) -> PaymentsOverview:
        return await svc.payments.decide(uid, payment_id, body)

    @app.get("/api/v1/payments/{payment_id}/receipt")
    async def payment_receipt(uid: Auth, payment_id: uuid.UUID) -> Response:
        name, data, mime = await svc.payments.receipt(uid, payment_id)
        response = _file(data, name, mime)
        response.headers["Content-Disposition"] = response.headers["Content-Disposition"].replace(
            "attachment", "inline", 1
        )
        return response

    @app.post("/api/v1/payments/{payment_id}/send")
    async def send_receipt(uid: Auth, payment_id: uuid.UUID) -> SentOut:
        return SentOut(sent=await svc.payments.send_receipt_to_chat(uid, payment_id))

    @app.post("/api/v1/leases/{lease_id}/utility-charges", status_code=status.HTTP_201_CREATED)
    async def add_utility_charge(
        uid: Auth, lease_id: uuid.UUID, body: UtilityChargeIn
    ) -> PaymentsOverview:
        return await svc.payments.add_utility_charge(uid, lease_id, body)

    @app.delete("/api/v1/charges/{charge_id}")
    async def cancel_charge(uid: Auth, charge_id: uuid.UUID) -> PaymentsOverview:
        return await svc.payments.cancel_charge(uid, charge_id)

    # ------------------------------------------- сторінка зданої квартири (ADR 0062)

    @app.get("/api/v1/properties/{property_id}/income")
    async def property_income(uid: Auth, property_id: uuid.UUID) -> PropertyIncome:
        return await svc.payments.income(uid, property_id)

    @app.get("/api/v1/properties/{property_id}/guide")
    async def property_guide(uid: Auth, property_id: uuid.UUID) -> GuideOut:
        return await svc.guide.for_property(uid, property_id)

    @app.put("/api/v1/properties/{property_id}/guide")
    async def save_guide(uid: Auth, property_id: uuid.UUID, body: GuideIn) -> GuideOut:
        return await svc.guide.save(uid, property_id, body)

    @app.get("/api/v1/leases/{lease_id}/guide")
    async def lease_guide(uid: Auth, lease_id: uuid.UUID) -> GuideOut:
        return await svc.guide.for_lease(uid, lease_id)

    @app.get("/api/v1/leases/{lease_id}/move-in")
    async def move_in(uid: Auth, lease_id: uuid.UUID) -> MoveInOut:
        return await svc.movein.get(uid, lease_id)

    @app.put("/api/v1/leases/{lease_id}/move-in")
    async def save_move_in(uid: Auth, lease_id: uuid.UUID, body: MoveInIn) -> MoveInOut:
        return await svc.movein.save(uid, lease_id, body)

    @app.post("/api/v1/leases/{lease_id}/move-in/photos", status_code=status.HTTP_201_CREATED)
    async def add_move_in_photo(
        uid: Auth, lease_id: uuid.UUID, file: Annotated[UploadFile, File()]
    ) -> MoveInOut:
        data = await file.read(PHOTO_MAX_BYTES + 1)  # завелике відхилить сервіс
        return await svc.movein.add_photo(uid, lease_id, data)

    @app.get("/api/v1/leases/{lease_id}/move-in/photos/{photo_id}")
    async def move_in_photo(uid: Auth, lease_id: uuid.UUID, photo_id: uuid.UUID) -> Response:
        return _photo(await svc.movein.photo_file(uid, lease_id, photo_id))

    @app.put("/api/v1/leases/{lease_id}/move-in/photos/{photo_id}")
    async def caption_move_in_photo(
        uid: Auth, lease_id: uuid.UUID, photo_id: uuid.UUID, body: CaptionIn
    ) -> MoveInOut:
        return await svc.movein.set_caption(uid, lease_id, photo_id, body.caption)

    @app.delete("/api/v1/leases/{lease_id}/move-in/photos/{photo_id}")
    async def delete_move_in_photo(
        uid: Auth, lease_id: uuid.UUID, photo_id: uuid.UUID
    ) -> MoveInOut:
        return await svc.movein.delete_photo(uid, lease_id, photo_id)

    @app.post("/api/v1/leases/{lease_id}/move-in/send")
    async def send_move_in(uid: Auth, lease_id: uuid.UUID) -> MoveInOut:
        return await svc.movein.send(uid, lease_id)

    @app.post("/api/v1/leases/{lease_id}/move-in/reopen")
    async def reopen_move_in(uid: Auth, lease_id: uuid.UUID) -> MoveInOut:
        return await svc.movein.reopen(uid, lease_id)

    @app.post("/api/v1/leases/{lease_id}/move-in/confirm")
    async def confirm_move_in(uid: Auth, lease_id: uuid.UUID, body: ConfirmIn) -> MoveInOut:
        return await svc.movein.confirm(uid, lease_id, body.revision)

    # -------------------------------------------- лічильники (M5, FR-UTL-1..4)

    @app.get("/api/v1/properties/{property_id}/meters")
    async def property_meters(uid: Auth, property_id: uuid.UUID) -> MetersOverview:
        return await svc.utilities.for_property(uid, property_id)

    @app.post("/api/v1/properties/{property_id}/meters", status_code=status.HTTP_201_CREATED)
    async def add_meter(uid: Auth, property_id: uuid.UUID, body: MeterIn) -> MetersOverview:
        return await svc.utilities.add_meter(uid, property_id, body)

    @app.put("/api/v1/meters/{meter_id}")
    async def update_meter(uid: Auth, meter_id: uuid.UUID, body: MeterIn) -> MetersOverview:
        return await svc.utilities.update_meter(uid, meter_id, body)

    @app.delete("/api/v1/meters/{meter_id}")
    async def remove_meter(uid: Auth, meter_id: uuid.UUID) -> MetersOverview:
        return await svc.utilities.remove_meter(uid, meter_id)

    @app.get("/api/v1/leases/{lease_id}/meters")
    async def lease_meters(uid: Auth, lease_id: uuid.UUID) -> MetersOverview:
        return await svc.utilities.for_lease(uid, lease_id)

    @app.post("/api/v1/meters/{meter_id}/readings", status_code=status.HTTP_201_CREATED)
    async def submit_reading(
        uid: Auth,
        meter_id: uuid.UUID,
        value: Annotated[str, Form(max_length=20)],
        photo: Annotated[UploadFile | None, File()] = None,
    ) -> ReadingResult:
        data = await photo.read(PHOTO_MAX_BYTES + 1) if photo is not None else None
        return await svc.utilities.submit_reading(uid, meter_id, value, data or None)

    @app.post("/api/v1/readings/{reading_id}/sent")
    async def reading_sent(uid: Auth, reading_id: uuid.UUID) -> ReadingResult:
        return await svc.utilities.mark_sent(uid, reading_id)

    @app.delete("/api/v1/readings/{reading_id}")
    async def delete_reading(uid: Auth, reading_id: uuid.UUID) -> MetersOverview:
        return await svc.utilities.delete_reading(uid, reading_id)

    @app.get("/api/v1/readings/{reading_id}/photo")
    async def reading_photo(uid: Auth, reading_id: uuid.UUID) -> Response:
        return _photo(await svc.utilities.reading_photo(uid, reading_id))

    @app.get("/api/v1/leases/{lease_id}/contract")
    async def contract_state(uid: Auth, lease_id: uuid.UUID) -> ContractState:
        return await svc.contracts.state(uid, lease_id)

    @app.get("/api/v1/leases/{lease_id}/contract/preview")
    async def contract_preview(uid: Auth, lease_id: uuid.UUID) -> Response:
        """PDF для перегляду в застосунку (FR-LSE-10): договір або чернетка з умов."""
        name, data, draft = await svc.contracts.preview(uid, lease_id)
        response = _file(data, name, "application/pdf")
        response.headers["Content-Disposition"] = response.headers["Content-Disposition"].replace(
            "attachment", "inline", 1
        )
        response.headers["X-Contract-Draft"] = "1" if draft else "0"
        return response

    @app.post("/api/v1/leases/{lease_id}/contract/generate")
    async def contract_generate(uid: Auth, lease_id: uuid.UUID) -> ContractState:
        return await svc.contracts.generate(uid, lease_id)

    @app.post("/api/v1/leases/{lease_id}/contract/external")
    async def contract_external(
        uid: Auth, lease_id: uuid.UUID, file: Annotated[UploadFile, File()]
    ) -> ContractState:
        data = await file.read(EXTERNAL_PDF_MAX_BYTES + 1)
        return await svc.contracts.upload_external(
            uid, lease_id, file.filename or "dogovir.pdf", data
        )

    @app.post("/api/v1/contracts/{contract_id}/signature")
    async def contract_signature(
        uid: Auth, contract_id: uuid.UUID, file: Annotated[UploadFile, File()]
    ) -> ContractState:
        data = await file.read(SIGNATURE_MAX_BYTES + 1)
        return await svc.contracts.upload_signature(
            uid, contract_id, file.filename or "signature.p7s", data
        )

    @app.post("/api/v1/contracts/{contract_id}/external-decision")
    async def contract_external_decision(
        uid: Auth, contract_id: uuid.UUID, body: ExternalDecisionIn
    ) -> ContractState:
        return await svc.contracts.decide_external(uid, contract_id, body.accept)

    @app.post("/api/v1/contracts/{contract_id}/send")
    async def contract_send(uid: Auth, contract_id: uuid.UUID, body: SendFilesIn) -> SentOut:
        return SentOut(sent=await svc.contracts.send_to_chat(uid, contract_id, body.what))

    @app.post("/api/v1/contracts/{contract_id}/download-link")
    async def contract_download_link(
        uid: Auth, contract_id: uuid.UUID, body: SendFilesIn
    ) -> DownloadLinkOut:
        name = await svc.contracts.file_name(uid, contract_id, body.what)
        token = links.issue(contract_id, body.what, clock.now())
        return DownloadLinkOut(path=f"/api/v1/files/contract/{token}", file_name=name)

    @app.get("/api/v1/files/contract/{token}")
    async def contract_file_by_link(token: str) -> Response:
        grant = links.read(token, clock.now())
        if grant is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, detail="expired")
        name, data = await svc.contracts.file_by_link(grant.contract_id, grant.what)
        return _file(
            data, name, "application/zip" if grant.what == "package" else "application/pdf"
        )

    @app.get("/api/v1/contracts/{contract_id}/pdf")
    async def contract_pdf(uid: Auth, contract_id: uuid.UUID) -> Response:
        name, data = await svc.contracts.document(uid, contract_id)
        return _file(data, name, "application/pdf")

    @app.get("/api/v1/contracts/{contract_id}/package")
    async def contract_package(uid: Auth, contract_id: uuid.UUID) -> Response:
        name, data = await svc.contracts.package(uid, contract_id)
        return _file(data, name, "application/zip")

    return app


def _photo(data: bytes) -> Response:
    """Фото за ID не змінюється: браузер може тримати його в кеші (лише свому)."""
    return Response(
        content=data,
        media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=86400, immutable"},
    )


def _file(data: bytes, filename: str, media_type: str) -> Response:
    """Файл для завантаження (сайт, Desktop). Ім'я — ASCII-безпечне + UTF-8 за RFC 5987."""
    from urllib.parse import quote

    ascii_name = filename.encode("ascii", "ignore").decode() or "file"
    disposition = f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(filename)}"
    return Response(
        content=data,
        media_type=media_type,
        headers={"Content-Disposition": disposition, "Cache-Control": "no-store"},
    )
