"""Add entries to the end of the log of a workspace.

The server checks each entry against the log before it. Then it gives the
entry the next ``seq``.
"""

import uuid
from dataclasses import dataclass

from django.conf import settings
from django.db import transaction
from django.db.models import Min
from django.utils import timezone

from accounts.models import Device, User
from push import alerts
from push.models import drop_alerts
from tallybound import live, wire
from tallybound.http import ApiError, field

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
    """Hold one entry as a device sends it, before the checks."""

    kind: str  # "control" | "change"
    body: bytes  # The body of a control entry, or the envelope of a change.
    signature: bytes
    nonce: bytes | None = None
    ciphertext: bytes | None = None
    # True for an occurrence of a recurring rule (an entry that the rule
    # makes) that the server releases. This change has no ``device_seq``.
    queued: bool = False


# The notification that the member who added an entry gets for each
# ``action``.
ACTION_ALERTS = {
    "update": "entry-changed",
    "delete": "entry-deleted",
    "restore": "entry-restored",
}


def _entry_owner_alert(firsts, state, row, env):
    """Find the notification for the member who added an entry.

    A member can do an ``update``, ``delete`` or ``restore`` on the entry of a
    different member. Then the member who added the entry gets a
    notification. The notification does not tell which entry. ``append``
    sends each notification one time for each batch. Thus, when a member
    removes the entries of an import, the owner gets one notification, not
    one for each entry.

    :param firsts: The first entry of each entity in the log, as (author,
        body). The server reads these entries one time for the batch.
    :param state: The state of the workspace at this entry.
    :param row: The new log entry.
    :param env: The parsed envelope of the change.
    :returns: (type, owner), with the type of notification and the user ID of
        the owner. None if no member gets a notification.
    """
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
        # The ID is of a different entity, for example the ``profile`` of
        # a member. This entity is not an entry of a member.
        return None
    member = state.members.get(owner.bytes)
    if owner != row.author and member and member.active:
        return (ACTION_ALERTS[env["action"]], owner)
    return None


def incoming(data) -> Incoming:
    """Read an entry as a device sends it (JSON, with the bytes in base64url).

    :param data: The JSON object of the entry.
    :returns: The entry.
    :raises ApiError: If ``kind`` is not ``control`` or ``change``, or if a
        field is missing or bad.
    """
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


# protocol.md, D6: these control entries must have a check of the password or
# the passkey a short time before. They include the entries that invite a
# person, remove a member, ``leave``, change a role, rotate the keys and revoke
# a device.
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
    """Show that a D6 entry came from a user with no check a short time before.

    The check is of the password or the passkey.
    """


class Rejected(Exception):
    """An entry that the server rejects, with its position and the cause."""

    def __init__(self, index: int, reason: str, code: str):
        """Make the exception for one rejected entry.

        :param index: The position of the entry in the batch, from 0.
        :param reason: The cause, as text for persons.
        :param code: The error code, which devices compare.
        """
        super().__init__(reason)
        self.index, self.reason, self.code = index, reason, code

    def api_error(self) -> ApiError:
        """Make the API error for the rejected entry.

        All endpoints give the same error for a rejected entry. Thus, devices
        can find the cause from the ``reason`` field.

        :returns: The error, with the HTTP status 409.
        """
        return ApiError(
            409, "entry_rejected", self.reason, index=self.index, reason=self.code
        )


def current_state(workspace: Workspace) -> projection.State:
    """Calculate the state of a workspace from its control entries.

    :param workspace: The workspace.
    :returns: The state after the last control entry.
    """
    # ponytail: each time that ``append`` runs, it applies all the control
    # entries again. This is satisfactory because there are not many control
    # entries. If their number increases, keep a cache for each workspace.
    rows = (
        LogEntry.objects.filter(workspace=workspace, kind=LogEntry.CONTROL)
        .order_by("seq")
        .values_list("seq", "body", "signature")
    )
    return projection.replay((seq, bytes(body), bytes(sig)) for seq, body, sig in rows)


