"""Calculate from the log of a workspace which changes each member can make.

The rules are in protocol.md, "The workspace log". These functions use only
the log. They do not use clocks or the database. Devices apply the same rules.
Thus, for the same log, all the devices and the server get the same result.
Only devices check the content rules (balances, open periods).
"""

import logging
import re
from collections.abc import Callable
from dataclasses import dataclass, field, replace

from tallybound import wire

log = logging.getLogger(__name__)

ROLE_PRESETS = {
    # Records of exports (content rules version 25).
    "viewer": frozenset({"export:create"}),
    "spender": frozenset(
        {
            f"{e}:{a}"
            for e in ("spend", "refund", "transfer", "emi", "debt", "settle")
            for a in ("create", "update", "delete")
        }
        # Imports. Only an earner can remove an import.
        | {"import:create", "columns:create", "columns:update"}
        # Saved views (content rules version 24).
        | {"view:create", "view:update", "view:delete"}
        | {"export:create"}  # Records of exports (version 25).
    ),
    "earner": frozenset({"*"}),
}
# The entries that a recurring rule can make (content rules version 17).
REPEATS = ("spend", "income", "transfer", "emi")
# Records that a different scope controls. One of the scopes in the list lets
# a member write the record. This table goes into rules-v1.json (review
# C.2.1).
DERIVED = {
    # Recurring rules: a member who can add an entry that a rule makes (v17,
    # answer 2).
    "rule": tuple(f"{k}:create" for k in REPEATS),
    "due": tuple(f"{k}:create" for k in REPEATS),
    # The statement of a card: a member who can make a transfer to the card
    # (v19, answer 5b).
    "statement": ("transfer:create",),
    # Models and what-ifs: earners (v20, v22).
    **dict.fromkeys(("draft", "draft_head", "model", "scenario"), ("head:update",)),
    # A saved SQL query: a member who can use the SQL console (v26).
    "snippet": ("console:create",),
}
# ``restore`` puts back a record after a ``delete`` (content rules version
# 15).
ACTIONS = ("create", "update", "delete", "restore")
# These types of entry cause a notification to the author (protocol.md, "Push
# notifications"). The author gets it when a different member does an
# ``update`` or a ``delete`` on the entry. The rule vectors include this list.
# Thus, a test compares the list of the app with it.
ALERTED_ENTRY_TYPES = ("transfer", "income", "spend", "refund", "emi")
# The display name of a member in this workspace. Its entity ID is the user ID
# of the member.
PROFILE = "profile"
ENTITY_TYPE = re.compile(r"^[a-z][a-z_]{0,31}$")
SCOPE = re.compile(r"^[a-z][a-z_]{0,31}:(create|update|delete)$")


class Invalid(ValueError):
    """An entry that the protocol rejects at this position in the log.

    The value of ``code`` does not change, and the client uses the same codes.
    """

    def __init__(self, code: str, message: str = ""):
        """Make the exception.

        :param code: The error code.
        :param message: The text of the error. If empty, the text is the code.
        """
        super().__init__(message or code)
        self.code = code


@dataclass(frozen=True)
class Member:
    """A member of a workspace, as the control entries give it."""

    # The name of a role in ``ROLE_PRESETS``, or the hex ID of a role that a
    # ``define-role`` entry made.
    role: str
    identity_pk: bytes
    exchange_pk: bytes
    active: bool = True


@dataclass(frozen=True)
class DeviceCert:
    """The certificate of a device, from a ``device`` entry."""

    user_id: bytes
    sign_pk: bytes
    exchange_pk: bytes
    notify_pk: bytes
    name: str
    revoked: bool = False
    # True if a ``replace-keys`` entry of its owner revoked it. Then the new
    # key can sign a certificate for it again (review B.1.2).
    replaced: bool = False


@dataclass(frozen=True)
class Invite:
    """An invite, from an ``invite`` entry."""

    role: str
    expires: int
    # This key signs the join request. Only the link has its secret key.
    invite_pk: bytes
    used: bool = False  # True after a ``join`` used it, or after it was canceled.


def allows(scopes, entity_type: str, action: str) -> bool:
    """Find if these scopes let a member make a type of change to an entity.

    For a record in ``DERIVED``, one of its scopes in ``DERIVED`` is
    sufficient. Other records must have their scope. This is the same as
    ``allows`` in rules.ts.

    :param scopes: The scopes of the member.
    :param entity_type: The type of entity.
    :param action: The type of change, for example ``create``.
    :returns: True if the scopes let the member make the change.
    """
    if "*" in scopes:
        return True
    if entity_type in DERIVED:
        return any(x in scopes for x in DERIVED[entity_type])
    # A member who can add a record can also restore it.
    return f"{entity_type}:{'create' if action == 'restore' else action}" in scopes


