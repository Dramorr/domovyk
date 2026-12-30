"""«Написати нам» на справжньому Postgres: кому йде й межа за годину (FR-BETA-3)."""

from __future__ import annotations

from datetime import timedelta

import pytest

from domovyk.container import Services
from domovyk.core.clock import FixedClock
from domovyk.core.errors import Conflict
from tests.fakes import ADMIN_TG, PRIVACY_V, TERMS_V

pytestmark = pytest.mark.integration

USER, MODERATOR = 42, 43


async def test_feedback_db(services: Services, it_clock: FixedClock) -> None:
    s = services
    for tg in (ADMIN_TG, USER, MODERATOR):
        await s.users.register(tg, "Тарас", terms_version=TERMS_V, privacy_version=PRIVACY_V)
    admin = await s.users.require_active(ADMIN_TG)
    await s.users.set_moderator(ADMIN_TG, MODERATOR, grant=True)
    assert await s.users.admin_ids() == [admin.id]

    for i in range(20):
        await s.feedback.send(USER, f"Думка {i}")
    with pytest.raises(Conflict):
        await s.feedback.send(USER, "Ще одна")
    assert await s.notifications.pulse(ADMIN_TG) > 0
    assert await s.notifications.pulse(MODERATOR) == 0
    it_clock.advance(timedelta(hours=1, minutes=1))
    await s.feedback.send(USER, "Через годину знову можна")
