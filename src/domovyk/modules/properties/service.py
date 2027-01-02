"""Публічний інтерфейс модуля properties: об'єкти, адреси, юніти, верифікація власності.

FR-PRP-1..5. Інші модулі (оголошення, оренди) перевіряють власність лише через
`require_verified_owner` (правило 5).
"""

from __future__ import annotations

import logging
import re
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import PurePath

from domovyk.adapters.geocoder.base import GeocodedAddress, Geocoder, GeocoderError
from domovyk.adapters.images.base import ImageProcessor, ImageRejected
from domovyk.adapters.notifier.base import Notifier, NotifierError, try_delete_message
from domovyk.adapters.ownership.base import OwnershipReader, RegistryExtract, RegistryObject
from domovyk.adapters.storage.base import FileNotFoundInStorage, FileStorage
from domovyk.adapters.streets.base import StreetDirectory
from domovyk.core.clock import Clock
from domovyk.core.errors import (
    Conflict,
    ContactsInText,
    DuplicateAddress,
    InvalidInput,
    NotFound,
    OwnershipNotVerified,
    PermissionDenied,
    PhoneRequired,
    ProfileIncomplete,
    PropertyAlreadyYours,
    ServiceUnavailable,
    TooManyDocuments,
)
from domovyk.core.tx import Tx, TxManager
from domovyk.domain.contracts import names_match
from domovyk.domain.ownership import OwnershipFlag, address_matches, is_co_owned
from domovyk.domain.properties import (
    OWNERSHIP,
    VERIFICATION,
    OwnershipStatus,
    PropertyKind,
    UnitKind,
    VerificationStatus,
    building_key,
    can_collect_documents,
    clean_owner_name,
    clean_reason,
    clean_room_name,
    clean_short,
    clean_street,
    normalize_apartment,
    normalize_house_number,
    validate_area,
    validate_city_code,
    validate_floor,
    validate_rooms,
)
from domovyk.domain.property_profile import PROFILE_VERSION, completeness, find_contacts
from domovyk.modules.analytics.service import AnalyticsService, EventName, EventSource
from domovyk.modules.moderation.service import AuditAction, ModerationService, RiskSignal
from domovyk.modules.notifications.service import NotificationsService, NotificationType
from domovyk.modules.properties.repository import (
    NewBuilding,
    NewProperty,
    PropertiesRepository,
    StoredDocument,
    StoredPhoto,
    UnlocatedBuilding,
)
from domovyk.modules.properties.schemas import (
    OTHER_TEXT_FIELDS,
    RULE_KEYS,
    AddressCandidate,
    CityOut,
    CompletenessOut,
    DistrictOut,
    DocumentReading,
    OwnershipOut,
    OwnershipReading,
    OwnerSummary,
    PhotoOut,
    PropertyCreate,
    PropertyDetails,
    PropertyOut,
    PropertyRules,
    PropertyUpdate,
    QueueItem,
    ReadOwner,
    RoomIn,
    VerificationCase,
    VerificationOut,
)
from domovyk.modules.users.service import UserOut, UsersService

__all__ = [
    "AddressCandidate",
    "CityOut",
    "DistrictOut",
    "OwnershipOut",
    "OwnershipReading",
    "PhotoOut",
    "PropertiesConfig",
    "PropertiesService",
    "PropertyCreate",
    "PropertyDetails",
    "PropertyOut",
    "PropertyRules",
    "PropertyUpdate",
    "QueueItem",
    "RoomIn",
    "VerificationCase",
]

log = logging.getLogger(__name__)

PDF_MAGIC = b"%PDF-"
QUERY_MIN, QUERY_MAX = 3, 120
_FILENAME_SAFE = re.compile(r"[^\w .()-]+", re.UNICODE)


@dataclass(frozen=True)
class PropertiesConfig:
    dev_skip_ownership_check: bool = False  # FR-PRP-5, лише APP_ENV=dev (перевіряє config.py)
    allow_self_review: bool = False  # модератор перевіряє власний об'єкт — лише в dev
    max_documents: int = 5
    max_document_bytes: int = 10 * 1024 * 1024  # OWN-2: PDF до 10 МБ
    # Копія документа в чаті модератора живе не довше (ADR 0029; межа Telegram — 48 год).
    chat_copy_hours: int = 24
    queue_limit: int = 50
    # Рівень заповненості анкети (FR-PRP-8): з якого відсотка «середній» і «високий».
    completeness_medium_from: int = 40
    completeness_high_from: int = 75
    # Мінімальна заповненість анкети для публікації оголошення (FR-PRP-8).
    listing_min_completeness: int = 40
    # Місто за замовчуванням, коли клієнт його не передав (ADR 0008).
    default_city: str = "lviv"
    # Фото об'єкта (FR-PRP-10).
    max_photos: int = 15
    max_photo_bytes: int = 15 * 1024 * 1024
    # Ті самі фото в чужому об'єкті (FR-LST-5): відстань Геммінга між pHash, біт.
    photo_twin_max_distance: int = 6
    # Неперевірений (чи відхилений) об'єкт без нових документів стільки днів —
    # прибираємо, щоб ніхто не тримав чужу адресу (ADR 0024).
    unverified_ttl_days: int = 7


