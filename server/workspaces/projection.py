"""Who may do what in a workspace, worked out from its log (protocol.md, The
workspace log).

Pure functions over the log: no clocks, no database. Devices apply the same
rules, so given the same log every device and the server reach the same answer.
Content rules (balances, open periods) are checked on devices only.
"""

import logging
import re
from collections.abc import Callable
from dataclasses import dataclass, field, replace

from ironbank import wire

log = logging.getLogger(__name__)

ROLE_PRESETS = {
    "viewer": frozenset({"export:create"}),  # exports made (content rules version 25)
    "spender": frozenset(
        {
            f"{e}:{a}"
            for e in ("spend", "refund", "transfer", "emi", "debt", "settle")
            for a in ("create", "update", "delete")
        }
        # importing; undoing one is an earner's
        | {"import:create", "columns:create", "columns:update"}
        # saved views (content rules version 24)
        | {"view:create", "view:update", "view:delete"}
        | {"export:create"}  # exports made (version 25)
    ),
    "earner": frozenset({"*"}),
}
# entries a recurring rule can make (content rules version 17)
REPEATS = ("spend", "income", "transfer", "emi")
# Records whose writing another scope decides: any one of these allows it.
# Emitted into rules-v1.json (review C.2.1).
DERIVED = {
    # recurring: whoever may add an entry a rule makes (v17, answer 2)
    "rule": tuple(f"{k}:create" for k in REPEATS),
    "due": tuple(f"{k}:create" for k in REPEATS),
    # a card's statement: whoever may pay the card (v19, answer 5b)
    "statement": ("transfer:create",),
    # models and what-ifs: earners (v20, v22)
    **{t: ("head:update",) for t in ("draft", "draft_head", "model", "scenario")},
    "snippet": ("console:create",),  # a saved bit of SQL: whoever has the console (v26)
}
# restore: content rules version 15, a deleted record back
ACTIONS = ("create", "update", "delete", "restore")
# Entry kinds whose author is told when someone else changes or deletes one
# (protocol.md, Push notifications). The rule vectors carry it, so the app's
# list is checked against it.
ALERTED_ENTRY_TYPES = ("transfer", "income", "spend", "refund", "emi")
# a member's display name in this workspace; its entity id is the member's user
# id
PROFILE = "profile"
ENTITY_TYPE = re.compile(r"^[a-z][a-z_]{0,31}$")
SCOPE = re.compile(r"^[a-z][a-z_]{0,31}:(create|update|delete)$")


class Invalid(ValueError):
    """An entry the protocol doesn't allow at this point in the log. `code` is
    stable and shared with the client."""

    def __init__(self, code: str, message: str = ""):
        super().__init__(message or code)
        self.code = code


@dataclass(frozen=True)
class Member:
    role: str  # a preset name, or the hex id of a custom role
    identity_pk: bytes
    exchange_pk: bytes
    active: bool = True


@dataclass(frozen=True)
class DeviceCert:
    user_id: bytes
    sign_pk: bytes
    exchange_pk: bytes
    notify_pk: bytes
    name: str
    revoked: bool = False
    # revoked by its owner's key replacement: it may certify again (review
    # B.1.2)
    replaced: bool = False


@dataclass(frozen=True)
class Invite:
    role: str
    expires: int
    invite_pk: bytes  # signs the join request; only the link holds its secret
    used: bool = False  # taken by a join, or cancelled


def allows(scopes, entity_type: str, action: str) -> bool:
    """Whether these scopes allow the action: DERIVED's records by any of
    theirs, the rest by their own (rules.ts allows)."""
    if "*" in scopes:
        return True
    if entity_type in DERIVED:
        return any(x in scopes for x in DERIVED[entity_type])
    # who may add a record may restore it
    return f"{entity_type}:{'create' if action == 'restore' else action}" in scopes


