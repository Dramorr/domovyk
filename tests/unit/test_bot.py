from __future__ import annotations

import uuid
from unittest.mock import AsyncMock

import pytest
from aiogram.exceptions import TelegramBadRequest

from domovyk.core.errors import DomainError
from domovyk.interfaces.telegram.keyboards import mini_app_url, open_app_keyboard
from domovyk.interfaces.telegram.ownership import make_ownership_router
from domovyk.interfaces.telegram.texts import uk

BASE = "https://dramorr.github.io/domovyk/app/"


def test_mini_app_url_passes_valid_payload() -> None:
    assert mini_app_url(BASE, "inv_abc-123") == BASE + "?start=inv_abc-123"


def test_mini_app_url_drops_invalid_payload() -> None:
    assert mini_app_url(BASE, "<script>") == BASE
    assert mini_app_url(BASE, "x" * 65) == BASE
    assert mini_app_url(BASE, None) == BASE


def test_admin_command_args() -> None:
    from aiogram.filters import CommandObject

    from domovyk.interfaces.telegram.handlers import _target_id

    assert _target_id(CommandObject(command="ban", args="42 посередник з OLX")) == (
        42,
        "посередник з OLX",
    )
    assert _target_id(CommandObject(command="grant_mod", args="42")) == (42, "")
    assert _target_id(CommandObject(command="ban", args="@user x")) == (None, "")
    assert _target_id(CommandObject(command="ban", args=None)) == (None, "")


def test_open_app_keyboard_uses_web_app() -> None:
    kb = open_app_keyboard(BASE, "src")
    button = kb.inline_keyboard[0][0]
    assert button.web_app is not None
    assert button.web_app.url.endswith("?start=src")


@pytest.mark.parametrize("can_delete", [True, False])
async def test_uploaded_ownership_file_removed_from_chat(can_delete: bool) -> None:
    """ADR 0029: довідку, надіслану боту, бот прибирає з чату, щойно зберіг."""
    router = make_ownership_router(BASE, max_mb=10)
    receive = next(
        h.callback for h in router.message.handlers if h.callback.__name__ == "receive_document"
    )
    message = AsyncMock()
    message.from_user.id = 42
    message.document.mime_type = "application/pdf"
    message.document.file_name = "довідка.pdf"
    message.document.file_size = 100
    if not can_delete:
        message.delete.side_effect = TelegramBadRequest(AsyncMock(), "can't be deleted")
    state = AsyncMock()
    state.get_data.return_value = {"property_id": str(uuid.uuid4())}
    properties = AsyncMock()
    properties.upload_document.return_value.verification.documents = [object()]

    await receive(message, state, AsyncMock(), properties)

    message.delete.assert_awaited_once()
    text = message.answer.await_args.args[0]
    assert "довідка.pdf" in text
    assert (uk.OWN_BOT_CHAT_CLEANED in text) is can_delete


async def test_failed_upload_keeps_file_in_chat() -> None:
    router = make_ownership_router(BASE, max_mb=10)
    receive = next(
        h.callback for h in router.message.handlers if h.callback.__name__ == "receive_document"
    )
    message = AsyncMock()
    message.document.mime_type = "application/pdf"
    message.document.file_size = 100
    state = AsyncMock()
    state.get_data.return_value = {"property_id": str(uuid.uuid4())}
    properties = AsyncMock()
    properties.upload_document.side_effect = DomainError("збій")
    await receive(message, state, AsyncMock(), properties)
    message.delete.assert_not_awaited()
