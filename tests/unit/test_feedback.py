"""«Написати нам» (FR-BETA-3). Лише вигадані дані."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from domovyk.container import Services
from domovyk.core.clock import FixedClock
from domovyk.core.errors import Conflict, InvalidInput, NotRegistered, ServiceUnavailable
from domovyk.interfaces.telegram.notifications import make_renderer
from domovyk.modules.notifications.service import PendingNotification
from tests.fakes import ADMIN_TG, PRIVACY_V, TERMS_V, FakeDb, make_fake_services

USER, MODERATOR = 42, 43


async def _env(*people: int) -> tuple[Services, FakeDb, FixedClock]:
    clock = FixedClock(datetime(2026, 12, 30, 10, tzinfo=UTC))
    s, db = make_fake_services(clock=clock)
    for tg in people:
        await s.users.register(tg, "Андрій", terms_version=TERMS_V, privacy_version=PRIVACY_V)
        await s.users.find_by_telegram(tg)
    return s, db, clock


async def test_feedback_reaches_admins_only() -> None:
    s, db, _ = await _env(ADMIN_TG, USER, MODERATOR)
    await s.users.set_moderator(ADMIN_TG, MODERATOR, grant=True)
    await s.feedback.send(USER, "  Не видно <кнопки>  ")
    admin = await s.users.require_active(ADMIN_TG)
    (sent,) = db.prop.notifications
    assert sent.user_id == admin.id and sent.type == "feedback"
    message = make_renderer("https://example.test/app/")(
        PendingNotification(sent.id, sent.user_id, sent.type, sent.payload)
    )
    assert message is not None and message.buttons == []
    assert "Андрій" in message.text and "\nНе видно &lt;кнопки&gt;" in message.text


async def test_feedback_limits() -> None:
    s, _, clock = await _env(ADMIN_TG, USER)
    for bad in ("   ", "а" * 2001):
        with pytest.raises(InvalidInput):
            await s.feedback.send(USER, bad)
    with pytest.raises(NotRegistered):
        await s.feedback.send(999, "Привіт")
    for i in range(20):
        await s.feedback.send(USER, f"Думка {i}")
    with pytest.raises(Conflict):
        await s.feedback.send(USER, "Ще одна")
    await s.feedback.send(ADMIN_TG, "Межа в кожного своя")
    clock.advance(timedelta(hours=1, minutes=1))
    await s.feedback.send(USER, "Через годину знову можна")


async def test_feedback_without_admin_is_not_silent() -> None:
    s, db, _ = await _env(USER)
    with pytest.raises(ServiceUnavailable):
        await s.feedback.send(USER, "Є хто?")
    assert db.prop.notifications == []
