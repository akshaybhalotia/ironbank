"""Appending to a workspace's log: check each entry against the log so far,
then give it the next seq."""

import uuid
from dataclasses import dataclass

from django.conf import settings
from django.db import transaction
from django.db.models import Min
from django.utils import timezone

from accounts.models import Device, User
from ironbank import live, wire
from ironbank.http import ApiError, field
from push import alerts
from push.models import drop_alerts

from . import projection
from .models import (
    JoinRequest,
    LogEntry,
    Membership,
    QueuedChange,
    Workspace,
    WrappedKey,
)


@dataclass
class Incoming:
    kind: str  # "control" | "change"
    body: bytes  # control body or change envelope
    signature: bytes
    nonce: bytes | None = None
    ciphertext: bytes | None = None
    queued: bool = False  # a recurring occurrence released by the server: no device_seq


ACTION_ALERTS = {
    "update": "entry-changed",
    "delete": "entry-deleted",
    "restore": "entry-restored",
}


def _entry_owner_alert(firsts, state, row, env):
    """Someone changed, deleted or restored another member's entry: whoever
    added it is told, without saying which. Returns (kind, owner) or None;
    append sends each once a batch, so undoing an import is one alert, not one
    per entry. `firsts`: each entity's first stored (author, body), read once
    for the batch."""
    if (
        env.get("entity_type") not in projection.ALERTED_ENTRY_TYPES
        or env.get("action") not in ACTION_ALERTS
    ):
        return None
    first = firsts.get(row.entity_id)
    if not first:
        return None
    owner, body = first
    made = wire.decode(bytes(body))
    if (made.get("entity_type"), made.get("action")) != (env["entity_type"], "create"):
        return None  # another entity's id, such as a member's profile: nobody's entry
    member = state.members.get(owner.bytes)
    if owner != row.author and member and member.active:
        return (ACTION_ALERTS[env["action"]], owner)
    return None


def incoming(data) -> Incoming:
    """An entry as a device sends it (JSON, bytes in base64url)."""
    kind = field(data, "kind")
    if kind == "control":
        return Incoming(
            kind, field(data, "body", bytes), field(data, "signature", bytes)
        )
    if kind == "change":
        return Incoming(
            kind,
            field(data, "envelope", bytes),
            field(data, "signature", bytes),
            field(data, "nonce", bytes),
            field(data, "ciphertext", bytes),
        )
    raise ApiError(400, "bad_field", "kind must be control or change", field="kind")


# protocol.md, D6: inviting, removing a member, leaving, changing a role,
# rotating keys and revoking a device need a recent password or passkey check.
SENSITIVE_CONTROL = {
    "invite",
    "remove",
    "leave",
    "role",
    "define-role",
    "rotate",
    "revoke-device",
    "replace-keys",
}


class ReauthRequired(Exception):
    """A D6 entry from someone without a recent password or passkey check."""


class Rejected(Exception):
    def __init__(self, index: int, reason: str, code: str):
        super().__init__(reason)
        self.index, self.reason, self.code = index, reason, code

    def api_error(self) -> ApiError:
        """Every endpoint answers a refused entry the same way, so devices can
        tell refusals apart by `reason`."""
        return ApiError(
            409, "entry_rejected", self.reason, index=self.index, reason=self.code
        )


def current_state(workspace: Workspace) -> projection.State:
    # ponytail: replays every control entry on each append; control entries are
    # few. Cache per workspace if they grow.
    rows = (
        LogEntry.objects.filter(workspace=workspace, kind=LogEntry.CONTROL)
        .order_by("seq")
        .values_list("seq", "body", "signature")
    )
    return projection.replay((seq, bytes(body), bytes(sig)) for seq, body, sig in rows)


def _last_device_seq(workspace: Workspace, device_id: bytes) -> int:
    row = (
        LogEntry.objects.filter(
            workspace=workspace,
            device_id=uuid.UUID(bytes=device_id),
            device_seq__isnull=False,
        )
        .order_by("-device_seq")
        .values_list("device_seq", flat=True)
        .first()
    )
    return row or 0


def _sync_memberships(
    workspace: Workspace, state: projection.State, bodies: list[dict]
):
    gone = {
        b["member"] if b["type"] == "remove" else b["signer"]: b["type"]
        for b in bodies
        if b["type"] in ("remove", "leave")
    }
    for user_bytes, member in state.members.items():
        defaults = {"role": member.role, "active": member.active}
        if user_bytes in gone and not member.active:
            defaults |= {
                "left_at": timezone.now(),
                "removed": gone[user_bytes] == "remove",
            }
        elif member.active:
            defaults |= {"left_at": None, "removed": False}
        Membership.objects.update_or_create(
            workspace=workspace, user_id=uuid.UUID(bytes=user_bytes), defaults=defaults
        )