@dataclass(frozen=True)
class State:
    """The state of a workspace after a sequence of control entries."""

    workspace_id: bytes = b""
    kind: str = ""
    # The user who made the workspace. For a personal workspace, this is the
    # owner.
    owner: bytes = b""
    last_hash: bytes | None = None
    epoch: int = 0
    epoch_since: tuple = ((0, 0),)  # (first seq, epoch) pairs, in sequence
    members: dict = field(default_factory=dict)  # user id -> Member
    devices: dict = field(default_factory=dict)  # device id -> DeviceCert
    invites: dict = field(default_factory=dict)  # invite id -> Invite
    # The role ID (hex) of a ``define-role`` entry -> frozenset of scopes
    roles: dict = field(default_factory=dict)
    # Epoch -> commitment. Devices check the keys that they open against it.
    key_commitments: dict = field(default_factory=dict)
    # True if, after the last rotation, a member went out, was removed,
    # revoked a ``lost`` device or replaced keys.
    rotation_due: bool = False

    # --- the checks of devices and the server ---

    def scopes(self, user_id: bytes) -> frozenset:
        """Find the scopes of a user.

        :param user_id: The user ID, as bytes.
        :returns: The scopes of the role of the user. No scopes if the user is
            not an active member.
        """
        m = self.members.get(user_id)
        if not m or not m.active:
            return frozenset()
        return ROLE_PRESETS.get(m.role) or self.roles.get(m.role, frozenset())

    def writes(self, user_id: bytes) -> bool:
        """Find if a member writes to the workspace.

        A member who writes keeps a saved copy, and can send snapshots. A
        record of an export is not a write.

        :param user_id: The user ID, as bytes.
        :returns: True if the member has a scope other than
            ``export:create``.
        """
        return any(x != "export:create" for x in self.scopes(user_id))

    def may(self, user_id: bytes, entity_type: str, action: str) -> bool:
        """Find if a user can make a type of change to a type of entity.

        :param user_id: The user ID, as bytes.
        :param entity_type: The type of entity.
        :param action: The type of change, for example ``create``.
        :returns: True if the role of the user lets the user make the change.
        """
        return allows(self.scopes(user_id), entity_type, action)

    def is_member(self, user_id: bytes) -> bool:
        """Find if a user is an active member.

        :param user_id: The user ID, as bytes.
        :returns: True if the user is an active member.
        """
        m = self.members.get(user_id)
        return bool(m and m.active)

    def current_device(self, device_id: bytes, user_id: bytes) -> DeviceCert | None:
        """Find the certificate of a device of a user.

        :param device_id: The ID of the device, as bytes.
        :param user_id: The user ID, as bytes.
        :returns: The certificate. None if the device is not a device of the
            user, or if it is revoked.
        """
        cert = self.devices.get(device_id)
        return cert if cert and not cert.revoked and cert.user_id == user_id else None

    def is_earner(self, user_id: bytes) -> bool:
        """Find if a user is an active earner.

        :param user_id: The user ID, as bytes.
        :returns: True if the user is an active member with the role
            ``earner``.
        """
        m = self.members.get(user_id)
        return bool(m and m.active and m.role == "earner")

    def epoch_at(self, seq: int) -> int:
        """Find the epoch at a position in the log.

        :param seq: The position in the log.
        :returns: The epoch of the last rotation at or before ``seq``.
        """
        current = 0
        for since, epoch in self.epoch_since:
            if since <= seq:
                current = epoch
        return current

    def active_earners(self) -> int:
        """Count the active earners.

        :returns: The number of active members with the role ``earner``.
        """
        return sum(1 for m in self.members.values() if m.active and m.role == "earner")


# --- control entries ---------------------------------------------------------


def _is_version_1(body: dict) -> bool:
    """Find if a body has version 1.

    :param body: The parsed body or envelope.
    :returns: True if ``v`` is the ``int`` 1.
    """
    # The type check rejects ``True``, which Python counts as 1.
    return type(body.get("v")) is int and body["v"] == 1


