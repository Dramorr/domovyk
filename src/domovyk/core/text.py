"""Спільне очищення вільного тексту від людини."""

from __future__ import annotations

from domovyk.core.errors import InvalidInput


def clean_text(value: str | None, field: str, limit: int) -> str | None:
    """Без пробілів по краях; порожнє — None. Самого тексту в помилках немає.

    Половинку емодзі (самотній сурогат) і нульовий байт JSON пропускає, а UTF-8 чи Postgres —
    ні: відмовляємо тут, інакше було б 500.
    """
    value = (value or "").strip()
    if "\x00" in value or any("\ud800" <= ch <= "\udfff" for ch in value[: limit + 1]):
        raise InvalidInput("Недопустимі символи", field=field, reason="bad_characters")
    if len(value) > limit:
        raise InvalidInput("Задовгий текст", field=field, reason="too_long")
    return value or None
