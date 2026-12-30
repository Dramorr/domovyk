"""Доменні помилки. Не HTTP і не Telegram: інтерфейси перекладають їх для користувача."""


class DomainError(Exception):
    """Базова доменна помилка. `code` — стабільний ключ для перекладу в інтерфейсах."""

    code = "domain_error"

    def __init__(self, message: str = "", **details: object) -> None:
        super().__init__(message or self.code)
        self.details = details


class NotFound(DomainError):
    code = "not_found"


class PermissionDenied(DomainError):
    code = "permission_denied"


class InvalidInput(DomainError):
    code = "invalid_input"


class TooYoung(InvalidInput):
    """Молодше мінімального віку для оренди (ADR 0016)."""

    code = "too_young"


class WeakPassword(InvalidInput):
    """Пароль, який легко підібрати (details.reason: short, long, common, personal)."""

    code = "weak_password"


class InvalidTransition(DomainError):
    code = "invalid_transition"


class Conflict(DomainError):
    code = "conflict"


class NotRegistered(DomainError):
    code = "not_registered"


class AlreadyRegistered(Conflict):
    code = "already_registered"


class ConsentOutdated(Conflict):
    """Користувач погоджувався з іншою версією правил/політики."""

    code = "consent_outdated"


class NotAdmin(PermissionDenied):
    code = "not_admin"


class NotStaff(PermissionDenied):
    code = "not_staff"


class NotOwner(PermissionDenied):
    """Дія з чужим об'єктом. Для чужого ID відповідаємо як «не знайдено» в інтерфейсах."""

    code = "not_owner"


class InviteInvalid(Conflict):
    """Запрошення прострочене, використане, скасоване або не твоє (details.reason)."""

    code = "invite_invalid"


class LeaseLimitReached(Conflict):
    """Забагато одночасних оренд як відповідальний орендар (FR-LSE-8; details.limit)."""

    code = "lease_limit"


class HasOpenLease(Conflict):
    """Дія неможлива, поки є жива оренда (видалення акаунта чи об'єкта)."""

    code = "has_open_lease"


class ContactsInText(InvalidInput):
    """Телефон, посилання чи нік у тексті: контакти відкриваються лише після схвалення заявки."""

    code = "contacts_in_text"


class ProfileIncomplete(PermissionDenied):
    """Анкета об'єкта заповнена менше за мінімум для публікації (FR-PRP-8)."""

    code = "profile_incomplete"


class TooManyDocuments(InvalidInput):
    code = "too_many_documents"


class PhoneRequired(PermissionDenied):
    code = "phone_required"


class PropertyAlreadyYours(Conflict):
    code = "property_already_yours"


class DuplicateAddress(Conflict):
    """Об'єкт за цією адресою вже є в Домовику (FR-PRP-2)."""

    code = "duplicate_address"


class OwnershipNotVerified(PermissionDenied):
    """Дія потребує підтвердженої власності (FR-PRP-4, правило 5)."""

    code = "ownership_not_verified"


class HasLiveListing(Conflict):
    """Об'єкт з опублікованим оголошенням не видаляють — спершу зняти оголошення (FR-PRP-9)."""

    code = "has_live_listing"


class UnitBusy(Conflict):
    """На об'єкті вже є оренда — оголошення не опублікувати (FR-LST-3)."""

    code = "unit_busy"


class ServiceUnavailable(DomainError):
    """Зовнішній сервіс (геокодер, Telegram) тимчасово недоступний."""

    code = "service_unavailable"


class BadCredentials(PermissionDenied):
    """Номер або пароль не підходить: що саме — не кажемо."""

    code = "bad_credentials"


class TooManyAttempts(DomainError):
    """Забагато невдалих спроб входу: треба зачекати (ADR 0054)."""

    code = "too_many_attempts"


class ProtectedRole(PermissionDenied):
    """Дію не можна застосувати до адміністратора."""

    code = "protected_role"


class Banned(PermissionDenied):
    code = "banned"


class AccountInactive(PermissionDenied):
    code = "account_inactive"
