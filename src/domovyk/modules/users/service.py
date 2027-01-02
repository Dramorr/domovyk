"""Публічний інтерфейс модуля users: реєстрація, телефон, профіль, ролі, видалення.

FR-USR-1..5. Інші модулі й інтерфейси працюють з акаунтами лише через цей файл.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import date, timedelta

from domovyk.adapters.images.base import ImageProcessor, ImageRejected
from domovyk.adapters.storage.base import FileStorage
from domovyk.core.clock import Clock, to_kyiv
from domovyk.core.crypto import normalize_phone, phone_hash
from domovyk.core.errors import (
    AccountInactive,
    AlreadyRegistered,
    Banned,
    Conflict,
    ConsentOutdated,
    HasOpenLease,
    InvalidInput,
    NotFound,
    NotRegistered,
    NotStaff,
    ProtectedRole,
)
from domovyk.core.tx import Tx, TxManager
from domovyk.domain.names import clean_name_part, full_name
from domovyk.domain.users import (
    AppMode,
    ConsentDocument,
    IdentityProvider,
    UserRole,
    UserStatus,
    age_on,
    can_use_app,
    check_birth_date,
    clean_email,
    is_staff,
    new_role_for_moderator_change,
    normalize_display_name,
    require_admin,
)
from domovyk.modules.analytics.service import AnalyticsService, EventName, EventSource
from domovyk.modules.moderation.service import AuditAction, BanIdentifiers, ModerationService
from domovyk.modules.users.repository import UsersRepository
from domovyk.modules.users.schemas import (
    ConsentInfo,
    PartyProfile,
    PersonalIn,
    PersonalOut,
    TenantProfile,
    UserOut,
)

__all__ = [
    "AppMode",
    "ConsentInfo",
    "PersonalIn",
    "PersonalOut",
    "TenantProfile",
    "UserOut",
    "UsersConfig",
    "UsersService",
]

# Ім'я, яке лишається замість справжнього після видалення акаунта (FR-USR-5).
DELETED_NAME = "deleted"
# Причина автоматичного бану, коли забанена людина реєструється знову.
REREGISTRATION_REASON = "reregistration_attempt"


@dataclass(frozen=True)
class UsersConfig:
    hmac_secret: str
    admin_telegram_ids: frozenset[int]
    terms_version: str
    privacy_version: str
    terms_url: str
    privacy_url: str
    # Мінімальний вік, щоб орендувати чи здавати (повна дієздатність, ЦКУ ст. 34; ADR 0016).
    min_age: int = 18
    avatar_max_bytes: int = 15 * 1024 * 1024
    # «У мережі» (ADR 0048): відкритий застосунок озивається раз на 5 с, позначку оновлюємо рідше.
    online_seconds: int = 40
    touch_seconds: int = 15


class UsersService:
    def __init__(
        self,
        tx: TxManager,
        repo: Callable[[Tx], UsersRepository],
        moderation: ModerationService,
        analytics: AnalyticsService,
        clock: Clock,
        config: UsersConfig,
        *,
        storage: FileStorage | None = None,
        images: ImageProcessor | None = None,
    ) -> None:
        self._storage = storage
        self._images = images
        self._city_check: Callable[[str], Awaitable[bool]] | None = None
        self._tx = tx
        self._repo = repo
        self._moderation = moderation
        self._analytics = analytics
        self._clock = clock
        self._config = config
        self._delete_guard: Callable[[uuid.UUID], Awaitable[bool]] | None = None
        self._banned_hook: Callable[[uuid.UUID], Awaitable[None]] | None = None
        self._unbanned_hook: Callable[[uuid.UUID], Awaitable[None]] | None = None
        self._deleted_hook: Callable[[Tx, uuid.UUID], Awaitable[None]] | None = None
        self._renamed_hook: Callable[[uuid.UUID, str], Awaitable[None]] | None = None

    def set_city_check(self, check: Callable[[str], Awaitable[bool]]) -> None:
        """Довідник міст веде модуль об'єктів: він і каже, чи є таке місто."""
        self._city_check = check

    def set_delete_guard(self, guard: Callable[[uuid.UUID], Awaitable[bool]]) -> None:
        """Модуль оренд каже, чи є в людини жива оренда (FR-USR-5), без циклічних імпортів."""
        self._delete_guard = guard

    def set_ban_hooks(
        self,
        banned: Callable[[uuid.UUID], Awaitable[None]],
        unbanned: Callable[[uuid.UUID], Awaitable[None]],
    ) -> None:
        """Модуль оголошень ховає оголошення забаненого й повертає після розбану (FR-CMP-4)."""
        self._banned_hook = banned
        self._unbanned_hook = unbanned

    def set_deleted_hook(self, hook: Callable[[Tx, uuid.UUID], Awaitable[None]]) -> None:
        """Модуль auth стирає пароль і сесії в тій самій транзакції (FR-USR-5)."""
        self._deleted_hook = hook

    def set_renamed_hook(self, hook: Callable[[uuid.UUID, str], Awaitable[None]]) -> None:
        """Модуль договорів переробляє ще не підписаний договір з новим ПІБ (ADR 0054)."""
        self._renamed_hook = hook

    # ------------------------------------------------------------------ читання

    def consent_info(self) -> ConsentInfo:
        c = self._config
        return ConsentInfo(
            terms_version=c.terms_version,
            privacy_version=c.privacy_version,
            terms_url=c.terms_url,
            privacy_url=c.privacy_url,
        )

    async def find_by_telegram(self, telegram_uid: int) -> UserOut | None:
        """Акаунт за Telegram ID або None. Бутстрап-адмін отримує роль тут же."""
        async with self._tx.begin() as tx:
            user = await self._repo(tx).get_by_identity(
                IdentityProvider.TELEGRAM, str(telegram_uid)
            )
            if user is None:
                return None
            return await self._sync_bootstrap_admin(tx, user)

    async def find_by_phone(self, phone: str) -> UserOut | None:
        """Акаунт за підтвердженим номером (E.164) — для входу."""
        async with self._tx.begin() as tx:
            return await self._repo(tx).get_by_identity(IdentityProvider.PHONE, phone)

    async def is_banned(self, telegram_uid: int, phone: str | None) -> bool:
        """Ще без акаунта: чи є бан за Telegram або номером (FR-USR-2)."""
        ids = BanIdentifiers(
            telegram_uid=str(telegram_uid),
            phone_hash=phone_hash(phone, self._config.hmac_secret) if phone else None,
        )
        async with self._tx.begin() as tx:
            return await self._moderation.find_active_ban(tx, ids) is not None

    async def require_active(self, telegram_uid: int) -> UserOut:
        user = await self.find_by_telegram(telegram_uid)
        if user is None:
            raise NotRegistered()
        _check_active(user.status)
        return user

    async def lock_active(self, tx: Tx, user_id: uuid.UUID) -> None:
        """Для інших модулів: акаунт чинний і до кінця транзакції ним лишиться.

        Видалення акаунта починається зі зміни цього ж рядка, тож хтось із двох зачекає.
        """
        status = await self._repo(tx).lock_status(user_id)
        if status is None:
            raise NotRegistered()
        _check_active(status)

    async def require_staff(self, telegram_uid: int) -> UserOut:
        """Активний модератор або адмін (черги модерації, FR-MOD-1)."""
        user = await self.require_active(telegram_uid)
        if not is_staff(user.role):
            raise NotStaff("Лише для модераторів")
        return user

    async def get_by_id(self, user_id: uuid.UUID) -> UserOut | None:
        """Для інших модулів: ім'я, роль, Telegram ID власника тощо."""
        async with self._tx.begin() as tx:
            return await self._repo(tx).get(user_id)

    async def touch(self, telegram_uid: int) -> None:
        """Застосунок відкрито на екрані (ADR 0048)."""
        now = self._clock.now()
        stale = now - timedelta(seconds=self._config.touch_seconds)
        async with self._tx.begin() as tx:
            await self._repo(tx).touch(IdentityProvider.TELEGRAM, str(telegram_uid), now, stale)

    async def online(self, user_id: uuid.UUID) -> bool:
        """Лише «зараз у застосунку»; коли був востаннє — не кажемо нікому."""
        since = self._clock.now() - timedelta(seconds=self._config.online_seconds)
        async with self._tx.begin() as tx:
            return await self._repo(tx).active_since(user_id, since)

    async def party_profile(self, user_id: uuid.UUID) -> PartyProfile | None:
        """Для заявок (FR-APP-1): ім'я, з якого часу на Домовику, вік. Без контактів."""
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            user = await repo.get(user_id)
            if user is None:
                return None
            personal = await repo.get_personal(user_id)
        today = to_kyiv(self._clock.now()).date()
        return PartyProfile(
            user_id=user.id,
            display_name=user.display_name,
            member_since=user.created_at,
            avatar_version=user.avatar_version,
            age=age_on(personal.birth_date, today) if personal.birth_date else None,
        )

    async def contact_phone(self, user_id: uuid.UUID) -> str | None:
        """Підтверджений номер — лише після схвалення заявки або в чинній оренді (правило 9)."""
        async with self._tx.begin() as tx:
            return await self._repo(tx).identity_uid(user_id, IdentityProvider.PHONE)

    async def staff_ids(self) -> list[uuid.UUID]:
        """Активні модератори й адміни — кому слати черги модерації."""
        async with self._tx.begin() as tx:
            return await self._repo(tx).list_staff_ids()

    async def admin_ids(self) -> list[uuid.UUID]:
        """Активні адміни — кому слати «Написати нам» (FR-BETA-3)."""
        async with self._tx.begin() as tx:
            return await self._repo(tx).list_admin_ids()

    async def get_tenant_profile(self, telegram_uid: int) -> TenantProfile:
        user = await self.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            return await self._repo(tx).get_tenant_profile(user.id) or TenantProfile()

    # --------------------------------------------------------------- реєстрація

    async def register(
        self,
        telegram_uid: int,
        display_name: str | None = None,
        *,
        last_name: str | None = None,
        first_name: str | None = None,
        middle_name: str | None = None,
        terms_version: str,
        privacy_version: str,
        birth_date: date | None = None,
        phone: str | None = None,
        mode: AppMode | None = None,
        city_code: str | None = None,
        source: EventSource = EventSource.MINI_APP,
    ) -> UserOut:
        """Новий акаунт: згода з поточними версіями документів, ім'я, номер (FR-USR-1, FR-USR-2).

        Відображуване ім'я — саме ім'я, без прізвища (ADR 0037). Пароль ставить модуль auth.
        """
        c = self._config
        if terms_version != c.terms_version or privacy_version != c.privacy_version:
            raise ConsentOutdated()
        personal = await self._clean_personal(
            PersonalIn(
                last_name=last_name,
                first_name=first_name,
                middle_name=middle_name,
                birth_date=birth_date,
                city_code=city_code,
            )
        )
        name = normalize_display_name(display_name or personal.first_name or "")
        e164 = self.clean_phone(phone) if phone else None
        ids = BanIdentifiers(
            telegram_uid=str(telegram_uid),
            phone_hash=phone_hash(e164, c.hmac_secret) if e164 else None,
        )

        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            ban = await self._moderation.find_active_ban(tx, ids)
            if ban is not None and e164 is not None:
                # Забанена людина під новим Telegram чи номером: акаунта не буде (FR-USR-2).
                known = await self._moderation.find_active_ban(
                    tx, BanIdentifiers(telegram_uid=str(telegram_uid))
                )
                if known is None:
                    await self._moderation.ban(
                        tx, ids, reason=REREGISTRATION_REASON, user_id=None, actor_id=None
                    )
            if ban is None:
                return await self._create(
                    tx, repo, telegram_uid, name, personal, e164, mode, source
                )
        raise Banned()

    async def _create(
        self,
        tx: Tx,
        repo: UsersRepository,
        telegram_uid: int,
        name: str,
        personal: PersonalIn,
        phone: str | None,
        mode: AppMode | None,
        source: EventSource,
    ) -> UserOut:
        c = self._config
        now = self._clock.now()
        if await repo.get_by_identity(IdentityProvider.TELEGRAM, str(telegram_uid)):
            raise AlreadyRegistered()
        if phone and await repo.get_by_identity(IdentityProvider.PHONE, phone):
            raise Conflict("Номер уже прив'язано до іншого акаунта", field="phone")
        is_admin = telegram_uid in c.admin_telegram_ids
        user_id = await repo.create(name, UserRole.ADMIN if is_admin else UserRole.USER)
        await repo.set_personal(user_id, personal)
        await repo.add_identity(
            user_id,
            IdentityProvider.TELEGRAM,
            str(telegram_uid),
            is_contact=False,
            verified_at=now,
        )
        if phone:
            await repo.add_identity(
                user_id, IdentityProvider.PHONE, phone, is_contact=True, verified_at=now
            )
        if mode is not None:
            await repo.set_mode(user_id, mode)
        await repo.add_consent(user_id, ConsentDocument.TERMS, c.terms_version, now)
        await repo.add_consent(user_id, ConsentDocument.PRIVACY, c.privacy_version, now)
        if is_admin:
            await self._moderation.audit(
                tx, None, AuditAction.ROLE_BOOTSTRAP, "user", str(user_id), {"role": "admin"}
            )
        await self._analytics.record(tx, EventName.REGISTERED, user_id=user_id, source=source)
        return await self._must_get(repo, user_id)

    @staticmethod
    def clean_phone(phone: str) -> str:
        digits = normalize_phone(phone)
        if not 8 <= len(digits) <= 15:
            raise InvalidInput("Некоректний номер", field="phone")
        return "+" + digits

    async def add_phone(self, telegram_uid: int, phone: str) -> UserOut:
        """ONB-3: номер із контакту Telegram, який людина надіслала сама (FR-USR-1, FR-USR-2).

        Номер для контактів зберігаємо, для банів — лише його HMAC-хеш.
        """
        e164 = self.clean_phone(phone)
        hashed = phone_hash(e164, self._config.hmac_secret)

        banned_now = False
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            user = await repo.get_by_identity(IdentityProvider.TELEGRAM, str(telegram_uid))
            if user is None:
                raise NotRegistered()
            if not can_use_app(user.status):
                raise Banned() if user.status is UserStatus.BANNED else AccountInactive()

            ban = await self._moderation.find_active_ban(tx, BanIdentifiers(phone_hash=hashed))
            if ban is not None:
                # Забанена людина під новим Telegram: блокуємо й цей акаунт (FR-USR-2).
                await repo.set_status(user.id, UserStatus.BANNED)
                await self._moderation.ban(
                    tx,
                    BanIdentifiers(telegram_uid=str(telegram_uid), phone_hash=hashed),
                    reason=REREGISTRATION_REASON,
                    user_id=user.id,
                    actor_id=None,
                )
                banned_now = True
            else:
                owner = await repo.get_by_identity(IdentityProvider.PHONE, e164)
                if owner is not None and owner.id != user.id:
                    raise Conflict("Номер уже прив'язано до іншого акаунта", field="phone")
                if owner is None:
                    await repo.remove_identities(user.id, [IdentityProvider.PHONE])
                    await repo.add_identity(
                        user.id,
                        IdentityProvider.PHONE,
                        e164,
                        is_contact=True,
                        verified_at=self._clock.now(),
                    )
                result = await self._must_get(repo, user.id)
        if banned_now:
            if self._banned_hook is not None:
                await self._banned_hook(user.id)
            raise Banned()
        return result

    # ------------------------------------------------------------------ профіль

    async def set_mode(self, telegram_uid: int, mode: AppMode) -> UserOut:
        """ONB-4 і перемикач режиму (ADR 0006): що людина бачить за замовчуванням."""
        user = await self.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await repo.set_mode(user.id, mode)
            return await self._must_get(repo, user.id)

    async def update_display_name(self, telegram_uid: int, display_name: str) -> UserOut:
        user = await self.require_active(telegram_uid)
        name = normalize_display_name(display_name)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await repo.set_display_name(user.id, name)
            return await self._must_get(repo, user.id)

    async def update_tenant_profile(
        self, telegram_uid: int, profile: TenantProfile
    ) -> TenantProfile:
        user = await self.require_active(telegram_uid)
        cleaned = profile.model_copy(
            update={
                "about": _clean(profile.about),
                "occupation": _clean(profile.occupation),
                "pets_details": _clean(profile.pets_details) if profile.has_pets else None,
            }
        )
        async with self._tx.begin() as tx:
            await self._repo(tx).upsert_tenant_profile(user.id, cleaned)
        return cleaned

    # ------------------------------------------------- персональні дані (ADR 0016)

    async def personal(self, telegram_uid: int) -> PersonalOut:
        """ПІБ, дата народження, місто й підтверджений номер — лише самій людині."""
        user = await self.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            data = await repo.get_personal(user.id)
            phone = await repo.identity_uid(user.id, IdentityProvider.PHONE)
        return PersonalOut(**data.model_dump(), phone=phone)

    async def update_personal(self, telegram_uid: int, data: PersonalIn) -> PersonalOut:
        user = await self.require_active(telegram_uid)
        cleaned = await self._clean_personal(data)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            before = await repo.get_personal(user.id)
            if _full_name(before) and not _full_name(cleaned):
                raise InvalidInput("Прізвище й ім'я обов'язкові", field="last_name")
            await repo.set_personal(user.id, cleaned)
            if (
                cleaned.first_name
                and user.display_name == before.first_name
                and cleaned.first_name != before.first_name
            ):
                # Своє ім'я для інших людина не обирала — воно йде за ім'ям.
                await repo.set_display_name(user.id, normalize_display_name(cleaned.first_name))
        name = _full_name(cleaned)
        if name and name != _full_name(before) and self._renamed_hook is not None:
            await self._renamed_hook(user.id, name)
        return await self.personal(telegram_uid)

    async def _clean_personal(self, data: PersonalIn) -> PersonalIn:
        last, first, middle = map(_clean, (data.last_name, data.first_name, data.middle_name))
        if last or first or middle:
            last = clean_name_part(last or "", "last_name")
            first = clean_name_part(first or "", "first_name")
            middle = clean_name_part(middle, "middle_name") if middle else None
        if data.birth_date is not None:
            today = self._clock.now().date()
            check_birth_date(data.birth_date, today, self._config.min_age)
        city = _clean(data.city_code)
        if city is not None and self._city_check is not None and not await self._city_check(city):
            raise InvalidInput("Такого міста немає в довіднику", field="city_code")
        email = _clean(data.recovery_email)
        return PersonalIn(
            last_name=last,
            first_name=first,
            middle_name=middle,
            birth_date=data.birth_date,
            city_code=city,
            recovery_email=clean_email(email) if email else None,
        )

    async def legal_name(self, user_id: uuid.UUID) -> str | None:
        """ПІБ для договору (ADR 0037) і звірки з довідкою (ADR 0055): назовні йде лише збіг."""
        async with self._tx.begin() as tx:
            return _full_name(await self._repo(tx).get_personal(user_id))

    async def city_of(self, user_id: uuid.UUID) -> str | None:
        """Місто людини: з нього починається пошук."""
        async with self._tx.begin() as tx:
            return (await self._repo(tx).get_personal(user_id)).city_code

    async def set_avatar(self, telegram_uid: int, data: bytes) -> UserOut:
        """Фото профілю: зменшене, без EXIF. Бачать усі зареєстровані користувачі."""
        user = await self.require_active(telegram_uid)
        storage, images = self._files()
        if len(data) > self._config.avatar_max_bytes:
            raise InvalidInput("Фото завелике", field="file", reason="too_big")
        try:
            image = await images.prepare(data)
        except ImageRejected as e:
            raise InvalidInput(
                "Це не фото або воно не підходить", field="file", reason=e.reason
            ) from None
        key = f"avatars/{user.id}/{uuid.uuid4().hex}.jpg"
        await storage.put(key, image.data)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            old = await repo.avatar_key(user.id)
            await repo.set_avatar(user.id, key, self._clock.now())
            result = await self._must_get(repo, user.id)
        if old:
            await storage.delete(old)
        return result

    async def remove_avatar(self, telegram_uid: int) -> UserOut:
        user = await self.require_active(telegram_uid)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            old = await repo.avatar_key(user.id)
            await repo.set_avatar(user.id, None, None)
            result = await self._must_get(repo, user.id)
        if old and self._storage is not None:
            await self._storage.delete(old)
        return result

    async def avatar(self, viewer_telegram_uid: int, user_id: uuid.UUID) -> bytes:
        """Аватар будь-якого користувача — для будь-кого зареєстрованого."""
        await self.require_active(viewer_telegram_uid)
        async with self._tx.begin() as tx:
            key = await self._repo(tx).avatar_key(user_id)
        if key is None or self._storage is None:
            raise NotFound("Аватара немає")
        return await self._storage.get(key)

    def _files(self) -> tuple[FileStorage, ImageProcessor]:
        if self._storage is None or self._images is None:
            raise RuntimeError("UsersService без сховища файлів")
        return self._storage, self._images

    async def delete_account(self, telegram_uid: int) -> None:
        """FR-USR-5: м'яке видалення й анонімізація. Бани лишаються — вони на хешах.

        Поки є жива оренда (до її завершення чи скасування) — видалити не можна.
        """
        user = await self.require_active(telegram_uid)
        if self._delete_guard is not None and await self._delete_guard(user.id):
            raise HasOpenLease("Спершу заверши оренду")
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            await repo.set_display_name(user.id, DELETED_NAME)
            await repo.set_personal(user.id, PersonalIn())
            avatar = await repo.avatar_key(user.id)
            await repo.set_avatar(user.id, None, None)
            await repo.delete_tenant_profile(user.id)
            await repo.remove_identities(user.id)
            if self._deleted_hook is not None:
                await self._deleted_hook(tx, user.id)
            await repo.set_status(user.id, UserStatus.DELETED, deleted_at=self._clock.now())
            await self._moderation.audit(
                tx, user.id, AuditAction.ACCOUNT_DELETE, "user", str(user.id)
            )
        if avatar and self._storage is not None:
            await self._storage.delete(avatar)

    # -------------------------------------------------------------------- адмін

    async def set_moderator(
        self, actor_telegram_uid: int, target_telegram_uid: int, *, grant: bool
    ) -> UserOut:
        """FR-USR-4: адмін видає або забирає роль модератора. Пишеться в audit_log."""
        actor = await self.require_active(actor_telegram_uid)
        require_admin(actor.role)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            target = await repo.get_by_identity(IdentityProvider.TELEGRAM, str(target_telegram_uid))
            if target is None:
                raise NotFound("Користувача не знайдено")
            new_role = new_role_for_moderator_change(target.role, grant=grant)
            if new_role is not target.role:
                await repo.set_role(target.id, new_role)
                await self._moderation.audit(
                    tx,
                    actor.id,
                    AuditAction.ROLE_GRANT if grant else AuditAction.ROLE_REVOKE,
                    "user",
                    str(target.id),
                    {"from": target.role.value, "to": new_role.value},
                )
            return await self._must_get(repo, target.id)

    async def ban(self, actor_telegram_uid: int, target_telegram_uid: int, reason: str) -> None:
        """Бан за всіма відомими ідентифікаторами (FR-CMP-4). Працює й до реєстрації людини."""
        actor = await self.require_active(actor_telegram_uid)
        require_admin(actor.role)
        if target_telegram_uid == actor_telegram_uid:
            raise InvalidInput("Не можна забанити себе")
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            target = await repo.get_by_identity(IdentityProvider.TELEGRAM, str(target_telegram_uid))
            ids = BanIdentifiers(telegram_uid=str(target_telegram_uid))
            if target is not None:
                if target.role is UserRole.ADMIN:
                    raise ProtectedRole("Адміністратора не можна забанити")
                phone = await repo.identity_uid(target.id, IdentityProvider.PHONE)
                if phone:
                    ids.phone_hash = phone_hash(phone, self._config.hmac_secret)
                await repo.set_status(target.id, UserStatus.BANNED)
            await self._moderation.ban(
                tx,
                ids,
                reason=reason,
                user_id=target.id if target else None,
                actor_id=actor.id,
            )
        if target is not None and self._banned_hook is not None:
            await self._banned_hook(target.id)

    async def unban(self, actor_telegram_uid: int, target_telegram_uid: int) -> int:
        actor = await self.require_active(actor_telegram_uid)
        require_admin(actor.role)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            target = await repo.get_by_identity(IdentityProvider.TELEGRAM, str(target_telegram_uid))
            ids = BanIdentifiers(telegram_uid=str(target_telegram_uid))
            if target is not None:
                phone = await repo.identity_uid(target.id, IdentityProvider.PHONE)
                if phone:
                    ids.phone_hash = phone_hash(phone, self._config.hmac_secret)
            lifted = await self._moderation.lift(
                tx, ids, actor_id=actor.id, user_id=target.id if target else None
            )
            freed = target is not None and target.status is UserStatus.BANNED
            if target is not None and freed:
                await repo.set_status(target.id, UserStatus.ACTIVE)
        if target is not None and freed and self._unbanned_hook is not None:
            await self._unbanned_hook(target.id)
        return lifted

    # ---------------------------------------------------------------- службове

    async def _sync_bootstrap_admin(self, tx: Tx, user: UserOut) -> UserOut:
        if (
            user.telegram_uid in self._config.admin_telegram_ids
            and user.role is not UserRole.ADMIN
            and can_use_app(user.status)
        ):
            repo = self._repo(tx)
            await repo.set_role(user.id, UserRole.ADMIN)
            await self._moderation.audit(
                tx,
                None,
                AuditAction.ROLE_BOOTSTRAP,
                "user",
                str(user.id),
                {"from": user.role.value, "to": "admin"},
            )
            return await self._must_get(repo, user.id)
        return user

    @staticmethod
    async def _must_get(repo: UsersRepository, user_id: uuid.UUID) -> UserOut:
        user = await repo.get(user_id)
        if user is None:
            raise NotFound()
        return user


def _clean(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    return value or None


def _full_name(data: PersonalIn) -> str | None:
    return full_name(data.last_name, data.first_name, data.middle_name)


def _check_active(status: UserStatus) -> None:
    if status is UserStatus.BANNED:
        raise Banned()
    if not can_use_app(status):
        raise AccountInactive()
