"""Налаштування застосунку з env / .env (pydantic-settings).

Усі секрети — лише тут, через змінні середовища. Шаблон — `.env.example`.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Annotated, Literal

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

AppEnv = Literal["dev", "test", "staging", "prod"]


class ConfigError(RuntimeError):
    """Небезпечна або неповна конфігурація: застосунок не має стартувати."""


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_env: AppEnv = "dev"

    telegram_bot_token: SecretStr = SecretStr("")
    # Публічна HTTPS-адреса Mini App (GitHub Pages або тунель у dev).
    mini_app_url: str = "https://dramorr.github.io/domovyk/app/"

    database_url: str = "postgresql+asyncpg://domovyk:domovyk@localhost:5432/domovyk"
    redis_url: str = "redis://localhost:6379/0"

    hmac_secret: SecretStr = SecretStr("")
    fernet_key: SecretStr = SecretStr("")

    # API
    api_host: str = "127.0.0.1"
    api_port: int = 8000
    # Origin-и, яким дозволено звертатись до API (FR-TMA-7). Через кому.
    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["https://dramorr.github.io"]
    )
    # Скільки секунд initData вважається свіжим (FR-TMA-2).
    init_data_max_age_seconds: int = 24 * 60 * 60
    # Скільки секунд живе посилання на завантаження файлу (Telegram.WebApp.downloadFile).
    download_link_ttl_seconds: int = Field(default=300, ge=30, le=3600)

    # Перші адміністратори (Telegram ID через кому) — отримують роль admin при реєстрації.
    admin_telegram_ids: Annotated[list[int], NoDecode] = Field(default_factory=list)

    # Версії й адреси документів, з якими погоджується користувач (FR-USR-1).
    terms_version: str = "2026-11-draft"
    privacy_version: str = "2026-12-30-draft"
    terms_url: str = "https://dramorr.github.io/domovyk/legal/terms.html"
    privacy_url: str = "https://dramorr.github.io/domovyk/legal/privacy.html"

    # Сховище станів FSM бота. memory — для dev без Docker/Redis.
    bot_fsm_storage: Literal["redis", "memory"] = "redis"

    # Тунель для dev (docs/TUNNEL.md): API на ноуті стає доступним Mini App на Pages.
    ngrok_domain: str = ""  # сталий безкоштовний домен, напр. xxx.ngrok-free.dev
    ngrok_authtoken: SecretStr = SecretStr("")
    ngrok_path: str = ""  # шлях до ngrok.exe, якщо його немає в PATH

    # Геокодер адрес (FR-PRP-2): nominatim — OpenStreetMap без ключа; manual — без мережі.
    geocoder: Literal["nominatim", "manual"] = "nominatim"
    nominatim_url: str = "https://nominatim.openstreetmap.org"

    # Сховище файлів (документи власності — зашифровані FERNET_KEY). Папка не в git.
    storage_dir: str = "storage"
    # Документи власності (FR-PRP-4, ADR 0029): файли стираються одразу після рішення.
    ownership_doc_max_mb: int = Field(default=10, ge=1, le=20)
    # Копії документів у чаті модератора (довідка, договір, підпис) прибираємо
    # щонайпізніше через N годин (межа Telegram — 48).
    moderator_chat_copy_hours: int = Field(default=24, ge=1, le=47)
    # Неперевірений об'єкт без документів стільки днів — прибираємо (ADR 0024).
    unverified_property_ttl_days: int = Field(default=7, ge=1)
    # Рівні заповненості анкети об'єкта (FR-PRP-8), відсотки.
    profile_medium_from: int = Field(default=40, ge=0, le=100)
    profile_high_from: int = Field(default=75, ge=0, le=100)
    # Договори (M4). true — кожен підпис дивиться модератор (ADR 0010); false — лише ті, які
    # не вдалося перевірити криптографічно або де не збіглося ПІБ (ADR 0057).
    contracts_require_moderator: bool = True
    # Тека бібліотеки UAPKI (scripts/get_uapki.py). Порожньо — без криптоперевірки, тоді
    # кожен підпис однаково йде модератору.
    uapki_dir: str = ""
    # Як часто оновлювати довірчі списки ЦЗО, годин.
    trust_list_refresh_hours: int = Field(default=24, ge=1, le=720)
    # Скільки місяців після завершення оренди зберігати договір і підписи (FR-CTR-9, ADR 0029).
    contract_retention_months: int = Field(default=6, ge=1, le=120)
    # Де сторона підписує PDF Дія.Підписом (FR-CTR-3).
    diia_sign_url: str = "https://id.gov.ua/sign"
    # WeasyPrint на Windows: тека з DLL Pango (MSYS2), напр. C:\msys64\mingw64\bin.
    weasyprint_dll_directories: str = ""
    # Типове місто (код із довідника cities), коли клієнт його не передав (ADR 0008).
    default_city: str = "lviv"
    # Скільки живих оренд одночасно може мати відповідальний орендар (FR-LSE-8).
    # Більше — поки заблоковано; пізніше — платна можливість.
    tenant_max_open_leases: int = Field(default=2, ge=1, le=20)
    # Мінімальний вік для оренди й здавання (ADR 0016): повна дієздатність — 18.
    user_min_age: int = Field(default=18, ge=14, le=21)
    # Вхід (ADR 0054). Пароль: найменша довжина; сесія: скільки днів живе без відкриття застосунку.
    password_min_length: int = Field(default=8, ge=8, le=64)
    session_ttl_days: int = Field(default=90, ge=1, le=365)
    # Невдалих спроб входу за вікно: на номер і на адресу мережі.
    login_max_attempts: int = Field(default=5, ge=1, le=50)
    login_ip_max_attempts: int = Field(default=50, ge=1, le=1000)
    login_window_minutes: int = Field(default=15, ge=1, le=1440)
    # Скільки годин підтверджений номер чекає, поки людина закінчить реєстрацію.
    phone_confirmation_hours: int = Field(default=24, ge=1, le=168)
    # «У мережі» (ADR 0048): застосунок на екрані озивався не давніше, ніж N секунд тому.
    user_online_seconds: int = Field(default=40, ge=20, le=600)
    # Скасовану оренду стираємо повністю (з чатом і файлами) через N днів (FR-LSE-9).
    lease_cancelled_retention_days: int = Field(default=30, ge=0, le=365)
    # Мінімальна заповненість анкети для публікації оголошення, %.
    listing_min_completeness: int = Field(default=40, ge=0, le=100)

    # Dev-прапорці — лише при APP_ENV=dev (FR-PRP-5).
    dev_skip_ownership_check: bool = False

    @model_validator(mode="before")
    @classmethod
    def _split_cors(cls, data: object) -> object:
        if isinstance(data, dict):
            for key in ("cors_origins", "CORS_ORIGINS", "admin_telegram_ids", "ADMIN_TELEGRAM_IDS"):
                raw = data.get(key)
                if isinstance(raw, str):
                    data[key] = [o.strip() for o in raw.split(",") if o.strip()]
                elif isinstance(raw, int):
                    data[key] = [raw]
        return data

    @model_validator(mode="after")
    def _guard_dev_flags(self) -> Settings:
        if self.dev_skip_ownership_check and self.app_env != "dev":
            raise ConfigError(
                f"DEV_SKIP_OWNERSHIP_CHECK=true дозволено лише при APP_ENV=dev, "
                f"а зараз APP_ENV={self.app_env}. Застосунок не стартує."
            )
        return self

    @property
    def is_dev(self) -> bool:
        return self.app_env == "dev"

    def require(self, *names: str) -> None:
        """Перевірити, що потрібні для процесу секрети задані (кличемо на старті)."""
        missing = []
        for name in names:
            value = getattr(self, name)
            raw = value.get_secret_value() if isinstance(value, SecretStr) else value
            if not raw:
                missing.append(name.upper())
        if missing:
            raise ConfigError("Не задано змінні середовища: " + ", ".join(missing))


@lru_cache
def get_settings() -> Settings:
    return Settings()