@dataclass(frozen=True)
class State:
    workspace_id: bytes = b""
    kind: str = ""
    owner: bytes = b""  # the creator; for a personal workspace, its owner
    last_hash: bytes | None = None
    epoch: int = 0
    epoch_since: tuple = ((0, 0),)  # (first seq, epoch) pairs, oldest first
    members: dict = field(default_factory=dict)  # user id -> Member
    devices: dict = field(default_factory=dict)  # device id -> DeviceCert
    invites: dict = field(default_factory=dict)  # invite id -> Invite
    # custom role id hex -> frozenset of scopes
    roles: dict = field(default_factory=dict)
    # epoch -> commitment; devices check opened keys against it
    key_commitments: dict = field(default_factory=dict)
    # someone left, was removed, lost a device or replaced keys since the last
    # rotation
    rotation_due: bool = False

    # --- questions devices and the server ask ---

    def scopes(self, user_id: bytes) -> frozenset:
        m = self.members.get(user_id)
        if not m or not m.active:
            return frozenset()
        return ROLE_PRESETS.get(m.role) or self.roles.get(m.role, frozenset())

    def writes(self, user_id: bytes) -> bool:
        """Whether a member writes the workspace (keeps a saved copy, may
        upload snapshots); recording an export doesn't count."""
        return any(x != "export:create" for x in self.scopes(user_id))

    def may(self, user_id: bytes, entity_type: str, action: str) -> bool:
        return allows(self.scopes(user_id), entity_type, action)

    def is_member(self, user_id: bytes) -> bool:
        m = self.members.get(user_id)
        return bool(m and m.active)

    def current_device(self, device_id: bytes, user_id: bytes) -> DeviceCert | None:
        """The device's certificate, if it's one of the user's and not revoked."""
        cert = self.devices.get(device_id)
        return cert if cert and not cert.revoked and cert.user_id == user_id else None

    def is_earner(self, user_id: bytes) -> bool:
        m = self.members.get(user_id)
        return bool(m and m.active and m.role == "earner")

    def epoch_at(self, seq: int) -> int:
        current = 0
        for since, epoch in self.epoch_since:
            if since <= seq:
                current = epoch
        return current

    def active_earners(self) -> int:
        return sum(1 for m in self.members.values() if m.active and m.role == "earner")


# --- control entries
# -------------------------------------------------------------------------------------


def _is_version_1(body: dict) -> bool:
    # not True, which Python counts as 1
    return type(body.get("v")) is int and body["v"] == 1


def _bytes(body: dict, name: str, size: int | None = 32) -> bytes:
    v = body.get(name)
    if not isinstance(v, bytes) or (size is not None and len(v) != size):
        raise Invalid(
            "malformed",
            f"{name} must be {size} bytes" if size else f"{name} must be bytes",
        )
    return v


def _int(body: dict, name: str) -> int:
    v = body.get(name)
    if isinstance(v, bool) or not isinstance(v, int) or v < 0:
        raise Invalid("malformed", f"{name} must be a non-negative integer")
    return v


def _text(body: dict, name: str, max_len: int) -> str:
    v = body.get(name)
    if not isinstance(v, str) or not 0 < len(v) <= max_len:
        raise Invalid(
            "malformed", f"{name} must be text of at most {max_len} characters"
        )
    return v


def _valid_role(state: State, role: str) -> str:
    if role in ROLE_PRESETS or role in state.roles:
        return role
    raise Invalid("unknown_role", "unknown role")


