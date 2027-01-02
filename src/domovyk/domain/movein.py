"""«Стан при заселенні»: власник описує, орендар підтверджує (ADR 0062)."""

from __future__ import annotations

from enum import StrEnum

from domovyk.domain.state_machine import TransitionTable


class MoveInStatus(StrEnum):
    DRAFT = "draft"  # власник ще пише, орендар нічого не бачить
    SENT = "sent"  # чекає підтвердження орендаря
    CONFIRMED = "confirmed"  # зафіксовано, змінити вже ніхто не може


MOVE_IN = TransitionTable[MoveInStatus](
    "move_in",
    {
        MoveInStatus.DRAFT: frozenset({MoveInStatus.SENT}),
        MoveInStatus.SENT: frozenset({MoveInStatus.DRAFT, MoveInStatus.CONFIRMED}),
        MoveInStatus.CONFIRMED: frozenset(),  # це доказ щодо депозиту
    },
)

NOTE_MAX = 1000
CAPTION_MAX = 40
