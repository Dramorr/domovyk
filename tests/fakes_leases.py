"""Фейки модулів leases і chat для юніт-тестів. Лише вигадані дані."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime
from typing import Any

from domovyk.domain.leases import (
    OPEN_STATUSES,
    RENTED_STATUSES,
    LeaseOrigin,
    LeaseStatus,
    MemberRole,
)
from domovyk.modules.chat.repository import encode_system_params
from domovyk.modules.chat.schemas import MessageOut, SystemCode
from domovyk.modules.leases.repository import (
    InviteRecord,
    LeaseRecord,
    MemberRecord,
    NewLease,
    RentOfferRecord,
)

_T0 = datetime(2026, 11, 6, 12, 0, tzinfo=UTC)


@dataclass
class _Invite:
    rec: InviteRecord
    token_hash: str
    created_by: uuid.UUID
    used_by: uuid.UUID | None = None


@dataclass
class LeaseDb:
    leases: dict[uuid.UUID, LeaseRecord] = field(default_factory=dict)
    members: dict[uuid.UUID, list[MemberRecord]] = field(default_factory=dict)
    invites: list[_Invite] = field(default_factory=list)
    conversations: dict[uuid.UUID, uuid.UUID] = field(default_factory=dict)  # lease → conv
    messages: dict[uuid.UUID, list[tuple[MessageOut, uuid.UUID | None]]] = field(
        default_factory=dict
    )
    reads: dict[tuple[uuid.UUID, uuid.UUID], int] = field(default_factory=dict)
    hidden: set[tuple[uuid.UUID, uuid.UUID]] = field(default_factory=set)
    cancelled_at: dict[uuid.UUID, datetime] = field(default_factory=dict)
    offers: dict[uuid.UUID, RentOfferRecord] = field(default_factory=dict)
    seq: int = 0


class FakeLeasesRepository:
    def __init__(self, db: LeaseDb) -> None:
        self.db = db

    async def create(self, data: NewLease) -> uuid.UUID:
        rec = LeaseRecord(
            id=uuid.uuid4(),
            unit_id=data.unit_id,
            landlord_user_id=data.landlord_user_id,
            origin=data.origin or LeaseOrigin.INVITE,
            status=data.status,
            start_date=data.start_date,
            end_date=data.end_date,
            rent_amount=data.rent_amount,
            currency="UAH",
            rent_due_day=data.rent_due_day,
            deposit_amount=data.deposit_amount,
            pay_method=data.pay_method,
            pay_details=dict(data.pay_details),
            pay_details_enc=data.pay_details_enc,
            terms=dict(data.terms),
            terms_accepted_at=None,
            created_at=_T0,
            application_id=data.application_id,
        )
        self.db.leases[rec.id] = rec
        self.db.members[rec.id] = []
        return rec.id

    async def get(self, lease_id: uuid.UUID) -> LeaseRecord | None:
        return self.db.leases.get(lease_id)

    async def update(self, lease_id: uuid.UUID, **values: Any) -> None:
        if values.get("cancelled_at") is not None:
            self.db.cancelled_at[lease_id] = values["cancelled_at"]
        known = {k: v for k, v in values.items() if k in LeaseRecord.__dataclass_fields__}
        self.db.leases[lease_id] = replace(self.db.leases[lease_id], **known)

    async def for_user(self, user_id: uuid.UUID) -> list[LeaseRecord]:
        return [
            lease
            for lease in self.db.leases.values()
            if (lease.id, user_id) not in self.db.hidden
            and (
                lease.landlord_user_id == user_id
                or any(
                    m.user_id == user_id and m.left_at is None for m in self.db.members[lease.id]
                )
            )
        ]

    async def hide(self, lease_id: uuid.UUID, user_id: uuid.UUID, at: datetime) -> None:
        self.db.hidden.add((lease_id, user_id))

    async def purgeable(self, cancelled_before: datetime) -> list[uuid.UUID]:
        out = []
        for lease in self.db.leases.values():
            if lease.status is not LeaseStatus.CANCELLED:
                continue
            people = {lease.landlord_user_id} | {m.user_id for m in self.db.members[lease.id]}
            hidden = {u for lid, u in self.db.hidden if lid == lease.id}
            cancelled_at = self.db.cancelled_at.get(lease.id)
            if people <= hidden or (cancelled_at is not None and cancelled_at < cancelled_before):
                out.append(lease.id)
        return out

    async def ids_with_status(self, statuses: list[LeaseStatus]) -> list[uuid.UUID]:
        return [lease.id for lease in self.db.leases.values() if lease.status in statuses]

    async def ended_before(self, before: datetime) -> list[uuid.UUID]:
        return [
            lease.id
            for lease in self.db.leases.values()
            if lease.status is LeaseStatus.ENDED and lease.ended_at and lease.ended_at < before
        ]

    async def due_to_finish(self, today: date) -> list[uuid.UUID]:
        return [
            lease.id
            for lease in self.db.leases.values()
            if (
                lease.status is LeaseStatus.ENDING
                and lease.termination_date is not None
                and lease.termination_date <= today
            )
            or (lease.status in (LeaseStatus.ACTIVE, LeaseStatus.ENDING) and lease.end_date < today)
        ]

    async def delete(self, lease_id: uuid.UUID) -> None:
        del self.db.leases[lease_id]
        self.db.members.pop(lease_id, None)

    async def open_unit_ids(self, unit_ids: list[uuid.UUID]) -> set[uuid.UUID]:
        return {
            lease.unit_id
            for lease in self.db.leases.values()
            if lease.unit_id in unit_ids and lease.status in OPEN_STATUSES
        }

    async def open_until(self, unit_ids: list[uuid.UUID]) -> date | None:
        days = [
            lease.termination_date or lease.end_date
            for lease in self.db.leases.values()
            if lease.unit_id in unit_ids and lease.status in OPEN_STATUSES
        ]
        return max(days, default=None)

    async def statuses_on_units(
        self, unit_ids: list[uuid.UUID]
    ) -> list[tuple[uuid.UUID, LeaseStatus]]:
        return [(x.id, x.status) for x in self.db.leases.values() if x.unit_id in unit_ids]

    async def rented_on_units(
        self, unit_ids: list[uuid.UUID], landlord_id: uuid.UUID
    ) -> list[LeaseRecord]:
        found = [
            x
            for x in self.db.leases.values()
            if x.unit_id in unit_ids
            and x.landlord_user_id == landlord_id
            and x.status in RENTED_STATUSES
        ]
        return sorted(found, key=lambda x: x.start_date)

    async def count_open_for_user(self, user_id: uuid.UUID) -> int:
        return sum(1 for lease in await self.for_user(user_id) if lease.status in OPEN_STATUSES)

    async def count_open_as_responsible(self, user_id: uuid.UUID) -> int:
        return sum(
            1
            for lease in self.db.leases.values()
            if lease.status in OPEN_STATUSES
            and any(
                m.user_id == user_id and m.role is MemberRole.RESPONSIBLE and m.left_at is None
                for m in self.db.members[lease.id]
            )
        )

    async def members(self, lease_id: uuid.UUID) -> list[MemberRecord]:
        return list(self.db.members[lease_id])

    async def add_member(
        self, lease_id: uuid.UUID, user_id: uuid.UUID, role: MemberRole, at: datetime
    ) -> None:
        rows = [m for m in self.db.members[lease_id] if m.user_id != user_id]
        if role is MemberRole.RESPONSIBLE and any(
            m.role is MemberRole.RESPONSIBLE and m.left_at is None for m in rows
        ):
            raise AssertionError("uq_one_responsible порушено")
        rows.append(MemberRecord(user_id, role, at, None))
        self.db.members[lease_id] = rows

    async def mark_left(self, lease_id: uuid.UUID, user_id: uuid.UUID, at: datetime) -> None:
        self.db.members[lease_id] = [
            replace(m, left_at=at) if m.user_id == user_id else m for m in self.db.members[lease_id]
        ]

    async def add_invite(
        self,
        lease_id: uuid.UUID,
        token_hash: str,
        role: MemberRole,
        created_by: uuid.UUID,
        expires_at: datetime,
    ) -> None:
        rec = InviteRecord(uuid.uuid4(), lease_id, role, expires_at, None, None)
        self.db.invites.append(_Invite(rec, token_hash, created_by))

    async def invite_by_hash(self, token_hash: str) -> InviteRecord | None:
        return next((i.rec for i in self.db.invites if i.token_hash == token_hash), None)

    async def use_invite(self, invite_id: uuid.UUID, user_id: uuid.UUID, at: datetime) -> None:
        for i in self.db.invites:
            if i.rec.id == invite_id:
                i.rec = replace(i.rec, used_at=at)
                i.used_by = user_id

    async def revoke_invites(
        self, lease_id: uuid.UUID, role: MemberRole | None, at: datetime
    ) -> None:
        for i in self.db.invites:
            r = i.rec
            if (
                r.lease_id == lease_id
                and r.used_at is None
                and r.revoked_at is None
                and (role is None or r.role is role)
            ):
                i.rec = replace(r, revoked_at=at)

    async def pending_invites(self, lease_id: uuid.UUID, now: datetime) -> list[InviteRecord]:
        return [
            i.rec
            for i in self.db.invites
            if i.rec.lease_id == lease_id
            and i.rec.used_at is None
            and i.rec.revoked_at is None
            and i.rec.expires_at > now
        ]

    async def rent_offer(self, property_id: uuid.UUID) -> RentOfferRecord | None:
        return self.db.offers.get(property_id)

    async def save_rent_offer(self, offer: RentOfferRecord) -> None:
        self.db.offers[offer.property_id] = offer

    async def add_property_invite(
        self,
        property_id: uuid.UUID,
        token_hash: str,
        created_by: uuid.UUID,
        expires_at: datetime,
    ) -> None:
        rec = InviteRecord(
            uuid.uuid4(), None, MemberRole.RESPONSIBLE, expires_at, None, None, property_id
        )
        self.db.invites.append(_Invite(rec, token_hash, created_by))

    async def revoke_property_invites(self, property_id: uuid.UUID, at: datetime) -> None:
        for i in self.db.invites:
            r = i.rec
            if r.property_id == property_id and r.used_at is None and r.revoked_at is None:
                i.rec = replace(r, revoked_at=at)

    async def pending_property_invite(
        self, property_id: uuid.UUID, now: datetime
    ) -> InviteRecord | None:
        live = [
            i.rec
            for i in self.db.invites
            if i.rec.property_id == property_id
            and i.rec.used_at is None
            and i.rec.revoked_at is None
            and i.rec.expires_at > now
        ]
        return live[-1] if live else None

    async def attach_invite(self, invite_id: uuid.UUID, lease_id: uuid.UUID) -> None:
        for i in self.db.invites:
            if i.rec.id == invite_id:
                i.rec = replace(i.rec, lease_id=lease_id)


class FakeChatRepository:
    def __init__(self, db: LeaseDb) -> None:
        self.db = db

    async def conversation_for_lease(self, lease_id: uuid.UUID) -> uuid.UUID | None:
        return self.db.conversations.get(lease_id)

    async def create_for_lease(self, lease_id: uuid.UUID) -> uuid.UUID:
        cid = uuid.uuid4()
        self.db.conversations[lease_id] = cid
        self.db.messages[cid] = []
        return cid

    # Заявки й оренди мають різні uuid — тримаємо в тому самому словнику.
    async def conversation_for_application(self, application_id: uuid.UUID) -> uuid.UUID | None:
        return self.db.conversations.get(application_id)

    async def create_for_application(self, application_id: uuid.UUID) -> uuid.UUID:
        return await self.create_for_lease(application_id)

    async def add(
        self,
        conversation_id: uuid.UUID,
        sender_id: uuid.UUID | None,
        body: str | None,
        system_code: str | None,
    ) -> MessageOut:
        self.db.seq += 1
        params: dict[str, object] = {}
        text = body
        if system_code and body:
            import json

            params = json.loads(body.removeprefix("sys:"))
            text = None
        msg = MessageOut(
            id=self.db.seq,
            sender_id=sender_id,
            body=text,
            system_code=SystemCode(system_code) if system_code else None,
            system_params=params,
            created_at=_T0,
        )
        self.db.messages[conversation_id].append((msg, sender_id))
        return msg

    async def list(
        self, conversation_id: uuid.UUID, *, after_id: int, before_id: int | None, limit: int
    ) -> list[MessageOut]:
        msgs = [m for m, _ in self.db.messages[conversation_id] if m.id > after_id]
        if before_id is not None:
            msgs = [m for m in msgs if m.id < before_id][-limit:]
        elif after_id == 0:
            msgs = msgs[-limit:]
        else:
            msgs = msgs[:limit]
        return msgs

    async def last_read(self, conversation_id: uuid.UUID, user_id: uuid.UUID) -> int:
        return self.db.reads.get((conversation_id, user_id), 0)

    async def set_read(
        self, conversation_id: uuid.UUID, user_id: uuid.UUID, message_id: int
    ) -> None:
        key = (conversation_id, user_id)
        self.db.reads[key] = max(self.db.reads.get(key, 0), message_id)

    async def unread_count(self, conversation_id: uuid.UUID, user_id: uuid.UUID) -> int:
        last = await self.last_read(conversation_id, user_id)
        return sum(
            1
            for m, sender in self.db.messages[conversation_id]
            if m.id > last and sender != user_id
        )


__all__ = ["FakeChatRepository", "FakeLeasesRepository", "LeaseDb", "encode_system_params"]