def _last_device_seq(workspace: Workspace, device_id: bytes) -> int:
    """Find the last ``device_seq`` of a device in the log.

    :param workspace: The workspace.
    :param device_id: The ID of the device, as bytes.
    :returns: The last ``device_seq``, or 0 if the log has no change from the
        device.
    """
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
    """Make the ``Membership`` rows agree with the state.

    A ``leave`` or ``remove`` entry in ``bodies`` can make a member not
    active.
    For that member, keep the time and the type of the entry. For an active
    member, clear these two fields.

    :param workspace: The workspace.
    :param state: The state after the entries.
    :param bodies: The parsed bodies of the new control entries.
    """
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
    """Do the server tasks that come from new control entries.

    Also send the notifications that the server can send about these entries.

    :param workspace: The workspace.
    :param before: The state before the entries.
    :param state: The state after the entries.
    :param bodies: The parsed bodies of the control entries.
    :param device: The ID of the device that sent the entries. This device
        gets no notification.
    """
    # Find the invites that the entries canceled (projection.py selects
    # them). The server voids their join requests. Thus, an earner cannot let
    # in a person who waits on one of these invites.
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
            # protocol.md: the server removes the recurring entries in the
            # queue that a revoked device wrote. The device of a different
            # earner puts them in the queue again.
            gone = QueuedChange.objects.filter(
                workspace=workspace, device_id=device_id, author=signer
            )
            drop_alerts(gone.values_list("change_id", flat=True))
            gone.delete()
            # Sign out the device, as ``POST devices/<id>/revoke`` does. That
            # request possibly did not get to the server. The user gets one
            # notification, from the first of the two.
            if Device.objects.filter(
                id=device_id, user_id=signer, revoked_at__isnull=True
            ).update(revoked_at=timezone.now()):
                alerts.after_commit("device-signed-out", [signer], except_device=device)
        elif body["type"] == "role" and body["member"] != body["signer"]:
            alerts.after_commit("role-changed", [uuid.UUID(bytes=body["member"])])
        elif body["type"] == "remove":
            alerts.after_commit("removed", [uuid.UUID(bytes=body["member"])])


def _void(requests):
    """Void join requests that wait, and tell the users who sent them.

    :param requests: The query set of the join requests.
    """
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
    """Keep the sealed workspace keys of a batch, if the rules let the user.

    The rules tell which user can keep a sealed key for which member. Devices
    also check each key against the signed commitment in ``create`` or
    ``rotate`` (protocol.md). Thus, devices find an incorrect key that a
    member put there. These rules stop members who try to add incorrect keys,
    or to write on the keys of other members.

    :param workspace: The workspace.
    :param state: The state after the entries of the batch.
    :param wrapped_keys: The keys, as (epoch, user ID, sealed key) tuples.
    :param requester: The ID of the user who sent the keys, or None.
    :param index: The position for a ``Rejected`` error. It is the number of
        entries in the batch.
    :param joined: The members (user IDs as bytes) that a ``join`` in this
        batch let in.
    :raises Rejected: If the rules do not let the user keep a key.
    """
    if wrapped_keys and requester is None:
        raise Rejected(
            index, "the user who sends keys must be signed in", "not_allowed"
        )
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
                "each key must be for an active member and for an epoch that is there",
                "not_a_member",
            )
        if user_id not in known:
            raise Rejected(index, "unknown user", "not_a_member")
        held = (epoch, user_id) in have or (epoch, user_id) in new
        if user_id != requester:
            # An earner gives keys to other members (``create``, ``join``,
            # ``rotate``).
            # But an earner does not replace the copy that a member has...
            if not state.is_earner(requester.bytes):
                raise Rejected(
                    index,
                    "only earners can give workspace keys to other members",
                    "earners_only",
                )
            if held and user_id.bytes not in joined:
                raise Rejected(index, "that member has this key", "duplicate_id")
        if (epoch, user_id) in have:
            # ...but an earner can replace the copy of a member who went out
            # and came in again. Also, each user can replace their copy, for
            # example after they replace their keys (D7).
            WrappedKey.objects.filter(
                workspace=workspace, epoch=epoch, user_id=user_id
            ).update(sealed=sealed)
        else:
            new[epoch, user_id] = WrappedKey(
                workspace=workspace, epoch=epoch, user_id=user_id, sealed=sealed
            )
    WrappedKey.objects.bulk_create(new.values())


def _check_rules_version(env):
    """Reject a change if its rules version is not in the permitted range.

    protocol.md, "Rules versions": a version can be less than the minimum
    version that can write. Or the version can be more than all the apps that
    this server sends. A change with such a newer version can stop all the
    devices for all time. The function gets
    the parsed envelope. Thus, the server parses a change only one time
    (review C.1.24).

    :param env: The parsed envelope of the change.
    :raises Invalid: If the server does not let the rules version write.
    """
    rules = env.get("rules") if isinstance(env, dict) else None
    if isinstance(rules, int) and rules < settings.MIN_RULES_VERSION:
        raise projection.Invalid(
            "rules_too_old",
            "this version of the app cannot write here. Reload the app to get "
            "a newer version",
        )
    if isinstance(rules, int) and rules > settings.MAX_RULES_VERSION:
        raise projection.Invalid(
            "rules_too_new", "this server does not know that rules version"
        )


