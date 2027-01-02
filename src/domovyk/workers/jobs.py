"""Тіла фонових задач. Їх викликає воркер arq (prod) і dev-запуск (`domovyk.dev`)."""

from __future__ import annotations

import asyncio
import logging

from domovyk.adapters.notifier.base import Notifier
from domovyk.container import Services
from domovyk.interfaces.telegram.notifications import make_renderer

log = logging.getLogger(__name__)

OUTBOX_INTERVAL_SECONDS = 15
PURGE_INTERVAL_SECONDS = 6 * 60 * 60
REMIND_INTERVAL_SECONDS = 30 * 60
SHOWINGS_INTERVAL_SECONDS = 60  # нагадування про огляд мають приходити вчасно


async def send_notifications(services: Services, notifier: Notifier, mini_app_url: str) -> int:
    """Outbox → Telegram (BOT_FLOWS §18)."""
    sent = await services.notifications.send_pending(make_renderer(mini_app_url), notifier)
    if sent:
        log.info("Надіслано сповіщень: %s", sent)
    return sent


async def purge_ownership_documents(services: Services) -> int:
    """Нічне прибирання: скасовані оренди, неперевірені об'єкти, довідки, старі договори й стани."""
    leases = await services.leases.purge_cancelled()  # FR-LSE-9
    if leases:
        log.info("Видалено скасованих оренд: %s", leases)
    closed = await services.properties.expire_unverified()  # ADR 0024
    if closed:
        log.info("Прибрано неперевірених об'єктів: %s", closed)
    purged = await services.properties.purge_documents()
    if purged:
        log.info("Видалено документів власності: %s", purged)
    contracts = await services.contracts.purge_ended()  # FR-CTR-9
    if contracts:
        log.info("Стерто договорів за строком зберігання (оренд): %s", contracts)
    move_ins = await services.movein.purge_ended()  # ADR 0062: строк — як у договорів
    if move_ins:
        log.info("Стерто станів при заселенні за строком зберігання (оренд): %s", move_ins)
    return purged


async def remove_chat_copies(services: Services) -> int:
    """ADR 0029: довідки, договори й підписи з чатів модераторів."""
    removed = await services.properties.remove_chat_copies()
    removed += await services.contracts.remove_chat_copies()
    if removed:
        log.info("Прибрано копій документів із чатів: %s", removed)
    return removed


async def finish_leases(services: Services) -> int:
    """FR-LSE-7: оренди з датою розірвання, що настала, або з минулим строком → ended."""
    done = await services.leases.finish_due()
    if done:
        log.info("Завершено оренд: %s", done)
    return done


async def payments_daily(services: Services) -> int:
    """FR-PAY-1/2/4: нарахування наперед, статуси за датами, нагадування."""
    stats = await services.payments.run_daily()
    if any(stats.values()):
        log.info("Оплати: %s", stats)
    return sum(stats.values())


async def meter_reminders(services: Services) -> int:
    """FR-UTL-2: нагадування про показники у вікно постачальника."""
    queued = await services.utilities.run_reminders()
    if queued:
        log.info("Нагадувань про показники: %s", queued)
    return queued


async def locate_buildings(services: Services) -> int:
    """ADR 0038: дошукати точки на карті будинкам, яких геокодер ще не знайшов."""
    done = await services.properties.locate_buildings()
    if done:
        log.info("Знайдено точок на карті: %s", done)
    return done


async def expire_applications(services: Services) -> int:
    """FR-APP-3: власник мовчить 72 год — заявка закривається."""
    done = await services.applications.expire_due()
    if done:
        log.info("Заявок без відповіді закрито: %s", done)
    return done


async def confirm_auto_payments(services: Services) -> int:
    """FR-PAY-3: вікно оскарження минуло — автоматично зараховані оплати стають confirmed."""
    done = await services.payments.confirm_expired()
    if done:
        log.info("Підтверджено оплат після вікна оскарження: %s", done)
    return done


async def remind_unsigned_contracts(services: Services) -> int:
    """CTR-SIGN: нагадування тим, хто ще не підписав договір (24 і 72 год)."""
    queued = await services.contracts.remind_unsigned()
    if queued:
        log.info("Нагадувань про підпис договору: %s", queued)
    return queued


async def recheck_signatures(services: Services) -> int:
    """ADR 0057: підписи, які не вдалося перевірити одразу, — ще раз, без модератора."""
    accepted = await services.contracts.recheck_pending()
    if accepted:
        log.info("Підписів прийнято після повторної перевірки: %s", accepted)
    return accepted


async def showings_tick(services: Services) -> dict[str, int]:
    """FR-APP-4, 5: нагадування за 2 год, «як пройшов огляд», підсумок за 48 год."""
    stats = await services.applications.showings_tick()
    if any(stats.values()):
        log.info("Огляди: %s", stats)
    return stats


async def purge_auth(services: Services) -> int:
    """Прострочені сесії, старі спроби входу й номери, з якими реєстрацію не закінчили."""
    gone = await services.auth.purge()
    if gone:
        log.info("Вхід: прибрано застарілих записів — %d", gone)
    return gone


async def dev_background_loop(services: Services, notifier: Notifier, mini_app_url: str) -> None:
    """Для dev без окремого воркера: outbox кожні 15 с, прибирання кожні 6 год."""
    since_purge = PURGE_INTERVAL_SECONDS
    since_remind = REMIND_INTERVAL_SECONDS
    since_showings = SHOWINGS_INTERVAL_SECONDS
    while True:
        try:
            await send_notifications(services, notifier, mini_app_url)
            if since_purge >= PURGE_INTERVAL_SECONDS:
                await purge_ownership_documents(services)
                await purge_auth(services)
                await locate_buildings(services)
                since_purge = 0
            if since_remind >= REMIND_INTERVAL_SECONDS:
                await remove_chat_copies(services)
                await recheck_signatures(services)
                await remind_unsigned_contracts(services)
                await finish_leases(services)
                await payments_daily(services)
                await confirm_auto_payments(services)
                await meter_reminders(services)
                await expire_applications(services)
                since_remind = 0
            if since_showings >= SHOWINGS_INTERVAL_SECONDS:
                await showings_tick(services)
                since_showings = 0
        except Exception:  # фонова петля не має падати через один збій
            log.exception("Помилка фонової задачі")
        await asyncio.sleep(OUTBOX_INTERVAL_SECONDS)
        since_purge += OUTBOX_INTERVAL_SECONDS
        since_remind += OUTBOX_INTERVAL_SECONDS
        since_showings += OUTBOX_INTERVAL_SECONDS
