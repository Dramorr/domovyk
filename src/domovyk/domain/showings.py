"""Доменні правила показів (FR-APP-4, FR-APP-5). Чиста логіка без I/O.

Власник відкриває проміжок годин на день. Схвалений орендар записується на вільну або пропонує
свою. Тривалості немає: важить лише початок. Після показу обидві сторони кажуть, чи він відбувся.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from enum import StrEnum

from domovyk.core.clock import KYIV
from domovyk.core.errors import InvalidInput
from domovyk.domain.applications import ApplicationStatus


class SlotStatus(StrEnum):
    OPEN = "open"
    CANCELLED = "cancelled"  # власник скасував — записані повертаються до вибору часу
    DONE = "done"  # зарезервовано на майбутнє: архів слотів


class ShowingAnswer(StrEnum):
    DONE = "done"  # показ відбувся
    NO_SHOW = "no_show"  # інша сторона не прийшла
    MOVED = "moved"  # домовились на інший час


@dataclass(frozen=True)
class SlotRules:
    min_lead_minutes: int = 60  # не раніше, ніж за годину від «зараз»
    horizon_days: int = 60  # не далі, ніж на два місяці вперед
    step_minutes: int = 30


def showing_hours(rules: SlotRules) -> list[time]:
    """Уся доба з кроком: власник сам обирає, з котрої й до котрої."""
    return [time(m // 60, m % 60) for m in range(0, 24 * 60, rules.step_minutes)]


def day_slots(
    day: date, first: time, last: time, now: datetime, rules: SlotRules
) -> list[datetime]:
    """Початки показів дня від першого до останнього включно; що вже минуло — пропускаємо."""
    if first > last:
        raise InvalidInput("Початок пізніше за кінець", field="first", reason="bad_hour")
    clean_slot(day, last, now, rules)  # жодної досяжної години — помилка з причиною
    if first not in showing_hours(rules):
        raise InvalidInput("Такої години в календарі немає", field="first", reason="bad_hour")
    out: dict[datetime, None] = {}  # перехід на літній час зводить дві години в одну
    for hour in showing_hours(rules):
        if first <= hour <= last:
            try:
                out[clean_slot(day, hour, now, rules)] = None
            except InvalidInput:
                continue
    return list(out)


def clean_slot(day: date, start: time, now: datetime, rules: SlotRules) -> datetime:
    """День і година за Києвом → початок показу в UTC. Помилка — з полем форми."""
    if start.replace(tzinfo=None) not in showing_hours(rules):
        raise InvalidInput("Такої години в календарі немає", field="start", reason="bad_hour")
    starts = datetime.combine(day, start.replace(second=0, microsecond=0), tzinfo=KYIV)
    starts = starts.astimezone(UTC)
    if starts < now + timedelta(minutes=rules.min_lead_minutes):
        raise InvalidInput("Показ має бути пізніше", field="start", reason="too_soon")
    if starts > now + timedelta(days=rules.horizon_days):
        raise InvalidInput("Показ надто далеко", field="day", reason="too_far")
    return starts


def resolve_showing(
    tenant: ShowingAnswer | None, landlord: ShowingAnswer | None, *, deadline_passed: bool
) -> ApplicationStatus | None:
    """FR-APP-5: результат показу з відповідей сторін; None — ще чекаємо.

    «Перенесли» від будь-кого — назад до вибору часу. Обидва відповіли (або вікно минуло):
    хтось каже «відбувся» — відбувся (обидві відповіді лишаються в історії для розгляду);
    лише «не прийшли» — no_show. Ніхто не відповів за вікно — заявка повертається до вибору
    часу: краще дати ще шанс, ніж вигадати результат.
    """
    answers = [a for a in (tenant, landlord) if a is not None]
    if ShowingAnswer.MOVED in answers:
        return ApplicationStatus.APPROVED
    if len(answers) < 2 and not deadline_passed:
        return None
    if not answers:
        return ApplicationStatus.APPROVED
    if ShowingAnswer.DONE in answers:
        return ApplicationStatus.SHOWING_DONE
    return ApplicationStatus.NO_SHOW