class PropertiesService:
    def __init__(
        self,
        tx: TxManager,
        repo: Callable[[Tx], PropertiesRepository],
        users: UsersService,
        moderation: ModerationService,
        analytics: AnalyticsService,
        notifications: NotificationsService,
        geocoder: Geocoder,
        storage: FileStorage,
        clock: Clock,
        config: PropertiesConfig,
        notifier: Notifier | None = None,
        images: ImageProcessor | None = None,
        streets: StreetDirectory | None = None,
        ownership_reader: OwnershipReader | None = None,
    ) -> None:
        self._tx = tx
        self._repo = repo
        self._users = users
        self._moderation = moderation
        self._analytics = analytics
        self._notifications = notifications
        self._geocoder = geocoder
        self._storage = storage
        self._clock = clock
        self._config = config
        self._notifier = notifier
        self._images = images
        self._streets = streets
        self._ownership_reader = ownership_reader
        self._release: Callable[[PropertyOut], Awaitable[bool]] | None = None
        self._listing_guard: Callable[[PropertyOut], Awaitable[None]] | None = None
        self._archived_hook: Callable[[Tx, uuid.UUID], Awaitable[None]] | None = None

    # ----------------------------------------------------------------- адреси

    async def cities(self) -> list[CityOut]:
        """Довідник міст: де Домовик працює (active) і куди йде (soon). ADR 0008."""
        async with self._tx.begin() as tx:
            return await self._repo(tx).list_cities()

    async def districts(self, city_code: str) -> list[DistrictOut]:
        """Райони міста для фільтра пошуку (FR-SRC-2)."""
        code = validate_city_code(city_code)
        async with self._tx.begin() as tx:
            return await self._repo(tx).list_districts(code)

    async def has_city(self, code: str) -> bool:
        """Чи є місто в довіднику (для міста в профілі користувача)."""
        return any(c.code == code for c in await self.cities())

    async def _active_city(self, code: str | None) -> CityOut:
        code = validate_city_code(code or self._config.default_city)
        async with self._tx.begin() as tx:
            city = await self._repo(tx).get_city(code)
        if city is None or city.status != "active":
            raise InvalidInput("У цьому місті Домовик поки не працює", field="city")
        return city

    async def suggest_streets(
        self, telegram_uid: int, query: str, city_code: str | None = None
    ) -> list[str]:
        """PRP-NEW: підказки вулиць під час набору — зі свого довідника, без геокодера."""
        await self.require_owner_account(telegram_uid)
        city = await self._active_city(city_code)
        if self._streets is None or len(query.strip()) < QUERY_MIN:
            return []
        return self._streets.suggest(query, city_code=city.code)

    async def search_address(
        self, telegram_uid: int, query: str, city_code: str | None = None
    ) -> list[AddressCandidate]:
        """PRP-NEW крок 2: знайти будинок у вибраному місті (FR-PRP-2)."""
        await self.require_owner_account(telegram_uid)
        city = await self._active_city(city_code)
        query = " ".join(query.split())
        if not QUERY_MIN <= len(query) <= QUERY_MAX:
            raise InvalidInput("Введи вулицю й номер будинку", field="query")
        try:
            found = await self._geocoder.search(query, city=city.name)
        except GeocoderError as exc:
            log.warning("Геокодер недоступний: %s", exc)
            raise ServiceUnavailable("Пошук адрес тимчасово не працює") from exc
        return [
            AddressCandidate(
                city_code=city.code,
                city=city.name,
                street=a.street,
                house_number=a.house_number,
                district=a.district,
                lat=a.lat,
                lon=a.lon,
                place_id=a.place_id,
            )
            for a in found
            if _valid_house(a.house_number)  # «12;14», «12-14» тощо — не один будинок
        ]

    async def locate_buildings(self, limit: int = 20) -> int:
        """Дошукати точки будинкам, яких геокодер не знайшов під час додавання (ADR 0038).

        Без точки оголошення є в списку, але не на карті. Геокодер — поза транзакцією.
        """
        async with self._tx.begin() as tx:
            buildings = await self._repo(tx).unlocated_buildings(limit)
        done = 0
        for b in buildings:
            try:
                found = await self._geocoder.search(f"{b.street} {b.house_number}", city=b.city)
            except GeocoderError as exc:
                log.warning("Геокодер недоступний: %s", exc)
                break
            hit = next((a for a in found if _same_building(a, b)), None)
            if hit is None or hit.lat is None or hit.lon is None:
                continue
            district = clean_short(hit.district, "district", 80)
            async with self._tx.begin() as tx:
                await self._repo(tx).set_location(b.id, hit.lat, hit.lon, district)
            done += 1
        return done

    # ---------------------------------------------------------------- об'єкти

    async def require_owner_account(self, telegram_uid: int) -> UserOut:
        """Активний акаунт з підтвердженим телефоном — без нього об'єкт не створити."""
        user = await self._users.require_active(telegram_uid)
        if not user.has_phone:
            raise PhoneRequired("Спершу підтверди номер телефону")
        return user

    async def create_property(
        self,
        telegram_uid: int,
        data: PropertyCreate,
        *,
        source: EventSource = EventSource.MINI_APP,
    ) -> PropertyOut:
        """PRP-NEW (FR-PRP-1..3). Адресу тримає лише підтверджена власність (ADR 0024):
        чужий неперевірений об'єкт не заважає, а дубль підтвердженої — блок і сигнал модератору."""
        user = await self.require_owner_account(telegram_uid)
        city = (await self._active_city(data.address.city_code)).code
        street = clean_street(data.address.street)
        house = normalize_house_number(data.address.house_number)
        key = building_key(city, street, house)
        apartment_norm = normalize_apartment(data.apartment)
        if data.kind is PropertyKind.APARTMENT and apartment_norm is None:
            raise InvalidInput("Вкажи номер квартири", field="apartment")
        if data.kind is PropertyKind.HOUSE:
            apartment_norm = None
        rooms = validate_rooms(data.rooms)
        area = validate_area(data.area)
        floor = validate_floor(data.floor)
        entrance = clean_short(data.entrance, "entrance")
        apartment = clean_short(data.apartment, "apartment") if apartment_norm else None

        duplicate_of: uuid.UUID | None = None
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            building_id = await repo.find_building(key)
            if building_id is not None:
                claims = await repo.claims_at(building_id, apartment_norm)
                if any(c.owner_user_id == user.id for c in claims):
                    raise PropertyAlreadyYours("Цей об'єкт уже є у твоєму списку")
                verified = [c for c in claims if c.ownership_status is OwnershipStatus.VERIFIED]
                if verified:
                    duplicate_of = verified[0].property_id
            if duplicate_of is None:
                if building_id is None:
                    building_id = await repo.create_building(
                        NewBuilding(
                            city_code=city,
                            street=street,
                            house_number=house,
                            normalized_key=key,
                            district=clean_short(data.address.district, "district", 80),
                            lat=data.address.lat,
                            lon=data.address.lon,
                            place_id=data.address.place_id,
                        )
                    )
                property_id = await repo.create_property(
                    NewProperty(
                        owner_user_id=user.id,
                        kind=data.kind,
                        building_id=building_id,
                        apartment=apartment,
                        apartment_norm=apartment_norm,
                        entrance=entrance,
                        floor=floor,
                        rooms=rooms,
                        area=area,
                    )
                )
                await repo.add_unit(property_id, UnitKind.ENTIRE, "", area)
                await self._analytics.record(
                    tx,
                    EventName.PROPERTY_CREATED,
                    user_id=user.id,
                    source=source,
                    props={"kind": data.kind.value},
                )
                return await self._must_get(repo, property_id)

        # Дубль чужої підтвердженої адреси: факт пишемо як доказ і одразу кличемо модераторів —
        # підозрілий акаунт перевіряють негайно, а не чекають накопичення сигналів.
        staff = await self._users.staff_ids()
        async with self._tx.begin() as tx:
            await self._moderation.add_risk_signal(
                tx,
                user.id,
                RiskSignal.DUPLICATE_ADDRESS,
                {"existing_property_id": str(duplicate_of)},
            )
            stamp = self._clock.now().strftime("%Y%m%d%H%M%S")
            for staff_id in staff:
                if staff_id == user.id:
                    continue
                await self._notifications.enqueue(
                    tx,
                    staff_id,
                    NotificationType.MODERATION_ALERT,
                    {
                        "reason": RiskSignal.DUPLICATE_ADDRESS.value,
                        "user_name": user.display_name,
                        "telegram_uid": user.telegram_uid,
                    },
                    dedupe_key=f"moderation_alert:{user.id}:{duplicate_of}:{staff_id}:{stamp}",
                )
        raise DuplicateAddress("Об'єкт за цією адресою вже є в Домовику")

    async def list_mine(self, telegram_uid: int) -> list[PropertyOut]:
        user = await self._users.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            props = await self._repo(tx).list_by_owner(user.id)
        return [self._with_completeness(p) for p in props]

    async def update_profile(
        self, telegram_uid: int, property_id: uuid.UUID, details: PropertyDetails
    ) -> PropertyOut:
        """Анкета об'єкта (FR-PRP-8): замінюється цілком. Адреса й власність не зачіпаються."""
        user = await self._users.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            prop = await self._owned(repo, property_id, user.id)
            _check_profile(prop, details)
            data = details.model_dump(mode="json", exclude_none=True, exclude=set(RULE_KEYS))
            # Правила проживання змінюють умови оренди, не анкета: лишаємо збережені.
            data |= _rules_of(prop)
            data["v"] = PROFILE_VERSION
            await repo.set_profile(property_id, data)
            return await self._must_get(repo, property_id)

    async def set_rules(
        self, telegram_uid: int, property_id: uuid.UUID, rules: PropertyRules
    ) -> None:
        """Правила проживання з умов оренди (ADR 0033). Чого не передали — лишається."""
        user = await self._users.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            prop = await self._owned(repo, property_id, user.id)
            data = prop.details.model_dump(mode="json", exclude_none=True)
            data |= rules.model_dump(mode="json", exclude_unset=True)
            data = {k: v for k, v in data.items() if v is not None}
            data["v"] = PROFILE_VERSION
            await repo.set_profile(property_id, data)

    async def get_mine(self, telegram_uid: int, property_id: uuid.UUID) -> PropertyOut:
        user = await self._users.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            return await self._owned(self._repo(tx), property_id, user.id)

    async def update_details(
        self, telegram_uid: int, property_id: uuid.UUID, data: PropertyUpdate
    ) -> PropertyOut:
        user = await self._users.require_active(telegram_uid)
        rooms = validate_rooms(data.rooms)
        area = validate_area(data.area)
        floor = validate_floor(data.floor)
        entrance = clean_short(data.entrance, "entrance")
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await self._owned(repo, property_id, user.id)
            await repo.update_details(
                property_id, entrance=entrance, floor=floor, rooms=rooms, area=area
            )
            return await self._must_get(repo, property_id)

    async def delete_property(self, telegram_uid: int, property_id: uuid.UUID) -> None:
        """Видалити об'єкт разом із перевірками власності, документами й фото (FR-PRP-9).

        Перевірку, що чекає на модератора, теж знімаємо: вона зникає з черги.
        Жива оренда — HasOpenLease; скасовані оренди стираються. Якщо була завершена
        оренда, об'єкт архівується: зникає у власника, а картка оренди з адресою
        лишається учасникам. Слід — в audit_log (лише ID і статус, без адреси).
        """
        user = await self._users.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            prop = await self._owned(self._repo(tx), property_id, user.id)
        if self._listing_guard is not None:
            await self._listing_guard(prop)
        archive = await self._release(prop) if self._release is not None else False
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            docs = await repo.all_documents_of_property(property_id)
            photos = await repo.list_photos(property_id)
            if archive:
                await repo.archive_property(property_id, self._clock.now())
                if self._archived_hook is not None:
                    await self._archived_hook(tx, property_id)
            else:
                await repo.delete_property(property_id)
            await self._moderation.audit(
                tx,
                user.id,
                AuditAction.PROPERTY_DELETE,
                "property",
                str(property_id),
                {
                    "ownership_status": prop.ownership_status.value,
                    "documents": len(docs),
                    "archived": archive,
                },
            )
        for key in [d.storage_key for d in docs] + [p.storage_key for p in photos]:
            await self._delete_file(key)

    async def add_room(
        self, telegram_uid: int, property_id: uuid.UUID, data: RoomIn
    ) -> PropertyOut:
        """PRP-UNITS (FR-PRP-3). Заборону здавати одночасно весь об'єкт і кімнату
        перевіряють оголошення й оренди (M3)."""
        user = await self._users.require_active(telegram_uid)
        name = clean_room_name(data.name)
        area = validate_area(data.area)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            prop = await self._owned(repo, property_id, user.id)
            if await repo.count_rooms(property_id) >= max(prop.rooms, 1):
                raise InvalidInput("Кімнат більше, ніж у об'єкті", field="rooms")
            await repo.add_unit(property_id, UnitKind.ROOM, name, area)
            return await self._must_get(repo, property_id)

    async def remove_room(
        self, telegram_uid: int, property_id: uuid.UUID, unit_id: uuid.UUID
    ) -> PropertyOut:
        user = await self._users.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await self._owned(repo, property_id, user.id)
            if not await repo.delete_room(property_id, unit_id):
                raise NotFound("Кімнату не знайдено")
            return await self._must_get(repo, property_id)

    # ---------------------------------------------- для інших модулів (правило 5)

    async def property_by_id(self, property_id: uuid.UUID) -> PropertyOut | None:
        """Для інших модулів (лічильники): права перевіряє модуль, що викликає."""
        async with self._tx.begin() as tx:
            return await self._repo(tx).get_property(property_id)

    async def lock_owned(self, tx: Tx, owner_user_id: uuid.UUID, property_id: uuid.UUID) -> None:
        """Для інших модулів: до кінця транзакції власник і квартира лишаються на місці.

        Порядок замків — людина, потім квартира. Видалення акаунта теж починає з рядка людини,
        а видалення чи архівування квартири рядка людини не змінює: одне одного не блокують.
        """
        await self._users.lock_active(tx, owner_user_id)
        if not await self._repo(tx).lock_owned(property_id, owner_user_id):
            raise NotFound("Об'єкт не знайдено")

    async def property_ids_of_owner(self, tx: Tx, owner_user_id: uuid.UUID) -> list[uuid.UUID]:
        """Для видалення акаунта: у його ж транзакції. Архівованих немає — їх уже почищено."""
        return [p.id for p in await self._repo(tx).list_by_owner(owner_user_id)]

    @property
    def listing_min_completeness(self) -> int:
        """Мінімальна заповненість анкети для публікації — нижня межа фільтра (FR-SRC-6)."""
        return self._config.listing_min_completeness

    async def properties_by_ids(self, property_ids: list[uuid.UUID]) -> list[PropertyOut]:
        """Для пошуку (M6): об'єкти з анкетою й заповненістю. Права перевіряє модуль, що кличе."""
        async with self._tx.begin() as tx:
            props = await self._repo(tx).properties_by_ids(property_ids)
        return [self._with_completeness(p) for p in props]

    async def property_ids_of_units(self, unit_ids: list[uuid.UUID]) -> dict[uuid.UUID, uuid.UUID]:
        """Юніт → об'єкт (для оголошень, які прив'язані до юнітів)."""
        async with self._tx.begin() as tx:
            return await self._repo(tx).property_ids_of_units(unit_ids)

    async def property_of_unit(self, unit_id: uuid.UUID) -> PropertyOut | None:
        """Для оренд: адреса й юніти об'єкта, до якого належить юніт."""
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            property_id = await repo.property_id_of_unit(unit_id)
            if property_id is None:
                return None
            # Архівований об'єкт теж: картка завершеної оренди показує адресу.
            return await repo.get_property(property_id, include_archived=True)

    async def verified_owner_name(self, property_id: uuid.UUID) -> str | None:
        """ПІБ власника(ів) з довідки (owner_name_in_doc) — для звірки з підписом договору.

        None — власність не підтверджено модератором (наприклад, dev-обхід).
        """
        async with self._tx.begin() as tx:
            v = await self._repo(tx).latest_verification(property_id)
        if v is None or v.status is not VerificationStatus.VERIFIED:
            return None
        return v.owner_name_in_doc

    def set_release_hook(self, hook: Callable[[PropertyOut], Awaitable[bool]]) -> None:
        """Модуль оренд звільняє об'єкт перед видаленням (без циклічних імпортів).

        Кидає HasOpenLease, якщо оренда жива; True — треба архівувати, а не стирати.
        """
        self._release = hook

    def set_listing_guard(self, hook: Callable[[PropertyOut], Awaitable[None]]) -> None:
        """Модуль оголошень забороняє видаляти об'єкт з опублікованим оголошенням."""
        self._listing_guard = hook

    def set_archived_hook(self, hook: Callable[[Tx, uuid.UUID], Awaitable[None]]) -> None:
        """Архівований об'єкт каскаду не дає: інструкцію з кодами стирає модуль guide."""
        self._archived_hook = hook

    async def photo_twins(self, property_id: uuid.UUID) -> list[uuid.UUID]:
        """Чужі об'єкти з тими самими фото (FR-LST-5): для сигналу модератору."""
        async with self._tx.begin() as tx:
            return await self._repo(tx).photo_twins(
                property_id, self._config.photo_twin_max_distance
            )

    async def require_verified_owner(
        self, user_id: uuid.UUID, property_id: uuid.UUID
    ) -> PropertyOut:
        """Перед публікацією оголошення й створенням оренди (FR-PRP-4)."""
        async with self._tx.begin() as tx:
            prop = await self._repo(tx).get_property(property_id)
        if prop is None or prop.owner_user_id != user_id:
            raise NotFound("Об'єкт не знайдено")
        if prop.ownership_status is not OwnershipStatus.VERIFIED:
            raise OwnershipNotVerified("Спершу підтверди власність")
        return prop

    async def require_listable(self, user_id: uuid.UUID, property_id: uuid.UUID) -> PropertyOut:
        """Перед публікацією оголошення (M6): власність підтверджена й анкета ≥ мінімуму."""
        prop = self._with_completeness(await self.require_verified_owner(user_id, property_id))
        if prop.completeness is None or not prop.completeness.publishable:
            raise ProfileIncomplete(
                "Анкета заповнена замало для оголошення",
                percent=prop.completeness.percent if prop.completeness else 0,
                required=self._config.listing_min_completeness,
            )
        return prop

    # ------------------------------------------------------- власність: власник

    async def ownership(self, telegram_uid: int, property_id: uuid.UUID) -> OwnershipOut:
        user = await self._users.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            prop = await self._owned(repo, property_id, user.id)
            return await self._ownership_out(repo, prop)

    async def upload_document(
        self,
        telegram_uid: int,
        property_id: uuid.UUID,
        filename: str,
        data: bytes,
    ) -> OwnershipOut:
        """OWN-2: PDF до 10 МБ, кілька файлів (довідка, довіреність, згода)."""
        user = await self._users.require_active(telegram_uid)
        if not data.startswith(PDF_MAGIC):
            raise InvalidInput("Потрібен PDF-файл", field="file")
        if len(data) > self._config.max_document_bytes:
            raise InvalidInput("Файл завеликий", field="file")
        name = _safe_filename(filename)
        doc_id = uuid.uuid4()

        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            prop = await self._owned(repo, property_id, user.id)
            if not can_collect_documents(prop.ownership_status):
                raise Conflict("Документи зараз не приймаються", field="ownership")
            current = await repo.open_verification(property_id)
            if current is None:
                verification_id = await repo.create_verification(
                    user.id, property_id, VerificationStatus.DRAFT
                )
                count = 0
            elif current.status is VerificationStatus.DRAFT:
                verification_id = current.id
                count = len(current.documents)
            else:
                raise Conflict("Документи вже на перевірці", field="ownership")
            if count >= self._config.max_documents:
                raise TooManyDocuments("Забагато файлів", field="file")
            key = f"ownership/{verification_id}/{doc_id}.pdf"
            await self._storage.put(key, data)
            try:
                await repo.add_document(doc_id, verification_id, key, name, len(data))
                result = await self._ownership_out(repo, prop)
            except Exception:
                await self._delete_file(key)
                raise
        return result

    async def remove_document(
        self, telegram_uid: int, property_id: uuid.UUID, document_id: uuid.UUID
    ) -> OwnershipOut:
        user = await self._users.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            prop = await self._owned(repo, property_id, user.id)
            current = await repo.open_verification(property_id)
            doc = await repo.get_document(document_id)
            if current is None or doc is None or doc.verification_id != current.id:
                raise NotFound("Файл не знайдено")
            if current.status is not VerificationStatus.DRAFT:
                raise Conflict("Документи вже на перевірці", field="ownership")
            await repo.delete_document(document_id)
            result = await self._ownership_out(repo, prop)
        await self._delete_file(doc.storage_key)
        return result

    async def submit_ownership(
        self,
        telegram_uid: int,
        property_id: uuid.UUID,
        *,
        source: EventSource = EventSource.MINI_APP,
    ) -> OwnershipOut:
        """OWN-2 «Надіслати на перевірку»: у чергу модератора (FR-PRP-4)."""
        user = await self._users.require_active(telegram_uid)
        now = self._clock.now()
        staff = await self._users.staff_ids()
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            prop = await self._owned(repo, property_id, user.id)
            current = await repo.open_verification(property_id)
            if current is None or current.status is not VerificationStatus.DRAFT:
                raise Conflict("Немає документів для перевірки", field="ownership")
            if not current.documents:
                raise InvalidInput("Додай хоча б один документ", field="file")
            VERIFICATION.transition(current.status, VerificationStatus.PENDING)
            OWNERSHIP.transition(prop.ownership_status, OwnershipStatus.PENDING)
            await repo.update_verification(
                current.id, status=VerificationStatus.PENDING, submitted_at=now
            )
            await repo.set_ownership(property_id, OwnershipStatus.PENDING, None)
            await self._analytics.record(
                tx, EventName.OWNERSHIP_SUBMITTED, user_id=user.id, source=source
            )
            # Модераторам — не частіше разу на годину (BOT_FLOWS §18, moderation_queue).
            hour = now.strftime("%Y%m%d%H")
            for staff_id in staff:
                await self._notifications.enqueue(
                    tx,
                    staff_id,
                    NotificationType.MODERATION_QUEUE,
                    {},
                    dedupe_key=f"moderation_queue:{staff_id}:{hour}",
                )
            return await self._ownership_out(repo, await self._must_get(repo, property_id))

    async def dev_verify(self, telegram_uid: int, property_id: uuid.UUID) -> OwnershipOut:
        """FR-PRP-5: `DEV_SKIP_OWNERSHIP_CHECK` схвалює одразу (is_dev_bypass = true)."""
        if not self._config.dev_skip_ownership_check:
            raise PermissionDenied("Dev-обхід вимкнено")
        user = await self._users.require_active(telegram_uid)
        now = self._clock.now()
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            prop = await self._owned(repo, property_id, user.id)
            OWNERSHIP.transition(prop.ownership_status, OwnershipStatus.VERIFIED)
            current = await repo.open_verification(property_id)
            if current is not None:  # відкриту перевірку закриваємо dev-рішенням
                await repo.update_verification(
                    current.id,
                    status=VerificationStatus.VERIFIED,
                    submitted_at=current.submitted_at or now,
                    decided_at=now,
                    is_dev_bypass=True,
                )
            else:
                await repo.create_verification(
                    user.id,
                    property_id,
                    VerificationStatus.VERIFIED,
                    is_dev_bypass=True,
                    submitted_at=now,
                    decided_at=now,
                )
            await repo.set_ownership(property_id, OwnershipStatus.VERIFIED, now)
            files = await self._close_rivals(tx, repo, prop, user.id)
            await self._moderation.audit(
                tx, user.id, AuditAction.OWNERSHIP_DEV_BYPASS, "property", str(property_id)
            )
            await self._analytics.record(
                tx,
                EventName.OWNERSHIP_VERIFIED,
                user_id=user.id,
                source=EventSource.MINI_APP,
                props={"dev_bypass": True},
            )
        for key in files:
            await self._delete_file(key)
        if current is not None:
            await self._decided(current.id)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            return await self._ownership_out(repo, await self._must_get(repo, property_id))

    # ---------------------------------------------------- власність: модератор

    async def pending_count(self, telegram_uid: int) -> int:
        await self._users.require_staff(telegram_uid)
        async with self._tx.begin() as tx:
            return await self._repo(tx).count_pending()

    async def verification_queue(self, telegram_uid: int) -> list[QueueItem]:
        """MOD-OWN: черга від найстаріших."""
        await self._users.require_staff(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            rows = await repo.list_pending(self._config.queue_limit)
            items: list[QueueItem] = []
            for row in rows:
                prop = await repo.get_property(row.property_id)
                if prop is None:
                    continue
                items.append(
                    QueueItem(
                        verification_id=row.verification_id,
                        property=self._with_completeness(prop),
                        owner=await self._owner_summary(tx, repo, row.user_id),
                        submitted_at=row.submitted_at,
                        documents_count=row.documents_count,
                        rival_claims=len(await repo.rival_claims(prop.id)),
                    )
                )
            return items

    async def verification_case(
        self, telegram_uid: int, verification_id: uuid.UUID
    ) -> VerificationCase:
        await self._users.require_staff(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            v = await self._verification(repo, verification_id)
            prop = await self._must_get(repo, v.property_id)
            return VerificationCase(
                verification=v,
                property=prop,
                owner=await self._owner_summary(tx, repo, v.user_id),
            )

    async def read_ownership_documents(
        self, telegram_uid: int, verification_id: uuid.UUID
    ) -> OwnershipReading:
        """MOD-OWN: що написано в довідці й чи збігається з об'єктом (ADR 0055).

        Лише підказка: нічого не зберігає й не вирішує. Файли стерто — читати нічого.
        """
        await self._users.require_staff(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            v = await self._verification(repo, verification_id)
            prop = await self._must_get(repo, v.property_id)
            docs = [d for d in await repo.list_documents(v.id) if d.deleted_at is None]
        if self._ownership_reader is None or v.status is not VerificationStatus.PENDING:
            return OwnershipReading(documents=[])
        account = await self._users.legal_name(v.user_id)
        readings: list[DocumentReading] = []
        for doc in docs:
            try:
                data = await self._storage.get(doc.storage_key)
            except FileNotFoundInStorage:
                continue  # щойно вирішили — файл уже стерто
            extract = await self._ownership_reader.read(data)
            readings.append(_reading(doc, extract, prop, account))
        return OwnershipReading(documents=readings, owner_name=_owner_name(readings))

    async def send_documents_to_chat(self, telegram_uid: int, verification_id: uuid.UUID) -> int:
        """Модератор отримує файли в чат із ботом: PDF у Mini App на телефонах не відкрити."""
        await self._users.require_staff(telegram_uid)
        if self._notifier is None:
            raise ServiceUnavailable("Надсилання файлів не налаштовано")
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            v = await self._verification(repo, verification_id)
            docs = [d for d in await repo.list_documents(v.id) if d.deleted_at is None]
        sent = 0
        for doc in docs:
            data = await self._storage.get(doc.storage_key)
            try:
                message_id = await self._notifier.send_document(telegram_uid, doc.filename, data)
            except NotifierError as exc:
                raise ServiceUnavailable("Не вдалося надіслати файл у чат") from exc
            try:
                async with self._tx.begin() as tx:
                    await self._repo(tx).add_chat_copy(
                        verification_id, telegram_uid, message_id, self._clock.now()
                    )
            except Exception:
                # Не запам'ятали — потім не приберемо. Тож прибираємо зараз.
                await try_delete_message(self._notifier, telegram_uid, message_id)
                raise
            sent += 1
        return sent

    async def approve(
        self, telegram_uid: int, verification_id: uuid.UUID, owner_name_in_doc: str
    ) -> VerificationCase:
        """MOD-OWN ✅: ПІБ з довідки — для звірки з підписом договору (FR-PRP-4, п. 3, 5)."""
        staff = await self._users.require_staff(telegram_uid)
        owner_name = clean_owner_name(owner_name_in_doc)
        now = self._clock.now()
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            v = await self._verification(repo, verification_id)
            self._check_reviewer(staff, v)
            prop = await self._must_get(repo, v.property_id)
            VERIFICATION.transition(v.status, VerificationStatus.VERIFIED)
            OWNERSHIP.transition(prop.ownership_status, OwnershipStatus.VERIFIED)
            await repo.update_verification(
                v.id,
                status=VerificationStatus.VERIFIED,
                decided_at=now,
                reviewed_by=staff.id,
                owner_name_in_doc=owner_name,
            )
            await repo.set_ownership(prop.id, OwnershipStatus.VERIFIED, now)
            files = await self._close_rivals(tx, repo, prop, staff.id)
            await self._moderation.audit(
                tx,
                staff.id,
                AuditAction.OWNERSHIP_APPROVE,
                "property",
                str(prop.id),
                {"verification_id": str(v.id)},
            )
            await self._analytics.record(
                tx, EventName.OWNERSHIP_VERIFIED, user_id=v.user_id, source=EventSource.MINI_APP
            )
            await self._notifications.enqueue(
                tx,
                v.user_id,
                NotificationType.OWNERSHIP_VERIFIED,
                _address_payload(prop),
                dedupe_key=f"ownership_verified:{v.id}",
            )
        for key in files:
            await self._delete_file(key)
        return await self._decided(verification_id)

    async def reject(
        self, telegram_uid: int, verification_id: uuid.UUID, reason: str
    ) -> VerificationCase:
        """MOD-OWN ❌: причина йде власнику, він може надіслати документи знову."""
        staff = await self._users.require_staff(telegram_uid)
        reason = clean_reason(reason)
        now = self._clock.now()
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            v = await self._verification(repo, verification_id)
            self._check_reviewer(staff, v)
            prop = await self._must_get(repo, v.property_id)
            VERIFICATION.transition(v.status, VerificationStatus.REJECTED)
            OWNERSHIP.transition(prop.ownership_status, OwnershipStatus.REJECTED)
            await repo.update_verification(
                v.id,
                status=VerificationStatus.REJECTED,
                decided_at=now,
                reviewed_by=staff.id,
                reject_reason=reason,
            )
            await repo.set_ownership(prop.id, OwnershipStatus.REJECTED, None)
            await self._moderation.audit(
                tx,
                staff.id,
                AuditAction.OWNERSHIP_REJECT,
                "property",
                str(prop.id),
                {"verification_id": str(v.id), "reason": reason},
            )
            await self._notifications.enqueue(
                tx,
                v.user_id,
                NotificationType.OWNERSHIP_REJECTED,
                {**_address_payload(prop), "reason": reason},
                dedupe_key=f"ownership_rejected:{v.id}",
            )
        return await self._decided(verification_id)

    async def _decided(self, verification_id: uuid.UUID) -> VerificationCase:
        """Рішення є — документ більше не потрібен (ADR 0029): стираємо файли й копії в чаті."""
        async with self._tx.begin() as tx:
            docs = await self._repo(tx).list_documents(verification_id)
        await self._erase_documents([d for d in docs if d.deleted_at is None])
        await self.remove_chat_copies()
        async with self._tx.begin() as tx:
            return await self._case(tx, self._repo(tx), verification_id)

    # ------------------------------------------------------------------ воркер

    async def expire_unverified(self) -> int:
        """ADR 0024: об'єкт без поданих документів N днів — прибираємо й кажемо власнику.

        Неперевірений рахуємо від створення, відхилений — від рішення модератора.
        Ті, що чекають на модератора (pending), не чіпаємо.
        """
        now = self._clock.now()
        cutoff = now - timedelta(days=self._config.unverified_ttl_days)
        async with self._tx.begin() as tx:
            ids = await self._repo(tx).stale_unverified(cutoff)
        closed = 0
        for property_id in ids:
            async with self._tx.begin() as tx:
                repo = self._repo(tx)
                prop = await repo.get_property(property_id)
                if prop is None or prop.ownership_status not in _CLOSABLE:
                    continue
                files = await self._close(
                    tx, repo, prop, None, reason="expired", days=self._config.unverified_ttl_days
                )
            for key in files:
                await self._delete_file(key)
            closed += 1
        return closed

    async def purge_documents(self) -> int:
        """FR-PRP-4, п. 4: страховка — файли, які не стерлися одразу після рішення."""
        async with self._tx.begin() as tx:
            docs = await self._repo(tx).documents_to_purge()
        return await self._erase_documents(docs)

    async def _erase_documents(self, docs: list[StoredDocument]) -> int:
        erased = 0
        for doc in docs:
            if not await self._delete_file(doc.storage_key):
                continue  # не позначаємо стертим: спробує purge_documents
            async with self._tx.begin() as tx:
                await self._repo(tx).mark_document_deleted(doc.id, self._clock.now())
            erased += 1
        return erased

    async def remove_chat_copies(self) -> int:
        """ADR 0029: прибрати документи з чатів модераторів — після рішення або за строком."""
        if self._notifier is None:
            return 0
        before = self._clock.now() - timedelta(hours=self._config.chat_copy_hours)
        async with self._tx.begin() as tx:
            copies = await self._repo(tx).chat_copies_to_remove(before)
        removed = 0
        for copy in copies:
            if not await try_delete_message(self._notifier, copy.chat_id, copy.message_id):
                continue
            async with self._tx.begin() as tx:
                await self._repo(tx).delete_chat_copy(copy.id)
            removed += 1
        return removed

    # --------------------------------------------------------------- службове

    # ------------------------------------------------------- фото (FR-PRP-10)

    async def photos(self, telegram_uid: int, property_id: uuid.UUID) -> list[PhotoOut]:
        user = await self._users.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await self._owned(repo, property_id, user.id)
            return [_photo_out(p) for p in await repo.list_photos(property_id)]

    async def add_photo(
        self, telegram_uid: int, property_id: uuid.UUID, data: bytes
    ) -> list[PhotoOut]:
        """JPEG/PNG/WebP до 15 МБ; зберігаємо зменшений JPEG без EXIF. Нове фото — в кінець."""
        user = await self._users.require_active(telegram_uid)
        if self._images is None:
            raise ServiceUnavailable("Обробка фото не налаштована")
        if len(data) > self._config.max_photo_bytes:
            raise InvalidInput("Фото завелике", field="file", reason="too_big")
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await self._owned(repo, property_id, user.id)
            if len(await repo.list_photos(property_id)) >= self._config.max_photos:
                raise InvalidInput("Забагато фото", field="file", reason="too_many")
        try:
            image = await self._images.prepare(data)
        except ImageRejected as e:
            raise InvalidInput(
                "Це не фото або воно не підходить", field="file", reason=e.reason
            ) from None

        photo_id = uuid.uuid4()
        key = f"photos/{property_id}/{photo_id}.jpg"
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await self._owned(repo, property_id, user.id)
            current = await repo.list_photos(property_id)
            if len(current) >= self._config.max_photos:
                raise InvalidInput("Забагато фото", field="file", reason="too_many")
            await self._storage.put(key, image.data)
            try:
                photo = StoredPhoto(
                    photo_id, property_id, key, len(current), image.width, image.height
                )
                await repo.add_photo(photo, image.phash)
                result = [_photo_out(p) for p in await repo.list_photos(property_id)]
            except Exception:
                await self._delete_file(key)
                raise
        return result

    async def delete_photo(
        self, telegram_uid: int, property_id: uuid.UUID, photo_id: uuid.UUID
    ) -> list[PhotoOut]:
        user = await self._users.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await self._owned(repo, property_id, user.id)
            photo = await self._photo_of(repo, property_id, photo_id)
            await repo.delete_photo(photo_id)
            rest = [p.id for p in await repo.list_photos(property_id) if p.id != photo_id]
            await repo.set_photo_positions(rest)
            result = [_photo_out(p) for p in await repo.list_photos(property_id)]
        await self._delete_file(photo.storage_key)
        return result

    async def make_cover(
        self, telegram_uid: int, property_id: uuid.UUID, photo_id: uuid.UUID
    ) -> list[PhotoOut]:
        """Зробити фото першим (обкладинкою); порядок інших не змінюється."""
        user = await self._users.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await self._owned(repo, property_id, user.id)
            await self._photo_of(repo, property_id, photo_id)
            order = [p.id for p in await repo.list_photos(property_id) if p.id != photo_id]
            await repo.set_photo_positions([photo_id, *order])
            return [_photo_out(p) for p in await repo.list_photos(property_id)]

    async def photo_file(
        self, telegram_uid: int, property_id: uuid.UUID, photo_id: uuid.UUID
    ) -> bytes:
        user = await self._users.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await self._owned(repo, property_id, user.id)
            photo = await self._photo_of(repo, property_id, photo_id)
        return await self._storage.get(photo.storage_key)

    # Для інших модулів (оренди, далі оголошення): доступ перевіряє модуль, що викликає.

    async def photos_of(self, property_id: uuid.UUID) -> list[PhotoOut]:
        async with self._tx.begin() as tx:
            return [_photo_out(p) for p in await self._repo(tx).list_photos(property_id)]

    async def photo_data(self, property_id: uuid.UUID, photo_id: uuid.UUID) -> bytes:
        async with self._tx.begin() as tx:
            photo = await self._photo_of(self._repo(tx), property_id, photo_id)
        return await self._storage.get(photo.storage_key)

    async def _photo_of(
        self, repo: PropertiesRepository, property_id: uuid.UUID, photo_id: uuid.UUID
    ) -> StoredPhoto:
        photo = await repo.get_photo(photo_id)
        if photo is None or photo.property_id != property_id:
            raise NotFound("Фото не знайдено")
        return photo

    async def _must_get(self, repo: PropertiesRepository, property_id: uuid.UUID) -> PropertyOut:
        prop = await repo.get_property(property_id)
        if prop is None:
            raise NotFound("Об'єкт не знайдено")
        return self._with_completeness(prop)

    async def _owned(
        self, repo: PropertiesRepository, property_id: uuid.UUID, user_id: uuid.UUID
    ) -> PropertyOut:
        """Чужий об'єкт виглядає як неіснуючий — не розкриваємо, що він є."""
        prop = await repo.get_property(property_id)
        if prop is None or prop.owner_user_id != user_id:
            raise NotFound("Об'єкт не знайдено")
        return self._with_completeness(prop)

    def _with_completeness(self, prop: PropertyOut) -> PropertyOut:
        answers: dict[str, object] = prop.details.model_dump()
        answers.update(rooms=prop.rooms, area_total=prop.area, floor=prop.floor)
        c = completeness(
            answers,
            medium_from=self._config.completeness_medium_from,
            high_from=self._config.completeness_high_from,
            publish_from=self._config.listing_min_completeness,
        )
        return prop.model_copy(
            update={
                "completeness": CompletenessOut(
                    percent=c.percent,
                    level=c.level,
                    publish_min=self._config.listing_min_completeness,
                    publishable=c.publishable,
                    answered=c.answered,
                    total=c.total,
                    missing_important=list(c.missing_important),
                    sections=c.sections,
                )
            }
        )

    @staticmethod
    async def _verification(
        repo: PropertiesRepository, verification_id: uuid.UUID
    ) -> VerificationOut:
        v = await repo.get_verification(verification_id)
        if v is None:
            raise NotFound("Перевірку не знайдено")
        return v

    def _check_reviewer(self, staff: UserOut, v: VerificationOut) -> None:
        if v.user_id == staff.id and not self._config.allow_self_review:
            raise PermissionDenied("Не можна перевіряти власний об'єкт")

    def _expires_at(self, prop: PropertyOut, current: VerificationOut | None) -> datetime | None:
        """Коли неперевірений об'єкт приберемо (ADR 0024); None — поки чекає модератора."""
        ttl = timedelta(days=self._config.unverified_ttl_days)
        if prop.ownership_status is OwnershipStatus.UNVERIFIED:
            return prop.created_at + ttl
        if prop.ownership_status is OwnershipStatus.REJECTED:
            decided = current.decided_at if current is not None else None
            return (decided or prop.created_at) + ttl
        return None

    async def _close_rivals(
        self, tx: Tx, repo: PropertiesRepository, prop: PropertyOut, actor_id: uuid.UUID
    ) -> list[str]:
        """Власність підтверджено — інші заявки на ту саму адресу знімаємо (ADR 0024).

        Повертає ключі файлів: їх видаляють після транзакції.
        """
        rivals = await repo.rival_claims(prop.id)
        if any(r.ownership_status is OwnershipStatus.VERIFIED for r in rivals):
            raise Conflict("Цю адресу вже підтвердив інший власник", field="ownership")
        files: list[str] = []
        for rival in rivals:
            other = await repo.get_property(rival.property_id)
            if other is not None:
                files += await self._close(tx, repo, other, actor_id, reason="claimed")
        return files

    async def _close(
        self,
        tx: Tx,
        repo: PropertiesRepository,
        prop: PropertyOut,
        actor_id: uuid.UUID | None,
        *,
        reason: str,
        days: int | None = None,
    ) -> list[str]:
        """Прибрати неперевірений об'єкт системою: без оренд і оголошень він порожній.

        Слід — в audit_log (ID і причина), власнику — сповіщення з адресою (це його об'єкт).
        """
        files = [d.storage_key for d in await repo.all_documents_of_property(prop.id)]
        files += [p.storage_key for p in await repo.list_photos(prop.id)]
        await repo.delete_property(prop.id)
        await self._moderation.audit(
            tx,
            actor_id,
            AuditAction.PROPERTY_CLOSE,
            "property",
            str(prop.id),
            {"reason": reason, "ownership_status": prop.ownership_status.value},
        )
        payload: dict[str, str | int | None] = {**_address_payload(prop), "reason": reason}
        if days is not None:
            payload["days"] = days
        await self._notifications.enqueue(
            tx,
            prop.owner_user_id,
            NotificationType.PROPERTY_CLOSED,
            payload,
            dedupe_key=f"property_closed:{prop.id}",
        )
        return files

    async def _ownership_out(self, repo: PropertiesRepository, prop: PropertyOut) -> OwnershipOut:
        current = await repo.open_verification(prop.id) or await repo.latest_verification(prop.id)
        return OwnershipOut(
            property_id=prop.id,
            ownership_status=prop.ownership_status,
            verification=current,
            expires_at=self._expires_at(prop, current),
            dev_bypass_available=self._config.dev_skip_ownership_check,
            max_documents=self._config.max_documents,
            max_document_mb=self._config.max_document_bytes // (1024 * 1024),
        )

    async def _owner_summary(
        self, tx: Tx, repo: PropertiesRepository, user_id: uuid.UUID
    ) -> OwnerSummary:
        user = await self._users.get_by_id(user_id)
        if user is None:
            raise NotFound("Власника не знайдено")
        return OwnerSummary(
            user_id=user.id,
            display_name=user.display_name,
            registered_at=user.created_at,
            risk_signals=await self._moderation.count_risk_signals(tx, user.id),
            properties_count=await repo.count_by_owner(user.id),
        )

    async def _case(
        self, tx: Tx, repo: PropertiesRepository, verification_id: uuid.UUID
    ) -> VerificationCase:
        v = await self._verification(repo, verification_id)
        return VerificationCase(
            verification=v,
            property=await self._must_get(repo, v.property_id),
            owner=await self._owner_summary(tx, repo, v.user_id),
            rival_claims=len(await repo.rival_claims(v.property_id)),
        )

    async def _delete_file(self, key: str) -> bool:
        try:
            await self._storage.delete(key)
        except Exception:  # файл видалить наступне прибирання; не валимо операцію
            log.exception("Не вдалося видалити файл зі сховища")
            return False
        return True


def _reading(
    doc: StoredDocument, extract: RegistryExtract | None, prop: PropertyOut, account: str | None
) -> DocumentReading:
    out = DocumentReading(
        document_id=doc.id,
        filename=doc.filename,
        recognized=extract is not None,
        owners=[],
        flags=[],
    )
    if extract is None:
        return out
    out.number, out.formed_at = extract.number, extract.formed_at
    flags = out.flags
    if extract.by_person:
        flags.append(OwnershipFlag.BY_PERSON)
    found, out.address_match = _find_object(extract, prop)
    if found is None:
        # Чуже майно з довідки за особою модератору не показуємо — лише що цієї адреси там немає.
        if extract.objects:
            unsure = out.address_match is None
            flags.append(OwnershipFlag.ADDRESS_UNSURE if unsure else OwnershipFlag.ADDRESS_MISMATCH)
        elif extract.complete:
            flags.append(OwnershipFlag.NOTHING_FOUND)
    else:
        out.address = found.address
        if out.address_match is None:
            flags.append(OwnershipFlag.ADDRESS_UNSURE)
        elif not out.address_match:
            flags.append(OwnershipFlag.ADDRESS_MISMATCH)
        out.owners = [
            ReadOwner(name=o.name, share=o.share, is_account=names_match(o.name, account))
            for o in found.owners
        ]
        if not out.owners or account is None:
            flags.append(OwnershipFlag.OWNER_UNSURE)
        elif not any(o.is_account for o in out.owners):
            flags.append(OwnershipFlag.OWNER_MISMATCH)
        if is_co_owned(
            [o.name for o in out.owners], [o.share for o in out.owners], common=found.common
        ):
            flags.append(OwnershipFlag.CO_OWNED)
    if extract.encumbered:
        flags.append(OwnershipFlag.ENCUMBERED)
    if extract.mortgaged:
        flags.append(OwnershipFlag.MORTGAGED)
    if not extract.complete or extract.encumbered is None or extract.mortgaged is None:
        flags.append(OwnershipFlag.INCOMPLETE)
    return out


def _find_object(
    extract: RegistryExtract, prop: PropertyOut
) -> tuple[RegistryObject | None, bool | None]:
    """Об'єкт із довідки на адресу картки. Новий реєстр іде першим і важливіший за старий."""
    rated = [
        (
            o,
            address_matches(
                o.address,
                city=prop.city,
                street=prop.street,
                house_number=prop.house_number,
                apartment=prop.apartment,
            ),
        )
        for o in extract.objects
    ]
    for wanted in (True, None):
        for obj, match in rated:
            if match is wanted and (wanted or not extract.by_person):
                return obj, match
    if rated and not extract.by_person:
        return rated[0]
    unsure = not rated or any(match is None for _, match in rated)
    return None, None if unsure else False


def _owner_name(readings: list[DocumentReading]) -> str | None:
    """Одне ім'я: з ним звіряємо підпис договору. Неоднозначно, чиє саме, — порожньо."""
    names: dict[str, str] = {}
    for r in readings:
        if r.address_match is not True:
            continue
        for o in r.owners:
            if o.is_account:
                return o.name
            names.setdefault(o.name.casefold(), o.name)
    return next(iter(names.values())) if len(names) == 1 else None


def _rules_of(prop: PropertyOut) -> dict[str, object]:
    return prop.details.model_dump(mode="json", exclude_none=True, include=set(RULE_KEYS))


def _check_profile(prop: PropertyOut, d: PropertyDetails) -> None:
    """Узгодженість анкети з карткою об'єкта."""
    if prop.area is not None and d.area_kitchen is not None and d.area_kitchen > prop.area:
        raise InvalidInput("Кухня більша за загальну площу", field="area_kitchen")
    if d.description is not None:
        if not d.description.strip():
            raise InvalidInput("Порожній опис", field="description")
        if find_contacts(d.description):
            raise ContactsInText("Контакти в описі", field="description")
    if d.blackout and find_contacts(d.blackout):
        raise ContactsInText("Контакти в описі автономії", field="blackout")
    # Свій варіант до «інше» видно в оголошенні — контактів там теж не може бути.
    for key in OTHER_TEXT_FIELDS:
        other = getattr(d, f"{key}_other")
        if other and find_contacts(other):
            raise ContactsInText("Контакти у своєму варіанті", field=f"{key}_other")


def _same_building(found: GeocodedAddress, building: UnlocatedBuilding) -> bool:
    """Геокодер може повернути сусідній номер — точка чужого будинку гірша, ніж жодної."""
    try:
        key = building_key(building.city_code, found.street, found.house_number)
    except InvalidInput:
        return False
    return key == building.normalized_key


def _valid_house(house_number: str) -> bool:
    try:
        normalize_house_number(house_number)
    except InvalidInput:
        return False
    return True


def _safe_filename(filename: str) -> str:
    name = PurePath(filename.replace("\\", "/")).name
    name = _FILENAME_SAFE.sub("_", name).strip(" .") or "document"
    if not name.lower().endswith(".pdf"):
        name += ".pdf"
    if len(name) > 100:
        name = name[:96] + ".pdf"
    return name


# Що система може прибрати сама: лише без підтвердженої власності й не в черзі модератора.
_CLOSABLE = frozenset({OwnershipStatus.UNVERIFIED, OwnershipStatus.REJECTED})


def _address_payload(prop: PropertyOut) -> dict[str, str | None]:
    """Що треба для тексту сповіщення. Адресу бачить лише власник — це його об'єкт."""
    return {
        "property_id": str(prop.id),
        "street": prop.street,
        "house_number": prop.house_number,
        "apartment": prop.apartment,
    }


def _photo_out(p: StoredPhoto) -> PhotoOut:
    return PhotoOut(id=p.id, position=p.position, width=p.width, height=p.height)