def _side_effects(
    workspace: Workspace,
    before: projection.State,
    state: projection.State,
    bodies: list[dict],
    device: str | None,
):
    """Server bookkeeping that follows from control entries (their decoded
    bodies), and the alerts the server can send about them. `before` and
    `state` are before and after the entries; `device` sent them."""
    # Invites the entries cancelled (projection.py decides which), so nobody
    # waiting on them can be let in any more.
    joined = {b["invite_id"] for b in bodies if b["type"] == "join"}
    cancelled = [
        i
        for i, v in state.invites.items()
        if v.used and i not in joined and not before.invites.get(i, v).used
    ]
    if cancelled:
        _void(
            JoinRequest.objects.filter(
                workspace=workspace,
                invite_id__in=[uuid.UUID(bytes=i) for i in cancelled],
                status=JoinRequest.WAITING,
            )
        )
    for body in bodies:
        if body["type"] == "join":
            JoinRequest.objects.filter(
                workspace=workspace, invite_id=uuid.UUID(bytes=body["invite_id"])
            ).update(status=JoinRequest.ADMITTED)
            alerts.after_commit("let-in", [uuid.UUID(bytes=body["member"])])
            others = [
                uuid.UUID(bytes=u)
                for u, m in state.members.items()
                if m.active and u != body["member"]
            ]
            alerts.after_commit("member-joined", others)
        elif body["type"] == "revoke-device":
            device_id, signer = (
                uuid.UUID(bytes=body["device_id"]),
                uuid.UUID(bytes=body["signer"]),
            )
            # protocol.md: a revoked device's queued recurring entries are
            # dropped; another earner's device re-queues them.
            gone = QueuedChange.objects.filter(
                workspace=workspace, device_id=device_id, author=signer
            )
            drop_alerts(gone.values_list("change_id", flat=True))
            gone.delete()
            # Signed out, as if by POST devices/<id>/revoke, which may not have
            # got through. One alert, whichever is first.
            if Device.objects.filter(
                id=device_id, user_id=signer, revoked_at__isnull=True
            ).update(revoked_at=timezone.now()):
                alerts.after_commit("device-signed-out", [signer], except_device=device)
        elif body["type"] == "role" and body["member"] != body["signer"]:
            alerts.after_commit("role-changed", [uuid.UUID(bytes=body["member"])])
        elif body["type"] == "remove":
            alerts.after_commit("removed", [uuid.UUID(bytes=body["member"])])


def _void(requests):
    """Void waiting join requests, telling whoever asked."""
    alerts.after_commit("invite-cancelled", requests.values_list("user_id", flat=True))
    requests.update(status=JoinRequest.VOID)


def _store_wrapped_keys(
    workspace: Workspace,
    state: projection.State,
    wrapped_keys,
    requester,
    index: int,
    joined: set,
):
    """Who may store a sealed workspace key for whom. Devices also check every
    key against the signed commitment in create/rotate (protocol.md), so a
    planted key is caught; these rules stop members planting or clobbering
    them. `joined`: members (user id bytes) let in by a `join` in this batch.
    """
    if wrapped_keys and requester is None:
        raise Rejected(index, "keys need a signed-in sender", "not_allowed")
    ids = {user_id for _, user_id, _ in wrapped_keys}
    known = set(User.objects.filter(id__in=ids).values_list("id", flat=True))
    have = set(
        WrappedKey.objects.filter(workspace=workspace, user_id__in=ids).values_list(
            "epoch", "user_id"
        )
    )
    new = {}
    for epoch, user_id, sealed in wrapped_keys:
        if not state.is_member(user_id.bytes) or epoch > state.epoch:
            raise Rejected(
                index,
                "keys can only be wrapped for current members and existing epochs",
                "not_a_member",
            )
        if user_id not in known:
            raise Rejected(index, "unknown user", "not_a_member")
        held = (epoch, user_id) in have or (epoch, user_id) in new
        if user_id != requester:
            # An earner hands keys to others (create, admit, rotate), but never
            # replaces someone's existing copy...
            if not state.is_earner(requester.bytes):
                raise Rejected(
                    index, "only earners can hand out workspace keys", "earners_only"
                )
            if held and user_id.bytes not in joined:
                raise Rejected(
                    index, "that member already has this key", "duplicate_id"
                )
        if (epoch, user_id) in have:
            # ...except a former member's, let in again; and your own you may
            # replace, e.g. after replacing your keys (D7).
            WrappedKey.objects.filter(
                workspace=workspace, epoch=epoch, user_id=user_id
            ).update(sealed=sealed)
        else:
            new[epoch, user_id] = WrappedKey(
                workspace=workspace, epoch=epoch, user_id=user_id, sealed=sealed
            )
    WrappedKey.objects.bulk_create(new.values())