def _bytes(body: dict, name: str, size: int | None = 32) -> bytes:
    """Read a field that must be bytes.

    :param body: The parsed body or envelope.
    :param name: The name of the field.
    :param size: The length that the field must have, or None for all lengths.
    :returns: The value.
    :raises Invalid: If the value is not bytes, or does not have the length.
    """
    v = body.get(name)
    if not isinstance(v, bytes) or (size is not None and len(v) != size):
        raise Invalid(
            "malformed",
            f"{name} must be {size} bytes" if size else f"{name} must be bytes",
        )
    return v


def _int(body: dict, name: str) -> int:
    """Read a field that must be an ``int`` of 0 or more.

    :param body: The parsed body or envelope.
    :param name: The name of the field.
    :returns: The value.
    :raises Invalid: If the value is not an ``int`` of 0 or more.
    """
    v = body.get(name)
    if isinstance(v, bool) or not isinstance(v, int) or v < 0:
        raise Invalid("malformed", f"{name} must be a whole number that is 0 or more")
    return v


def _text(body: dict, name: str, max_len: int) -> str:
    """Read a field that must be text.

    :param body: The parsed body or envelope.
    :param name: The name of the field.
    :param max_len: The maximum number of characters.
    :returns: The value.
    :raises Invalid: If the value is not text, is empty, or is too long.
    """
    v = body.get(name)
    if not isinstance(v, str) or not 0 < len(v) <= max_len:
        raise Invalid(
            "malformed", f"{name} must be text with a maximum of {max_len} characters"
        )
    return v


def _valid_role(state: State, role: str) -> str:
    """Make sure that the workspace knows a role.

    :param state: The state of the workspace.
    :param role: The name or the ID of the role.
    :returns: The role.
    :raises Invalid: If the role is not in ``ROLE_PRESETS`` and is not a
        role of the workspace.
    """
    if role in ROLE_PRESETS or role in state.roles:
        return role
    raise Invalid("unknown_role", "unknown role")