def apply_control(state: State, body_bytes: bytes, signature: bytes, seq: int) -> State:
    """Apply one control entry at position `seq`. Returns the new state, or
    raises Invalid."""
    try:
        body = wire.decode(body_bytes)
    except wire.WireError as e:
        raise Invalid("malformed", str(e)) from e
    if not _is_version_1(body):
        raise Invalid("unknown_version", "unknown control version")
    kind = body.get("type")
    signer = _bytes(body, "signer", 16)
    _int(body, "time")
    ws = _bytes(body, "workspace_id", 16)

    if kind == "create":
        if state.last_hash is not None:
            raise Invalid("create_not_first", "create must be the first entry")
        if "prev" in body:
            raise Invalid("malformed", "create has no previous entry")
        identity_pk, exchange_pk = (
            _bytes(body, "identity_pk"),
            _bytes(body, "exchange_pk"),
        )
        if body.get("kind") not in ("personal", "household"):
            raise Invalid("malformed", "kind must be personal or household")
        if not wire.verify(
            identity_pk, wire.control_signing_input(body_bytes), signature
        ):
            raise Invalid("bad_signature", "bad signature")
        return State(
            key_commitments={0: _bytes(body, "key_commitment")},
            workspace_id=ws,
            kind=body["kind"],
            owner=signer,
            last_hash=wire.control_hash(body_bytes),
            epoch=0,
            epoch_since=((0, 0),),
            members={signer: Member("earner", identity_pk, exchange_pk)},
        )

    if state.last_hash is None:
        raise Invalid("create_not_first", "the first entry must be create")
    if ws != state.workspace_id:
        raise Invalid("wrong_workspace", "wrong workspace")
    if body.get("prev") != state.last_hash:
        raise Invalid("prev_mismatch", "prev doesn't match the previous control entry")
    signer_member = state.members.get(signer)
    if not signer_member or not signer_member.active:
        raise Invalid("not_a_member", "signer isn't a member")
    if not wire.verify(
        signer_member.identity_pk, wire.control_signing_input(body_bytes), signature
    ):
        raise Invalid("bad_signature", "bad signature")

    members, devices, invites, roles = (
        dict(state.members),
        dict(state.devices),
        dict(state.invites),
        dict(state.roles),
    )
    commitments = state.key_commitments
    epoch, epoch_since = state.epoch, state.epoch_since
    rotation_due = state.rotation_due or kind in ("remove", "leave", "replace-keys")
    personal = state.kind == "personal"
    off_earner = False  # a role entry moved an earner off earner

    def require_earner():
        if signer_member.role != "earner":
            raise Invalid("earners_only", "only an earner can do this")

    if kind == "invite":
        require_earner()
        invite_id = _bytes(body, "invite_id", 16)
        if invite_id in invites:
            raise Invalid("duplicate_id", "invite id already used")
        role = _valid_role(state, _text(body, "role", 40))
        if personal and role != "viewer":
            raise Invalid(
                "personal_viewers_only", "a personal workspace only takes viewers"
            )
        invites[invite_id] = Invite(
            role=role,
            expires=_int(body, "expires"),
            invite_pk=_bytes(body, "invite_pk"),
        )

    elif kind == "cancel-invite":
        invite_id = _bytes(body, "invite_id", 16)
        invite = invites.get(invite_id)
        if not invite or invite.used:
            raise Invalid("invite_unusable", "invite missing, used or cancelled")
        require_earner()
        invites[invite_id] = replace(invite, used=True)

    elif kind == "join":
        require_earner()
        invite_id = _bytes(body, "invite_id", 16)
        invite = invites.get(invite_id)
        if not invite or invite.used:
            raise Invalid("invite_unusable", "invite missing, used or cancelled")
        member = _bytes(body, "member", 16)
        if member in members and members[member].active:
            raise Invalid("already_a_member", "already a member")
        identity_pk, exchange_pk = (
            _bytes(body, "identity_pk"),
            _bytes(body, "exchange_pk"),
        )
        if not wire.verify(
            invite.invite_pk,
            wire.join_signing_input(ws, invite_id, member, identity_pk, exchange_pk),
            _bytes(body, "proof", 64),
        ):
            raise Invalid(
                "bad_proof", "the join wasn't signed with the invite link's key"
            )
        members[member] = Member(invite.role, identity_pk, exchange_pk)
        invites[invite_id] = replace(invite, used=True)

    elif kind == "role":
        require_earner()
        member = _bytes(body, "member", 16)
        if member not in members or not members[member].active:
            raise Invalid("not_a_member", "not a member")
        role = _valid_role(state, _text(body, "role", 40))
        if personal and role != ("earner" if member == state.owner else "viewer"):
            raise Invalid(
                "personal_viewers_only",
                "in a personal workspace the owner is the earner and everyone else a viewer",
            )
        off_earner = members[member].role == "earner" and role != "earner"
        members[member] = replace(members[member], role=role)

    elif kind == "define-role":
        require_earner()
        role_id = _bytes(body, "role_id", 16).hex()
        if role_id in roles:
            raise Invalid("duplicate_id", "role id already used")
        scopes = body.get("scopes")
        if not isinstance(scopes, list) or not all(
            isinstance(s, str) and SCOPE.fullmatch(s) for s in scopes
        ):
            raise Invalid("malformed", "scopes must be entity:action strings")
        _bytes(body, "name_box", None)
        roles[role_id] = frozenset(scopes)

    elif kind in ("remove", "leave"):
        member = signer if kind == "leave" else _bytes(body, "member", 16)
        if kind == "remove":
            require_earner()
        if member not in members or not members[member].active:
            raise Invalid("not_a_member", "not a member")
        if personal and member == state.owner:
            raise Invalid(
                "owner_stays", "the owner can't leave their personal workspace"
            )
        members[member] = replace(members[member], active=False)

    elif kind == "rotate":
        require_earner()
        if _int(body, "epoch") != state.epoch + 1:
            raise Invalid("epoch_step", "epoch must go up by one")
        epoch = state.epoch + 1
        epoch_since = state.epoch_since + ((seq, epoch),)
        rotation_due = False
        commitments = {**state.key_commitments, epoch: _bytes(body, "key_commitment")}

    elif kind == "device":
        device_id = _bytes(body, "device_id", 16)
        had = devices.get(device_id)
        # Once only, unless a key replacement revoked it: then the same device,
        # signed for by the new key.
        if had and not (
            had.replaced
            and had.user_id == signer
            and had.sign_pk == _bytes(body, "sign_pk")
        ):
            raise Invalid("duplicate_id", "device already registered")
        devices[device_id] = DeviceCert(
            user_id=signer,
            sign_pk=_bytes(body, "sign_pk"),
            exchange_pk=_bytes(body, "exchange_pk"),
            notify_pk=_bytes(body, "notify_pk"),
            name=_text(body, "name", 60),
        )

    elif kind == "revoke-device":
        device_id = _bytes(body, "device_id", 16)
        cert = devices.get(device_id)
        if not cert or cert.user_id != signer or cert.revoked:
            raise Invalid("not_own_device", "not one of the signer's devices")
        if not isinstance(body.get("lost"), bool):
            raise Invalid("malformed", "lost must be true or false")
        devices[device_id] = replace(cert, revoked=True)
        rotation_due = rotation_due or body["lost"]

    elif kind == "replace-keys":
        identity_pk, exchange_pk = (
            _bytes(body, "identity_pk"),
            _bytes(body, "exchange_pk"),
        )
        proof_input = wire.replace_keys_proof_input(
            ws, signer_member.identity_pk, identity_pk, exchange_pk
        )
        if not wire.verify(identity_pk, proof_input, _bytes(body, "proof", 64)):
            raise Invalid("bad_proof", "the new key's proof doesn't verify")
        # Every other certificate the old key signed goes: one planted with a
        # stolen key doesn't survive (review B.1.2).
        keep = _bytes(body, "keep", 16)
        kept = devices.get(keep)
        if not kept or kept.user_id != signer or kept.revoked:
            raise Invalid(
                "not_own_device", "keep must be one of the signer's current devices"
            )
        for i, c in list(devices.items()):
            if c.user_id == signer and i != keep and not c.revoked:
                devices[i] = replace(c, revoked=True, replaced=True)
        members[signer] = replace(
            signer_member, identity_pk=identity_pk, exchange_pk=exchange_pk
        )

    else:
        raise Invalid("unknown_type", "unknown control entry type")

    # protocol.md, Inviting someone: these cancel every open invite. Whoever
    # left or stopped being an earner, or holds a lost device or the replaced
    # keys, may have its link.
    if (
        off_earner
        or kind in ("remove", "leave", "replace-keys")
        or (kind == "revoke-device" and body["lost"])
    ):
        invites = {i: replace(v, used=True) for i, v in invites.items()}

    new = replace(
        state,
        last_hash=wire.control_hash(body_bytes),
        members=members,
        devices=devices,
        invites=invites,
        roles=roles,
        epoch=epoch,
        epoch_since=epoch_since,
        key_commitments=commitments,
        rotation_due=rotation_due,
    )
    if new.active_earners() == 0:
        raise Invalid("last_earner", "a workspace must keep at least one earner")
    return new


