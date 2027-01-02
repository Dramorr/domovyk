"""Публічний інтерфейс модуля movein: «Стан при заселенні» (ADR 0062).

Власник описує ключі, техніку й пошкодження, орендар підтверджує — і далі це незмінний
доказ щодо депозиту. Належить оренді, не квартирі: переживає навіть архівування квартири.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, time

from domovyk.adapters.images.base import ImageProcessor, ImageRejected
from domovyk.adapters.storage.base import FileNotFoundInStorage, FileStorage
from domovyk.core.clock import KYIV, Clock, to_kyiv
from domovyk.core.errors import (
    Conflict,
    InvalidInput,
    InvalidTransition,
    NotFound,
    PermissionDenied,
    ServiceUnavailable,
)
from domovyk.core.text import clean_text
from domovyk.core.tx import Tx, TxManager
from domovyk.domain.leases import LeaseStatus, add_months
from domovyk.domain.movein import CAPTION_MAX, MOVE_IN, NOTE_MAX, MoveInStatus
from domovyk.modules.leases.service import LeaseOut, LeasesService
from domovyk.modules.movein.repository import MoveInRecord, MoveInRepository, StoredMoveInPhoto
from domovyk.modules.movein.schemas import (
    CaptionIn,
    ConfirmIn,
    MoveInBrief,
    MoveInIn,
    MoveInOut,
    MoveInPhoto,
)
from domovyk.modules.notifications.service import NotificationsService, NotificationType

__all__ = [
    "CaptionIn",
    "ConfirmIn",
    "MoveInBrief",
    "MoveInConfig",
    "MoveInIn",
    "MoveInOut",
    "MoveInPhoto",
    "MoveInService",
]

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class MoveInConfig:
    retention_months: int = 6  # як у договорів: CONTRACT_RETENTION_MONTHS
    max_photos: int = 40
    max_photo_bytes: int = 15 * 1024 * 1024


class MoveInService:
    def __init__(
        self,
        tx: TxManager,
        repo: Callable[[Tx], MoveInRepository],
        leases: LeasesService,
        notifications: NotificationsService,
        storage: FileStorage,
        images: ImageProcessor,
        clock: Clock,
        config: MoveInConfig,
    ) -> None:
        self._tx = tx
        self._repo = repo
        self._leases = leases
        self._notifications = notifications
        self._storage = storage
        self._images = images
        self._clock = clock
        self._config = config

    # ------------------------------------------------------------------ читання

    async def get(self, telegram_uid: int, lease_id: uuid.UUID) -> MoveInOut:
        lease = await self._leases.get(telegram_uid, lease_id)
        async with self._tx.begin() as tx:
            return await self._out(self._repo(tx), lease)

    async def brief(self, telegram_uid: int, lease_id: uuid.UUID) -> MoveInBrief | None:
        """None — ще нічого немає (для орендаря — ще не надіслано)."""
        lease = await self._leases.get(telegram_uid, lease_id)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            record = _visible(lease, await repo.get(lease_id))
            photos = await repo.photos(lease_id) if record else []
        if record is None or not _filled(record, photos):
            return None
        at = record.confirmed_at or record.sent_at or record.updated_at
        return MoveInBrief(status=record.status, at=at, photos=len(photos))

    async def photo_file(
        self, telegram_uid: int, lease_id: uuid.UUID, photo_id: uuid.UUID
    ) -> bytes:
        lease = await self._leases.get(telegram_uid, lease_id)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            if _visible(lease, await repo.get(lease_id)) is None:
                raise NotFound("Фото не знайдено")
            photo = _photo(await repo.photos(lease_id), photo_id)
        try:
            return await self._storage.get(photo.storage_key)
        except FileNotFoundInStorage:
            raise NotFound("Фото не знайдено") from None

    # ------------------------------------------------------- власник: чернетка

    async def save(self, telegram_uid: int, lease_id: uuid.UUID, data: MoveInIn) -> MoveInOut:
        lease = await self._landlord(telegram_uid, lease_id)
        notes = {
            "keys_note": clean_text(data.keys, "keys", NOTE_MAX),
            "appliances_note": clean_text(data.appliances, "appliances", NOTE_MAX),
            "damages_note": clean_text(data.damages, "damages", NOTE_MAX),
        }
        now = self._clock.now()
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            _require_draft(await repo.lock_or_create(lease_id, now))
            await repo.update(lease_id, now, **notes)
            return await self._out(repo, lease)

    async def add_photo(self, telegram_uid: int, lease_id: uuid.UUID, data: bytes) -> MoveInOut:
        """JPEG/PNG/WebP; зберігаємо зменшений JPEG без EXIF. Нове фото — в кінець."""
        lease = await self._landlord(telegram_uid, lease_id)
        if len(data) > self._config.max_photo_bytes:
            raise InvalidInput("Фото завелике", field="file", reason="too_big")
        async with self._tx.begin() as tx:  # не обробляти фото, яке однаково не візьмемо
            repo = self._repo(tx)
            _require_draft(await repo.get(lease_id))
            self._check_room(await repo.photos(lease_id))
        try:
            image = await self._images.prepare(data)
        except ImageRejected as e:
            raise InvalidInput(
                "Це не фото або воно не підходить", field="file", reason=e.reason
            ) from None

        photo_id = uuid.uuid4()
        key = f"movein/{lease_id}/{photo_id}.jpg"
        now = self._clock.now()
        try:
            async with self._tx.begin() as tx:
                repo = self._repo(tx)
                _require_draft(await repo.lock_or_create(lease_id, now))
                photos = await repo.photos(lease_id)
                self._check_room(photos)
                await self._storage.put(key, image.data)
                await repo.add_photo(
                    StoredMoveInPhoto(
                        photo_id, lease_id, key, len(photos), image.width, image.height
                    ),
                    now,
                )
                await repo.update(lease_id, now)
                out = await self._out(repo, lease)
        except Exception:  # зокрема збій самого COMMIT: рядка немає — файла теж не має бути
            await self._delete_file(key)
            raise
        return out

    async def set_caption(
        self, telegram_uid: int, lease_id: uuid.UUID, photo_id: uuid.UUID, caption: str | None
    ) -> MoveInOut:
        lease = await self._landlord(telegram_uid, lease_id)
        text = clean_text(caption, "caption", CAPTION_MAX)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            _require_draft(await repo.lock(lease_id))
            _photo(await repo.photos(lease_id), photo_id)
            await repo.set_caption(photo_id, text)
            await repo.update(lease_id, self._clock.now())
            return await self._out(repo, lease)

    async def delete_photo(
        self, telegram_uid: int, lease_id: uuid.UUID, photo_id: uuid.UUID
    ) -> MoveInOut:
        lease = await self._landlord(telegram_uid, lease_id)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            _require_draft(await repo.lock(lease_id))
            photos = await repo.photos(lease_id)
            photo = _photo(photos, photo_id)
            # Спершу файл: не стерся — рядок лишається, і видалення можна повторити.
            if not await self._delete_file(photo.storage_key):
                raise ServiceUnavailable("Не вдалося видалити фото")
            await repo.delete_photo(photo_id)
            await repo.set_positions([p.id for p in photos if p.id != photo_id])
            await repo.update(lease_id, self._clock.now())
            return await self._out(repo, lease)

    # ------------------------------------------------------------------ перебіг

    async def send(self, telegram_uid: int, lease_id: uuid.UUID) -> MoveInOut:
        lease = await self._landlord(telegram_uid, lease_id)
        now = self._clock.now()
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            record = await repo.lock(lease_id)
            if record is None or not _filled(record, await repo.photos(lease_id)):
                raise InvalidInput("Ще нічого надсилати", field="move_in", reason="empty")
            revision = record.revision + 1
            await repo.update(
                lease_id,
                now,
                status=_move(record, MoveInStatus.SENT),
                revision=revision,
                sent_at=now,
            )
            await self._notify(tx, lease, "responsible", "move_in_sent", revision)
            return await self._out(repo, lease)

    async def reopen(self, telegram_uid: int, lease_id: uuid.UUID) -> MoveInOut:
        """Власник помітив помилку до підтвердження: знову чернетка, орендар її не бачить."""
        lease = await self._landlord(telegram_uid, lease_id)
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            record = await repo.lock(lease_id)
            status = _move(record, MoveInStatus.DRAFT)
            await repo.update(lease_id, self._clock.now(), status=status, sent_at=None)
            return await self._out(repo, lease)

    async def confirm(self, telegram_uid: int, lease_id: uuid.UUID, revision: int) -> MoveInOut:
        lease = await self._leases.get(telegram_uid, lease_id)
        if lease.my_role != "responsible":
            raise PermissionDenied("Підтверджує відповідальний орендар")
        _require_live(lease)
        now = self._clock.now()
        async with self._tx.begin() as tx:
            repo = self._repo(tx)
            record = await repo.lock(lease_id)
            status = _move(record, MoveInStatus.CONFIRMED)
            if record is None or record.revision != revision:
                raise Conflict("Власник уже надіслав інше", field="revision")
            await repo.update(
                lease_id,
                now,
                status=status,
                confirmed_at=now,
                confirmed_by=_member(lease, "responsible"),
            )
            await self._notify(tx, lease, "landlord", "move_in_confirmed", revision)
            return await self._out(repo, lease)

    # ------------------------------------------------------------ строк зберігання

    async def delete_files_for_lease(self, lease_id: uuid.UUID) -> None:
        """FR-LSE-9: перед повним видаленням скасованої оренди; рядки зітре каскад."""
        async with self._tx.begin() as tx:
            photos = await self._repo(tx).photos(lease_id)
        for photo in photos:
            await self._delete_file(photo.storage_key)

    async def purge_ended(self) -> int:
        """Через N місяців після завершення оренди стерти опис і фото — разом з договором."""
        first_kept = add_months(to_kyiv(self._clock.now()).date(), -self._config.retention_months)
        ended = await self._leases.ended_before(datetime.combine(first_kept, time.min, KYIV))
        async with self._tx.begin() as tx:
            lease_ids = await self._repo(tx).existing(ended)
        purged = 0
        for lease_id in lease_ids:
            async with self._tx.begin() as tx:
                photos = await self._repo(tx).photos(lease_id)
            if not all([await self._delete_file(p.storage_key) for p in photos]):
                continue  # щось не стерлося — повторить наступний запуск
            async with self._tx.begin() as tx:
                await self._repo(tx).delete(lease_id)
            purged += 1
        return purged

    # ---------------------------------------------------------------- службове

    async def _landlord(self, telegram_uid: int, lease_id: uuid.UUID) -> LeaseOut:
        lease = await self._leases.get(telegram_uid, lease_id)
        if lease.my_role != "landlord":
            raise PermissionDenied("Стан описує власник")
        _require_live(lease)
        return lease

    def _check_room(self, photos: list[StoredMoveInPhoto]) -> None:
        if len(photos) >= self._config.max_photos:
            raise InvalidInput("Забагато фото", field="file", reason="too_many")

    async def _out(self, repo: MoveInRepository, lease: LeaseOut) -> MoveInOut:
        record = _visible(lease, await repo.get(lease.id))
        photos = await repo.photos(lease.id) if record else []
        status = record.status if record else MoveInStatus.DRAFT
        landlord = lease.my_role == "landlord" and _live(lease)
        can_edit = landlord and status is MoveInStatus.DRAFT
        return MoveInOut(
            lease_id=lease.id,
            my_role=lease.my_role,
            status=status,
            revision=record.revision if record else 0,
            keys=record.keys_note if record else None,
            appliances=record.appliances_note if record else None,
            damages=record.damages_note if record else None,
            photos=[
                MoveInPhoto(id=p.id, width=p.width, height=p.height, caption=p.caption)
                for p in photos
            ],
            sent_at=record.sent_at if record else None,
            confirmed_at=record.confirmed_at if record else None,
            can_edit=can_edit,
            can_send=can_edit and record is not None and _filled(record, photos),
            can_reopen=landlord and status is MoveInStatus.SENT,
            can_confirm=lease.my_role == "responsible"
            and _live(lease)
            and status is MoveInStatus.SENT,
        )

    async def _notify(self, tx: Tx, lease: LeaseOut, role: str, event: str, revision: int) -> None:
        user_id = _member(lease, role)
        if user_id is None:
            return
        await self._notifications.enqueue_for_lease(
            tx,
            user_id,
            lease.id,
            NotificationType.LEASE_UPDATE,
            {
                "lease_id": str(lease.id),
                "event": event,
                "street": lease.street,
                "house_number": lease.house_number,
            },
            dedupe_key=f"movein:{lease.id}:{event}:{user_id}:{revision}",
        )

    async def _delete_file(self, key: str) -> bool:
        try:
            await self._storage.delete(key)
        except Exception:  # що робити далі, вирішує той, хто кличе; у ключі лише id
            log.exception("Не вдалося видалити фото стану при заселенні: %s", key)
            return False
        return True


def _live(lease: LeaseOut) -> bool:
    return lease.status in (LeaseStatus.ACTIVE, LeaseStatus.ENDING)


def _require_live(lease: LeaseOut) -> None:
    if not _live(lease):
        raise Conflict("Оренда не чинна", field="lease")


def _require_draft(record: MoveInRecord | None) -> None:
    if record is not None and record.status is not MoveInStatus.DRAFT:
        raise Conflict("Стан уже надіслано", field="status")


def _move(record: MoveInRecord | None, target: MoveInStatus) -> MoveInStatus:
    """Хтось устиг раніше (інша вкладка, друга сторона) — екранові треба перечитати стан."""
    try:
        return MOVE_IN.transition(record.status if record else MoveInStatus.DRAFT, target)
    except InvalidTransition:
        raise Conflict("Стан уже інший", field="status") from None


def _visible(lease: LeaseOut, record: MoveInRecord | None) -> MoveInRecord | None:
    """Чернетка — лише для власника: для решти її ніби немає."""
    if record is None or lease.my_role == "landlord":
        return record
    return None if record.status is MoveInStatus.DRAFT else record


def _filled(record: MoveInRecord, photos: list[StoredMoveInPhoto]) -> bool:
    return bool(photos or record.keys_note or record.appliances_note or record.damages_note)


def _member(lease: LeaseOut, role: str) -> uuid.UUID | None:
    return next((m.user_id for m in lease.members if m.role == role), None)


def _photo(photos: list[StoredMoveInPhoto], photo_id: uuid.UUID) -> StoredMoveInPhoto:
    photo = next((p for p in photos if p.id == photo_id), None)
    if photo is None:
        raise NotFound("Фото не знайдено")
    return photo