def apply_control(state: State, body_bytes: bytes, signature: bytes, seq: int) -> State:
    """Apply one control entry at position ``seq``.

    :param state: The state before the entry.
    :param body_bytes: The body of the entry, as CBOR.
    :param signature: The signature of the body.
    :param seq: The position of the entry in the log.
    :returns: The new state.
    :raises Invalid: If the entry is not correct at this position.
    """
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
            raise Invalid("malformed", "a create entry must not have prev")
        identity_pk, exchange_pk = (
            _bytes(body, "identity_pk"),
            _bytes(body, "exchange_pk"),
        )
        if body.get("kind") not in ("personal", "household"):
            raise Invalid("malformed", "kind must be personal or household")
        if not wire.verify(
            identity_pk, wire.control_signing_input(body_bytes), signature
        ):
            raise Invalid("bad_signature", "the signature is not correct")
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
        raise Invalid("wrong_workspace", "the entry is for a different workspace")
    if body.get("prev") != state.last_hash:
        raise Invalid(
            "prev_mismatch", "prev is not the hash of the previous control entry"
        )
    signer_member = state.members.get(signer)
    if not signer_member or not signer_member.active:
        raise Invalid("not_a_member", "the signer is not a member")
    if not wire.verify(
        signer_member.identity_pk, wire.control_signing_input(body_bytes), signature
    ):
        raise Invalid("bad_signature", "the signature is not correct")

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
    off_earner = False  # True if a ``role`` entry gave an earner a new role.

    def require_earner():
        """Make sure that the user who signed the entry is an earner.

        :raises Invalid: If that user is not an earner.
        """
        if signer_member.role != "earner":
            raise Invalid("earners_only", "only an earner can do this")

    if kind == "invite":
        require_earner()
        invite_id = _bytes(body, "invite_id", 16)
        if invite_id in invites:
            raise Invalid("duplicate_id", "there is an invite with this id")
        role = _valid_role(state, _text(body, "role", 40))
        if personal and role != "viewer":
            raise Invalid(
                "personal_viewers_only",
                "an invite to a personal workspace must be for a viewer",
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
            raise Invalid(
                "invite_unusable",
                "the invite is not there, or a person used it, or an earner "
                "canceled it",
            )
        require_earner()
        invites[invite_id] = replace(invite, used=True)

    elif kind == "join":
        require_earner()
        invite_id = _bytes(body, "invite_id", 16)
        invite = invites.get(invite_id)
        if not invite or invite.used:
            raise Invalid(
                "invite_unusable",
                "the invite is not there, or a person used it, or an earner "
                "canceled it",
            )
        member = _bytes(body, "member", 16)
        if member in members and members[member].active:
            raise Invalid("already_a_member", "the person is a member")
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
                "bad_proof", "the key of the invite link did not sign the join entry"
            )
        members[member] = Member(invite.role, identity_pk, exchange_pk)
        invites[invite_id] = replace(invite, used=True)

    elif kind == "role":
        require_earner()
        member = _bytes(body, "member", 16)
        if member not in members or not members[member].active:
            raise Invalid("not_a_member", "the person is not a member")
        role = _valid_role(state, _text(body, "role", 40))
        if personal and role != ("earner" if member == state.owner else "viewer"):
            raise Invalid(
                "personal_viewers_only",
                "in a personal workspace, the owner is the earner and all other "
                "members are viewers",
            )
        off_earner = members[member].role == "earner" and role != "earner"
        members[member] = replace(members[member], role=role)

    elif kind == "define-role":
        require_earner()
        role_id = _bytes(body, "role_id", 16).hex()
        if role_id in roles:
            raise Invalid("duplicate_id", "there is a role with this id")
        scopes = body.get("scopes")
        if not isinstance(scopes, list) or not all(
            isinstance(s, str) and SCOPE.fullmatch(s) for s in scopes
        ):
            raise Invalid(
                "malformed", "each scope must be text in the form entity:action"
            )
        _bytes(body, "name_box", None)
        roles[role_id] = frozenset(scopes)

    elif kind in ("remove", "leave"):
        member = signer if kind == "leave" else _bytes(body, "member", 16)
        if kind == "remove":
            require_earner()
        if member not in members or not members[member].active:
            raise Invalid("not_a_member", "the person is not a member")
        if personal and member == state.owner:
            raise Invalid(
                "owner_stays", "the owner of a personal workspace must stay a member"
            )
        members[member] = replace(members[member], active=False)

    elif kind == "rotate":
        require_earner()
        if _int(body, "epoch") != state.epoch + 1:
            raise Invalid("epoch_step", "epoch must increase by one")
        epoch = state.epoch + 1
        epoch_since = (*state.epoch_since, (seq, epoch))
        rotation_due = False
        commitments = {**state.key_commitments, epoch: _bytes(body, "key_commitment")}

    elif kind == "device":
        device_id = _bytes(body, "device_id", 16)
        had = devices.get(device_id)
        # A device gets a certificate only one time. But if a ``replace-keys``
        # entry revoked it, the new key can sign for the same device.
        if had and not (
            had.replaced
            and had.user_id == signer
            and had.sign_pk == _bytes(body, "sign_pk")
        ):
            raise Invalid("duplicate_id", "there is a device with this id")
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
            raise Invalid("not_own_device", "the device is not a device of the signer")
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
            raise Invalid("bad_proof", "the proof of the new key is not correct")
        # Revoke all the other certificates that the previous key signed.
        # Thus, a certificate that a person added with a stolen key does not
        # stay (review B.1.2).
        keep = _bytes(body, "keep", 16)
        kept = devices.get(keep)
        if not kept or kept.user_id != signer or kept.revoked:
            raise Invalid(
                "not_own_device", "keep must be an active device of the signer"
            )
        for i, c in list(devices.items()):
            if c.user_id == signer and i != keep and not c.revoked:
                devices[i] = replace(c, revoked=True, replaced=True)
        members[signer] = replace(
            signer_member, identity_pk=identity_pk, exchange_pk=exchange_pk
        )

    else:
        raise Invalid("unknown_type", "unknown control entry type")

    # protocol.md, "Inviting someone": these entries cancel all the open
    # invites. A person who went out can have the link of an invite. A person
    # who was an earner before the entry, and is not an earner after it, can
    # also have it. The link can also be on a ``lost`` device, or with the
    # replaced keys.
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
        raise Invalid("last_earner", "a workspace must have a minimum of one earner")
    return new


# --- data changes ------------------------------------------------------------