def _check_rules_version(env):
    """protocol.md, Rules versions: too old to write, or newer than any app
    this server serves (which would stop every device for good). Takes the
    decoded envelope: a change is decoded once here (review C.1.24)."""
    rules = env.get("rules") if isinstance(env, dict) else None
    if isinstance(rules, int) and rules < settings.MIN_RULES_VERSION:
        raise projection.Invalid(
            "rules_too_old", "this app is too old to write here; update it"
        )
    if isinstance(rules, int) and rules > settings.MAX_RULES_VERSION:
        raise projection.Invalid(
            "rules_too_new", "this server doesn't know that rules version"
        )


def _check_keys_complete(
    state: projection.State, wrapped_keys, joined: set, rotated: bool, index: int
):
    """A new member gets every epoch's key (D8), and a rotation gives every
    member the new one: else they can't read."""
    given = {(user_id.bytes, epoch) for epoch, user_id, _ in wrapped_keys}
    for member in joined:
        if any((member, epoch) not in given for epoch in range(state.epoch + 1)):
            raise Rejected(
                index, "a new member needs every epoch's key", "keys_incomplete"
            )
    if rotated and any(
        (m, state.epoch) not in given
        for m, info in state.members.items()
        if info.active
    ):
        raise Rejected(
            index, "a rotation must give every member the new key", "keys_incomplete"
        )


def check_queued(
    workspace: Workspace, state: projection.State, e: Incoming
) -> projection.Change:
    """Check a change to be released later as if it were appended now. It's
    checked again at release. `state` is current_state(workspace), worked out
    once for the whole batch."""
    _check_rules_version(wire.decode(e.body))
    return projection.check_change(
        state,
        e.body,
        e.nonce or b"",
        e.ciphertext or b"",
        e.signature,
        workspace.last_seq + 1,
        lambda _: 0,
        queued=True,
    )