# --- data changes
# ----------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Change:
    envelope: dict
    change_id: bytes
    device_id: bytes
    author: bytes
    device_seq: int | None


def check_change(
    state: State,
    envelope_bytes: bytes,
    nonce: bytes,
    ciphertext: bytes,
    signature: bytes,
    seq: int,
    last_device_seq: Callable[[bytes], int],
    queued: bool = False,
) -> Change:
    """Rules 1-3 of protocol.md "Validity" for a change at position `seq`. Rule
    4 (content) is for devices."""
    try:
        env = wire.decode(envelope_bytes)
    except wire.WireError as e:
        raise Invalid("malformed", str(e)) from e
    if not _is_version_1(env):
        raise Invalid("unknown_version", "unknown change version")
    _int(env, "rules")
    if _bytes(env, "workspace_id", 16) != state.workspace_id:
        raise Invalid("wrong_workspace", "wrong workspace")
    change_id, device_id, author = (
        _bytes(env, "change_id", 16),
        _bytes(env, "device_id", 16),
        _bytes(env, "author", 16),
    )
    entity_id = _bytes(env, "entity_id", 16)
    entity_type, action = env.get("entity_type"), env.get("action")
    if (
        not isinstance(entity_type, str)
        or not ENTITY_TYPE.fullmatch(entity_type)
        or action not in ACTIONS
    ):
        raise Invalid("malformed", "bad entity type or action")
    if len(nonce) != 24 or len(ciphertext) < 16:
        raise Invalid("malformed", "bad nonce or ciphertext")

    # Rule 1: a current certificate from this author, and a good signature.
    cert = state.current_device(device_id, author)
    if not cert:
        raise Invalid(
            "device_not_current", "the device isn't a current device of the author"
        )
    if not wire.verify(
        cert.sign_pk,
        wire.change_signing_input(envelope_bytes, nonce, ciphertext),
        signature,
    ):
        raise Invalid("bad_signature", "bad signature")

    # Rule 2: a member with the scope. A display name (profile) is written only
    # by its own member, whatever the role.
    if entity_type == PROFILE:
        own = entity_id == author and action in ("create", "update")
        if not own or not state.is_member(author):
            raise Invalid("not_allowed", "members set only their own display name")
    elif not state.may(author, entity_type, action):
        raise Invalid("not_allowed", "the author's role doesn't allow this")

    # Rule 3: the epoch was current when the author last synced, or is current
    # now.
    epoch, seen_seq = _int(env, "epoch"), _int(env, "seen_seq")
    if seen_seq >= seq:
        raise Invalid("seen_seq_ahead", "seen_seq is ahead of the log")
    if epoch != state.epoch and epoch != state.epoch_at(seen_seq):
        raise Invalid("stale_epoch", "stale key epoch")

    # Per-device counter: no gaps, so a dropped change is noticed. Queued
    # changes have none.
    if queued:
        if "device_seq" in env:
            raise Invalid("malformed", "queued changes have no device_seq")
        device_seq = None
    else:
        device_seq = _int(env, "device_seq")
        if device_seq != last_device_seq(device_id) + 1:
            raise Invalid("device_seq_gap", "device_seq must go up by one")
    _int(env, "client_time")
    return Change(env, change_id, device_id, author, device_seq)


