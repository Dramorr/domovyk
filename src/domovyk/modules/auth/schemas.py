"""DTO модуля auth — те, що повертає й приймає service.py."""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field, SecretStr

from domovyk.domain.users import AppMode
from domovyk.modules.users.schemas import ConsentInfo


class AuthState(BaseModel):
    """Що показати людині без сесії, яка відкрила застосунок із Telegram."""

    account: Literal["none", "no_password", "password"]
    banned: bool = False
    phone: str | None = None  # власний підтверджений номер, E.164
    phone_taken: bool = False  # цим номером уже зареєстровано інший акаунт — треба увійти
    consent: ConsentInfo


class RegistrationIn(BaseModel):
    last_name: str = Field(max_length=60)
    first_name: str = Field(max_length=60)
    middle_name: str | None = Field(default=None, max_length=60)
    birth_date: date
    password: SecretStr
    mode: AppMode
    city_code: str = Field(max_length=32)
    terms_version: str
    privacy_version: str


class LoginIn(BaseModel):
    phone: str = Field(max_length=32)
    password: SecretStr


class NewPasswordIn(BaseModel):
    password: SecretStr


class ChangePasswordIn(BaseModel):
    current: SecretStr
    password: SecretStr


class SessionOut(BaseModel):
    """Токен показуємо один раз: у БД лишається тільки його хеш."""

    token: str
    expires_at: datetime