def append(
    workspace_id: uuid.UUID,
    entries: list[Incoming],
    wrapped_keys=(),
    *,
    create: str | None = None,
    requester: uuid.UUID | None = None,
    device: str | None = None,
    reauthed: bool,
) -> list[int]:
    """Check and append entries in order, all or nothing. Returns their seqs.

    `create` is the workspace kind when these entries create the workspace.
    `wrapped_keys` are (epoch, user_id, sealed) tuples stored alongside, e.g.
    the keys sealed to a member being admitted. `requester` is the signed-in
    user sending them (None for the worker's releases, which carry no keys),
    and `device` their device, which alerts skip. Without a recent check
    (`reauthed` False), a D6 entry raises ReauthRequired, except a rotation
    that's due on the state just before it.
    """
    # IMMEDIATE transactions (settings) take SQLite's write lock up front, so
    # seq stays gap-free across processes.
    with transaction.atomic():
        if create:
            if Workspace.objects.filter(id=workspace_id).exists():
                raise Rejected(0, "workspace already exists", "duplicate_id")
            workspace = Workspace.objects.create(id=workspace_id, kind=create)
            state = projection.State()
        else:
            workspace = Workspace.objects.get(id=workspace_id)
            state = current_state(workspace)
        before = state
        seq, seqs, device_seqs, bodies, owners = workspace.last_seq, [], {}, [], set()
        # One query each for the batch, not per entry (review C.4.11): changes
        # already stored, and the first stored entry of each entity it changes.
        # Malformed envelopes are left to the checks below.
        change_ids, entity_ids = set(), set()
        for e in entries:
            if e.kind == LogEntry.CHANGE:
                try:
                    env = wire.decode(e.body)
                    change_ids.add(uuid.UUID(bytes=env["change_id"]))
                    entity_ids.add(uuid.UUID(bytes=env["entity_id"]))
                except wire.WireError, KeyError, TypeError, ValueError:
                    pass
        stored = set(
            LogEntry.objects.filter(change_id__in=change_ids).values_list(
                "change_id", flat=True
            )
        )
        # Each entity's first entry only: its seq found first, then just those
        # rows read (review C.4.14).
        first_seqs = (
            LogEntry.objects.filter(workspace=workspace, entity_id__in=entity_ids)
            .order_by()
            .values("entity_id")
            .annotate(first=Min("seq"))
            .values_list("first", flat=True)
        )
        firsts = {
            entity_id: (author, body)
            for entity_id, author, body in LogEntry.objects.filter(
                workspace=workspace, seq__in=list(first_seqs)
            ).values_list("entity_id", "author", "body")
        }
        rows = []
        for i, e in enumerate(entries):
            seq += 1
            row = LogEntry(
                workspace=workspace,
                seq=seq,
                kind=e.kind,
                body=e.body,
                signature=e.signature,
            )
            try:
                if e.kind == LogEntry.CONTROL:
                    body = wire.decode(e.body)
                    kind = body.get("type")
                    # A due rotation only protects, and earners' devices make
                    # it unasked. Judged here, under the lock.
                    # any other type is refused below
                    sensitive = isinstance(kind, str) and kind in SENSITIVE_CONTROL
                    if (
                        not reauthed
                        and sensitive
                        and not (kind == "rotate" and state.rotation_due)
                    ):
                        raise ReauthRequired()
                    state = projection.apply_control(state, e.body, e.signature, seq)
                    bodies.append(body)
                    row.author = uuid.UUID(bytes=bodies[-1]["signer"])
                elif e.kind == LogEntry.CHANGE:
                    env = wire.decode(e.body)
                    _check_rules_version(env)
                    snippet = (
                        isinstance(env, dict) and env.get("entity_type") == "snippet"
                    )
                    # off: no snippets either (review C.3.6)
                    if not settings.SQL_CONSOLE and snippet:
                        raise Rejected(
                            i, "the SQL console is off on this server", "not_allowed"
                        )
                    change = projection.check_change(
                        state,
                        e.body,
                        e.nonce or b"",
                        e.ciphertext or b"",
                        e.signature,
                        seq,
                        lambda d: (
                            device_seqs[d]
                            if d in device_seqs
                            else _last_device_seq(workspace, d)
                        ),
                        queued=e.queued,
                    )
                    if not e.queued:
                        device_seqs[change.device_id] = change.device_seq
                    row.nonce, row.ciphertext = e.nonce, e.ciphertext
                    row.change_id = uuid.UUID(bytes=change.change_id)
                    row.author, row.device_id = (
                        uuid.UUID(bytes=change.author),
                        uuid.UUID(bytes=change.device_id),
                    )
                    row.device_seq = change.device_seq
                    row.entity_id = uuid.UUID(bytes=change.envelope["entity_id"])
                else:
                    raise projection.Invalid("malformed", "unknown entry kind")
            except projection.Invalid as err:
                raise Rejected(i, str(err), err.code) from err
            except wire.WireError as err:
                raise Rejected(i, str(err), "malformed") from err
            if (
                create
                and i == 0
                and (state.workspace_id != workspace_id.bytes or state.kind != create)
            ):
                raise Rejected(
                    0, "the create entry doesn't match the workspace", "wrong_workspace"
                )
            if row.change_id and row.change_id in stored:
                raise Rejected(i, "change already received", "replayed")
            if row.change_id:
                stored.add(row.change_id)  # twice in one batch is a replay too
            if row.entity_id:
                # created earlier in this batch
                firsts.setdefault(row.entity_id, (row.author, row.body))
            rows.append(row)
            seqs.append(seq)
            if e.kind == LogEntry.CHANGE and (
                told_owner := _entry_owner_alert(firsts, state, row, change.envelope)
            ):
                owners.add(told_owner)
        LogEntry.objects.bulk_create(rows)
        for kind in sorted({k for k, _ in owners}):
            alerts.after_commit(kind, [o for k, o in owners if k == kind])
        workspace.last_seq = seq
        workspace.save(update_fields=["last_seq"])
        if bodies:  # only control entries change membership
            _sync_memberships(workspace, state, bodies)
        _side_effects(workspace, before, state, bodies, device)
        # Members before and after: someone removed hears of it, someone
        # admitted hears of it.
        told = {u for s in (before, state) for u, m in s.members.items() if m.active}
        live.publish_after_commit(workspace.id, seq, [uuid.UUID(bytes=u) for u in told])
        joined = {b["member"] for b in bodies if b["type"] == "join"}
        _store_wrapped_keys(
            workspace, state, wrapped_keys, requester, len(entries), joined
        )
        if requester is not None:
            _check_keys_complete(
                state,
                wrapped_keys,
                joined,
                any(b["type"] == "rotate" for b in bodies),
                len(entries),
            )
    return seqs