def _check_keys_complete(
    state: projection.State, wrapped_keys, joined: set, rotated: bool, index: int
):
    """Make sure that all the members get the keys that they must have.

    A new member gets the key of each epoch (D8). A rotation gives each member
    the new key. If not, these members cannot read the data.

    :param state: The state after the entries of the batch.
    :param wrapped_keys: The keys, as (epoch, user ID, sealed key) tuples.
    :param joined: The members (user IDs as bytes) that a ``join`` in this
        batch let in.
    :param rotated: True if the batch has a ``rotate`` entry.
    :param index: The position for a ``Rejected`` error. It is the number of
        entries in the batch.
    :raises Rejected: If a member does not get a key that it must have.
    """
    given = {(user_id.bytes, epoch) for epoch, user_id, _ in wrapped_keys}
    for member in joined:
        if any((member, epoch) not in given for epoch in range(state.epoch + 1)):
            raise Rejected(
                index, "a new member must get the key of each epoch", "keys_incomplete"
            )
    if rotated and any(
        (m, state.epoch) not in given
        for m, info in state.members.items()
        if info.active
    ):
        raise Rejected(
            index, "a rotate entry must give each member the new key", "keys_incomplete"
        )


def check_queued(
    workspace: Workspace, state: projection.State, e: Incoming
) -> projection.Change:
    """Check a change for the queue, as if the server added it to the log.

    The server checks the change again when it releases the change. The
    ``seq`` for the check is the next ``seq`` of the log.

    :param workspace: The workspace.
    :param state: The value of ``current_state(workspace)``. The server
        calculates it one time for the full batch.
    :param e: The change.
    :returns: The checked change.
    :raises Invalid: (from ``projection``) If the change does not obey a rule.
    :raises WireError: If the body of the change is not correct CBOR.
    """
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
    """Check entries and add them to the end of the log, in sequence.

    The server adds all the entries or none of them.

    :param workspace_id: The ID of the workspace.
    :param entries: The entries.
    :param wrapped_keys: The keys to keep with the entries, as (epoch, user
        ID, sealed key) tuples. An example is the keys sealed for a member
        that an earner lets in.
    :param create: The type of workspace, if these entries make the
        workspace.
    :param requester: The ID of the signed-in user who sends the entries.
        None for the releases of the worker, which have no keys.
    :param device: The ID of the device of that user. Notifications do not go
        to this device.
    :param reauthed: True if the user did a check of the password or passkey
        a short time before. If False, a D6 entry raises ``ReauthRequired``.
        The exception is a rotation that is due in the state immediately
        before it.
    :returns: The ``seq`` of each entry.
    :raises Rejected: If an entry is not correct, or if the keys do not agree
        with the rules.
    :raises ReauthRequired: If a D6 entry must have a check that the user did
        not do.
    """
    # ``IMMEDIATE`` transactions (settings) get the write lock of SQLite at
    # the start. Thus, no ``seq`` is missing, also with many processes.
    with transaction.atomic():
        if create:
            if Workspace.objects.filter(id=workspace_id).exists():
                raise Rejected(0, "there is a workspace with this id", "duplicate_id")
            workspace = Workspace.objects.create(id=workspace_id, kind=create)
            state = projection.State()
        else:
            workspace = Workspace.objects.get(id=workspace_id)
            state = current_state(workspace)
        before = state
        seq, seqs, device_seqs, bodies, owners = workspace.last_seq, [], {}, [], set()
        # Get two sets of data with one query each for the full batch, not one
        # query for each entry (review C.4.11). The first set is the changes
        # that the log has. The other set is the first entry of each entity
        # that the batch changes. The checks below find bad envelopes.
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
        # Read only the first entry of each entity. First, find the ``seq`` of
        # these entries. Then, read only those rows (review C.4.14).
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
                    # A due rotation only makes the workspace more safe. Also,
                    # the devices of earners make it with no request from a
                    # user. The server examines this here, while it has the
                    # lock. ``apply_control`` below rejects all other types.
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
                    # If the SQL console is off, the server also rejects
                    # snippets (review C.3.6).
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
                    0, "the create entry is not for this workspace", "wrong_workspace"
                )
            if row.change_id and row.change_id in stored:
                raise Rejected(i, "the server received this change before", "replayed")
            if row.change_id:
                # The same change two times in one batch is also a replay.
                stored.add(row.change_id)
            if row.entity_id:
                # If the batch made the entity, this entry is its first entry.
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
        if bodies:  # Only control entries change the members.
            _sync_memberships(workspace, state, bodies)
        _side_effects(workspace, before, state, bodies, device)
        # Tell the members before and after the batch. Thus, a removed member
        # and a new member also get this information.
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
