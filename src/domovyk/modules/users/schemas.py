"""DTO модуля users — те, що повертає й приймає service.py."""

from __future__ import annotations

import uuid
from datetime import date, datetime

from pydantic import BaseModel, Field

from domovyk.domain.users import AppMode, UserRole, UserStatus


class UserOut(BaseModel):
    id: uuid.UUID
    display_name: str
    role: UserRole
    status: UserStatus
    telegram_uid: int | None
    has_phone: bool
    has_name: bool = False  # прізвище й ім'я для договору вказано
    created_at: datetime
    mode: AppMode | None = None  # None — ще не обрав (ONB-4)
    # Мітка версії аватара (для кешу картинки); None — аватара немає.
    avatar_version: str | None = None


class PartyProfile(BaseModel):
    """Що бачить інша сторона заявки до схвалення (FR-APP-1): без контактів і ПІБ."""

    user_id: uuid.UUID
    display_name: str
    member_since: datetime
    avatar_version: str | None
    age: int | None  # повних років; None — дату народження не вказано


class PersonalIn(BaseModel):
    """Персональні дані, які людина вносить сама (ADR 0016). Бачить лише вона."""

    last_name: str | None = Field(default=None, max_length=60)
    first_name: str | None = Field(default=None, max_length=60)
    middle_name: str | None = Field(default=None, max_length=60)  # необов'язкове
    birth_date: date | None = None
    city_code: str | None = Field(default=None, max_length=32)
    recovery_email: str | None = Field(default=None, max_length=254)


class PersonalOut(PersonalIn):
    phone: str | None = None  # підтверджений номер, E.164 — лише власнику


class TenantProfile(BaseModel):
    """Профіль орендаря (FR-USR-3). Усе необов'язкове; його бачить власник у заявці."""

    about: str | None = Field(default=None, max_length=1000)
    occupation: str | None = Field(default=None, max_length=100)
    household_size: int | None = Field(default=None, ge=1, le=20)
    has_children: bool | None = None
    has_pets: bool | None = None
    pets_details: str | None = Field(default=None, max_length=300)
    smoker: bool | None = None


class ConsentInfo(BaseModel):
    terms_version: str
    privacy_version: str
    terms_url: str
    privacy_url: str