@dataclass(frozen=True)
class Change:
    """A checked change, with the fields of its envelope for the server."""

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
    """Check a change at position ``seq`` with rules 1 to 3 of protocol.md.

    The rules are in protocol.md, "Validity". Rule 4 (content) is for
    devices.

    :param state: The state at the change.
    :param envelope_bytes: The envelope, as CBOR.
    :param nonce: The nonce.
    :param ciphertext: The ciphertext.
    :param signature: The signature of the envelope, the nonce and the
        ciphertext.
    :param seq: The position of the change in the log.
    :param last_device_seq: A function that gives the last ``device_seq`` of
        a device.
    :param queued: True for an occurrence of a recurring rule (an entry that
        the rule makes) that the server releases.
    :returns: The checked change.
    :raises Invalid: If the change does not obey a rule.
    """
    try:
        env = wire.decode(envelope_bytes)
    except wire.WireError as e:
        raise Invalid("malformed", str(e)) from e
    if not _is_version_1(env):
        raise Invalid("unknown_version", "unknown change version")
    _int(env, "rules")
    if _bytes(env, "workspace_id", 16) != state.workspace_id:
        raise Invalid("wrong_workspace", "the entry is for a different workspace")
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
        raise Invalid("malformed", "the entity type or the action is not correct")
    if len(nonce) != 24 or len(ciphertext) < 16:
        raise Invalid("malformed", "the nonce or the ciphertext is not correct")

    # Rule 1: the author must have a certificate that is not revoked, and the
    # signature must be good.
    cert = state.current_device(device_id, author)
    if not cert:
        raise Invalid(
            "device_not_current", "the device is not an active device of the author"
        )
    if not wire.verify(
        cert.sign_pk,
        wire.change_signing_input(envelope_bytes, nonce, ciphertext),
        signature,
    ):
        raise Invalid("bad_signature", "the signature is not correct")

    # Rule 2: the author must be a member with the scope. A display name
    # (``profile``) is different: only its own member can write it, and the
    # role of the member is not important.
    if entity_type == PROFILE:
        own = entity_id == author and action in ("create", "update")
        if not own or not state.is_member(author):
            raise Invalid(
                "not_allowed", "a member can set only the display name of that member"
            )
    elif not state.may(author, entity_type, action):
        raise Invalid("not_allowed", "the role of the author does not let them do this")

    # Rule 3: the epoch was the current epoch (the latest key) when the author
    # synced the last time, or it is the current epoch now.
    epoch, seen_seq = _int(env, "epoch"), _int(env, "seen_seq")
    if seen_seq >= seq:
        raise Invalid("seen_seq_ahead", "seen_seq is more than the last seq of the Log")
    if epoch != state.epoch and epoch != state.epoch_at(seen_seq):
        raise Invalid("stale_epoch", "the key epoch is not the latest epoch")

    # Each device has a counter, which must have no missing numbers. Thus, a
    # missing change is found. Changes in the queue have no counter.
    if queued:
        if "device_seq" in env:
            raise Invalid("malformed", "a change in the queue must not have device_seq")
        device_seq = None
    else:
        device_seq = _int(env, "device_seq")
        if device_seq != last_device_seq(device_id) + 1:
            raise Invalid("device_seq_gap", "device_seq must increase by one")
    _int(env, "client_time")
    return Change(env, change_id, device_id, author, device_seq)


def evaluate(entries) -> list[str]:
    """Examine a full log as a device does.

    The function ignores the entries that are not correct, and continues with
    the other entries.

    :param entries: The entries, as dicts as in spec/vectors/rules-v1.json,
        with the bytes parsed. Each entry has ``kind``, ``body`` or
        ``envelope``, ``nonce`` and ``ciphertext``, and ``signature``. A
        released occurrence of a recurring rule also has ``queued``.
    :returns: For each entry, "accept" or the error code that rejects it.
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
    """Show that a control entry in the database does not obey the rules.

    A correct server does not keep such an entry. Thus, the data is damaged,
    or a person changed it.
    """


def replay(control_entries) -> State:
    """Calculate the state after a sequence of control entries.

    An entry that is not correct stops the procedure, as on devices. If the
    server ignores the entry, all the subsequent entries get the error
    ``prev_mismatch``. Also, the checks of the server then count the members
    that the entry removed as members again.

    :param control_entries: The entries, as (seq, body, signature) tuples.
    :returns: The state after the last entry.
    :raises Damaged: If an entry is not correct.
    """
    state = State()
    for seq, body, signature in control_entries:
        try:
            state = apply_control(state, body, signature, seq)
        except (Invalid, wire.WireError) as err:
            log.error(
                "the control entry at seq %s in the database is not correct: %s",
                seq,
                err,
            )
            raise Damaged(f"control entry {seq} is invalid") from err
    return state