def evaluate(entries) -> list[str]:
    """Judge a whole log the way a device does: invalid entries are ignored and
    the rest carry on.

    `entries` are dicts as in spec/vectors/rules-v1.json (bytes already
    decoded): kind, body or envelope/nonce/ ciphertext, signature, and queued
    for released recurring changes. Returns "accept" or the rejection code per
    entry.
    """
    state, results, last_device_seq = State(), [], {}
    for seq, e in enumerate(entries, start=1):
        try:
            if e["kind"] == "control":
                state = apply_control(state, e["body"], e["signature"], seq)
            else:
                change = check_change(
                    state,
                    e["envelope"],
                    e["nonce"],
                    e["ciphertext"],
                    e["signature"],
                    seq,
                    lambda device: last_device_seq.get(device, 0),
                    queued=e.get("queued", False),
                )
                if change.device_seq is not None:
                    last_device_seq[change.device_id] = change.device_seq
            results.append("accept")
        except Invalid as err:
            results.append(err.code)
        except wire.WireError:
            results.append("malformed")
    return results


class Damaged(Exception):
    """A stored control entry fails the rules. A correct server never stores
    one, so this is corruption or tampering."""


def replay(control_entries) -> State:
    """State after a sequence of (seq, body, signature) control entries.

    An invalid one stops everything, as it does on devices. Skipping it would
    leave every later entry failing prev_mismatch, and the members it removed
    counting as members again in the server's checks.
    """
    state = State()
    for seq, body, signature in control_entries:
        try:
            state = apply_control(state, body, signature, seq)
        except (Invalid, wire.WireError) as err:
            log.error("stored control entry at seq %s is invalid: %s", seq, err)
            raise Damaged(f"control entry {seq} is invalid") from err
    return state
