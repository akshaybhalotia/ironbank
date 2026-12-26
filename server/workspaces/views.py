"""Give the API of the workspace logs.

A user can make a household, add entries, and read the entries with the
wrapped keys of that user. This file also holds the views for the members, the
queue, the invites, the snapshots and the stream of live changes.
"""

import uuid
from datetime import timedelta

from asgiref.sync import sync_to_async
from django.conf import settings
from django.contrib.auth import get_user
from django.db import IntegrityError, transaction
from django.http import Http404, HttpRequest, StreamingHttpResponse
from django.utils import timezone
from nacl import hashlib as nacl_hashlib

from accounts.devices import current_device
from accounts.models import Device
from accounts.views import recently_reauthed, require_recent_reauth
from push import alerts
from push.models import drop_alerts
from tallybound import live, wire
from tallybound.http import ApiError, api, error_response, field, from_ms

from . import log as wslog
from . import projection
from .models import (
    JoinRequest,
    LogEntry,
    Membership,
    QueuedChange,
    Snapshot,
    Workspace,
    WrappedKey,
)

# The maximum number of entries in one page of the log.
PAGE = 500


def _membership(request, workspace_id) -> Membership:
    """Find the active ``Membership`` of the signed-in user in a workspace.

    :param request: The request.
    :param workspace_id: The ID of the workspace.
    :returns: The ``Membership``, with its workspace.
    :raises ApiError: If the workspace is not there, or if the user is not an
        active member.
    """
    m = (
        Membership.objects.filter(
            workspace_id=workspace_id, user=request.user, active=True
        )
        .select_related("workspace")
        .first()
    )
    if not m:
        raise ApiError(
            404,
            "not_found",
            "tallybound cannot find this workspace, or you are not a member of it.",
        )
    return m


def _only_own(request, entries):
    """Make sure that the entries are from the signed-in user and this device.

    The entries are signed. But a request can send only the entries of the
    signed-in user, from this device. If not, a stolen phone can sign a
    certificate for a new device key. That key can then continue to work
    after the user revokes the missing phone (protocol.md, D7).

    :param request: The request.
    :param entries: The entries of the request.
    :raises ApiError: If an entry is bad, is not from the user, or is not from
        this device. Also if a ``device`` entry is not for this device.
    """
    me = request.user.id.bytes
    device = current_device(request)
    for i, e in enumerate(entries):
        try:
            body = wire.decode(e.body)
        except wire.WireError as err:
            raise ApiError(400, "entry_rejected", str(err), index=i) from err
        if body.get("signer" if e.kind == "control" else "author") != me:
            raise ApiError(
                400, "entry_rejected", "each entry must be from you", index=i
            )
        if e.kind == "change" and body.get("device_id") != device.id.bytes:
            raise ApiError(
                400, "entry_rejected", "each change must come from this device", index=i
            )
        if (
            e.kind == "control"
            and body.get("type") == "device"
            and (body.get("device_id"), body.get("sign_pk"), body.get("exchange_pk"))
            != (
                device.id.bytes,
                bytes(device.sign_pk),
                bytes(device.exchange_pk),
            )
        ):
            raise ApiError(
                400,
                "entry_rejected",
                "a device can sign a certificate only for that device",
                index=i,
            )


def _entry_json(kind, signature, body, nonce=None, ciphertext=None) -> dict:
    """Make the JSON of an entry, as devices read it.

    The bytes are in base64url. The body of a change has the name
    ``envelope``.

    :param kind: The type of entry, ``control`` or ``change``.
    :param signature: The signature.
    :param body: The body of a control entry, or the envelope of a change.
    :param nonce: The nonce of a change.
    :param ciphertext: The ciphertext of a change.
    :returns: The entry, as a JSON object.
    """
    e = {"kind": kind, "signature": wire.b64e(bytes(signature))}
    if kind == LogEntry.CONTROL:
        e["body"] = wire.b64e(bytes(body))
    else:
        # A change always has a nonce and a ciphertext.
        e.update(
            envelope=wire.b64e(bytes(body)),
            nonce=wire.b64e(bytes(nonce)),  # ty: ignore[invalid-argument-type]
            ciphertext=wire.b64e(bytes(ciphertext)),  # ty: ignore[invalid-argument-type]
        )
    return e


def _wrapped(data):
    """Read the wrapped keys of a request.

    :param data: The JSON body of the request.
    :returns: The keys, as (epoch, user ID, sealed key) tuples. An empty list
        if the request has no keys.
    """
    return [
        (
            field(w, "epoch", int),
            field(w, "user_id", uuid.UUID),
            field(w, "sealed", bytes),
        )
        for w in field(data, "wrapped_keys", list, required=False, default=[])
    ]


@api(methods=("POST",))
def create_household(request):
    """Make a household workspace from its first entries.

    :param request: The request. Its JSON body has the ID of the workspace, the
        entries and the wrapped keys.
    :returns: The ID of the workspace and the ``seq`` of each entry.
    :raises ApiError: If a field is bad, if an entry is not from the user and
        this device, or if the server rejects an entry.
    """
    d = request.data
    ws_id = field(d, "id", uuid.UUID)
    entries = [wslog.incoming(e) for e in field(d, "entries", list)]
    _only_own(request, entries)
    try:
        seqs = wslog.append(
            ws_id,
            entries,
            _wrapped(d),
            create="household",
            requester=request.user.id,
            device=request.session.get("device_id"),
            # Only the user who sends it is a member of the new workspace.
            # The workspace has no data to keep safe at this time.
            reauthed=True,
        )
    except wslog.Rejected as e:
        raise e.api_error() from e
    return {"id": str(ws_id), "seqs": seqs}


@api(methods=("GET", "POST"))
def workspace_log(request, workspace_id):
    """Add entries to the log (POST), or read a page of the log (GET).

    GET reads the entries after ``after``, and the wrapped keys of the user.

    :param request: The request.
    :param workspace_id: The ID of the workspace.
    :returns: For POST, the ``seq`` of each entry. For GET, a page of entries,
        ``more`` if the log has more entries, and the keys of the user.
    :raises ApiError: If the user is not a member, or if a field is bad or
        ``entries`` is empty. Also if an entry is not from the user and this
        device, or if the server rejects an entry. Also if a D6 entry needs a
        check of the password or passkey (``reauth_required``).
    """
    _membership(request, workspace_id)
    if request.method == "POST":
        entries = [wslog.incoming(e) for e in field(request.data, "entries", list)]
        if not entries:
            raise ApiError(
                400, "missing_field", "the list of entries is empty", field="entries"
            )
        _only_own(request, entries)
        try:
            seqs = wslog.append(
                workspace_id,
                entries,
                _wrapped(request.data),
                requester=request.user.id,
                device=request.session.get("device_id"),
                reauthed=recently_reauthed(request),
            )
        except wslog.ReauthRequired:
            require_recent_reauth(request)  # This raises ``reauth_required``.
            raise
        except wslog.Rejected as e:
            raise e.api_error() from e
        return {"seqs": seqs}
    try:
        after = int(request.GET.get("after", "0"))
    except ValueError as e:
        raise ApiError(400, "bad_field", "after must be a number", field="after") from e
    kind = request.GET.get("kind")
    if kind not in (None, LogEntry.CONTROL):
        raise ApiError(400, "bad_field", "kind must be control", field="kind")
    # ``kind=control`` gives only the control entries. A device uses them to
    # check a snapshot before it uses the snapshot (step 7, 5a).
    found = LogEntry.objects.filter(
        workspace_id=workspace_id, seq__gt=after, **({"kind": kind} if kind else {})
    )
    rows = list(found.order_by("seq")[: PAGE + 1])
    more = len(rows) > PAGE
    rows = rows[:PAGE]
    # Read the keys of the user after the entries. A rotation in this page
    # keeps its keys with it. Thus, all the keys for this page are here.
    keys = WrappedKey.objects.filter(
        workspace_id=workspace_id, user=request.user
    ).order_by("epoch")
    out = [
        {
            "seq": r.seq,
            **_entry_json(r.kind, r.signature, r.body, r.nonce, r.ciphertext),
        }
        for r in rows
    ]
    return {
        "entries": out,
        "more": more,
        "keys": [
            {"epoch": k.epoch, "sealed": wire.b64e(bytes(k.sealed))} for k in keys
        ],
    }


@api()
def members(request, workspace_id):
    """Give the usernames of the active members.

    Devices show these names only as an alternative, with a label. The display
    names of the members are signed data (protocol.md, "Roles and scopes").
    But the server can change these usernames.

    :param request: The request.
    :param workspace_id: The ID of the workspace.
    :returns: The user ID and the username of each active member.
    """
    _membership(request, workspace_id)
    rows = (
        Membership.objects.filter(workspace_id=workspace_id, active=True)
        .select_related("user")
        .order_by("id")
    )
    return {
        "members": [
            {"user_id": str(m.user_id), "username": m.user.username} for m in rows
        ]
    }


# --- recurring entries released by the server
#     ------------------------------------------------------------


# Devices put changes in the queue for the next 60 days (protocol.md). This
# limit only stops values that are clearly incorrect.
MAX_QUEUE_AHEAD = timedelta(days=366)


MAX_QUEUED = 1000  # For each member in each workspace (review A.10).


@api(methods=("POST",))
def queue(request, workspace_id):
    """Put the occurrences of a recurring rule in the queue.

    An occurrence is an entry that the rule makes, written before its day.

    Each change is fully signed and has no ``device_seq`` (protocol.md).

    :param request: The request. Its JSON body has the items, each with an
        entry and a ``release_at`` time.
    :param workspace_id: The ID of the workspace.
    :returns: The number of changes that the request put in the queue.
    :raises ApiError: If the server rejects an entry, or if a ``release_at``
        time is not between 1 day before now and 366 days after now. Also if
        the member has too many changes in the queue, or if the queue has one
        of the changes.
    """
    workspace = _membership(request, workspace_id).workspace
    # One time for the batch, not for each item.
    state = wslog.current_state(workspace)
    items = field(request.data, "items", list)
    rows = []
    for i, item in enumerate(items):
        e = wslog.incoming(field(item, "entry", dict))
        e.queued = True
        if e.kind != "change":
            raise ApiError(
                400, "entry_rejected", "you can put only changes in the queue", index=i
            )
        _only_own(request, [e])
        try:
            change = wslog.check_queued(workspace, state, e)
        except (projection.Invalid, wire.WireError) as err:
            raise wslog.Rejected(
                i, str(err), getattr(err, "code", "malformed")
            ).api_error() from err
        release_at = from_ms(field(item, "release_at", int))
        if (
            not timezone.now() - timedelta(days=1)
            < release_at
            < timezone.now() + MAX_QUEUE_AHEAD
        ):
            raise ApiError(
                400, "bad_field", "release_at must be in the next 12 months", index=i
            )
        rows.append(
            QueuedChange(
                workspace_id=workspace_id,
                change_id=uuid.UUID(bytes=change.change_id),
                author=uuid.UUID(bytes=change.author),
                device_id=uuid.UUID(bytes=change.device_id),
                envelope=e.body,
                nonce=e.nonce,
                ciphertext=e.ciphertext,
                signature=e.signature,
                release_at=release_at,
            )
        )
    try:
        with transaction.atomic():
            # Each member can have a maximum of ``MAX_QUEUED`` changes in the
            # queue of this workspace. Thus, one member cannot stop the
            # releases of all the other members (review A.10).
            waiting = QueuedChange.objects.filter(
                workspace_id=workspace_id, author=request.user.id
            ).count()
            if waiting + len(rows) > MAX_QUEUED:
                raise ApiError(
                    429,
                    "too_many_queued",
                    f"a maximum of {MAX_QUEUED} of your changes can wait in this queue",
                )
            QueuedChange.objects.bulk_create(rows)
    except IntegrityError as err:
        raise ApiError(409, "duplicate", "the queue has one of these changes") from err
    return {"queued": len(rows)}


@api(methods=("POST",))
def withdraw_queued(request, workspace_id):
    """Remove changes from the queue, for example after a user changes a rule.

    An author can remove the changes that the author wrote. An earner can
    remove the changes of any author (rotation, D5). The server removes only
    the changes that the request names.

    :param request: The request. Its JSON body has the IDs of the changes.
    :param workspace_id: The ID of the workspace.
    :returns: The number of changes that the server removed.
    """
    m = _membership(request, workspace_id)
    ids = [
        field({"id": x}, "id", uuid.UUID)
        for x in field(request.data, "change_ids", list)
    ]
    qs = QueuedChange.objects.filter(workspace_id=workspace_id, change_id__in=ids)
    if m.role != "earner":
        qs = qs.filter(author=request.user.id)
    with transaction.atomic():
        # The user who can remove a change also removes its notifications
        # (review A.24).
        drop_alerts(qs.values_list("change_id", flat=True))
        n, _ = qs.delete()
    return {"withdrawn": n}


@api()
def queued_list(request, workspace_id):
    """List the changes in the queue.

    A device uses the list to check the queue. Then it adds the changes that
    are missing for the next 60 days.

    :param request: The request.
    :param workspace_id: The ID of the workspace.
    :returns: The items in the queue, in the sequence of their release times.
    """
    _membership(request, workspace_id)
    # Read only the fields that a device checks, from each envelope. Do not
    # read the ciphertext or the signature, because the device does not read
    # them here (review C.4.1).
    rows = (
        QueuedChange.objects.filter(workspace_id=workspace_id)
        .order_by("release_at")
        .only("release_at", "envelope")
    )
    items = []
    for r in rows:
        env = wire.decode(bytes(r.envelope))
        items.append(
            {
                "release_at": int(r.release_at.timestamp() * 1000),
                "change_id": wire.b64e(env["change_id"]),
                "entity_type": env["entity_type"],
                "entity_id": wire.b64e(env["entity_id"]),
                "author": wire.b64e(env["author"]),
                "seen_seq": env["seen_seq"],
            }
        )
    return {"items": items}


# --- invites and join requests (protocol.md, "Inviting someone", D9)
#     ----------------------------------------

# The time that a join request can wait after the end of its invite.
JOIN_GRACE = timedelta(days=7)


def _open_invite(workspace_id, invite_id):
    """Find a workspace and one of its invites.

    :param workspace_id: The ID of the workspace.
    :param invite_id: The ID of the invite.
    :returns: The workspace and the invite.
    :raises ApiError: If the workspace or the invite is not there.
    """
    workspace = Workspace.objects.filter(id=workspace_id).first()
    if not workspace:
        raise ApiError(404, "not_found", "This invite link is not correct.")
    invite = wslog.current_state(workspace).invites.get(invite_id.bytes)
    if not invite:
        raise ApiError(404, "not_found", "This invite link is not correct.")
    return workspace, invite


@api()
def invite_chain(request, workspace_id, invite_id):
    """Give the control entries of a workspace to a person with an invite.

    The person checks them against the hash in the invite link, before they
    become a member.

    :param request: The request.
    :param workspace_id: The ID of the workspace.
    :param invite_id: The ID of the invite.
    :returns: The control entries, in sequence.
    :raises ApiError: If the workspace or the invite is not there, or if the
        invite was used or canceled.
    """
    workspace, invite = _open_invite(workspace_id, invite_id)
    if invite.used:
        raise ApiError(
            410,
            "invite_used",
            "A person used this invite, or an earner canceled it. "
            "Get a new invite from an earner.",
        )
    rows = workspace.entries.filter(kind=LogEntry.CONTROL).order_by("seq")
    return {
        "entries": [
            {"seq": r.seq, **_entry_json(r.kind, r.signature, r.body)} for r in rows
        ]
    }


@api(methods=("GET", "POST"))
def join_request(request, workspace_id, invite_id):
    """Send a join request (POST), or get its status (GET).

    With POST, the person with the invite sends a request to become a
    member. With GET, the person finds if the request waits, or if an earner
    let them in.

    :param request: The request.
    :param workspace_id: The ID of the workspace.
    :param invite_id: The ID of the invite.
    :returns: The status of the request. For GET, also the end of the time
        when an earner can let the person in.
    :raises ApiError: If the workspace or the invite is not there. For GET,
        if there is no request. For POST, if the invite is expired, used or
        canceled, or if the user is a member. Also if the proof is bad, or if
        the invite has a request.
    """
    if request.method == "GET":
        jr = JoinRequest.objects.filter(
            workspace_id=workspace_id, invite_id=invite_id, user=request.user
        ).first()
        if not jr:
            raise ApiError(404, "not_found", "There is no request for this invite.")
        return {
            "status": jr.status,
            "valid_until": int(jr.valid_until.timestamp() * 1000),
        }
    workspace, invite = _open_invite(workspace_id, invite_id)
    now = timezone.now()
    expires = from_ms(invite.expires)
    if invite.used or expires < now:
        raise ApiError(
            410,
            "invite_expired",
            "This invite is out of date, or a person used it, or an earner "
            "canceled it. Get a new invite from an earner.",
        )
    proof = field(request.data, "proof", bytes)
    user = request.user
    if Membership.objects.filter(workspace=workspace, user=user, active=True).exists():
        raise ApiError(409, "already_a_member", "You are a member of this workspace.")
    signed = wire.join_signing_input(
        workspace.id.bytes,
        invite_id.bytes,
        user.id.bytes,
        bytes(user.identity_pk),
        bytes(user.exchange_pk),
    )
    if not wire.verify(invite.invite_pk, signed, proof):
        # Only a person with the link can sign. Thus, no other person can use
        # the one request of the invite.
        raise ApiError(
            403,
            "bad_proof",
            "This request did not come from the invite link.",
            field="proof",
        )
    try:
        JoinRequest.objects.create(
            workspace=workspace,
            invite_id=invite_id,
            user=user,
            proof=proof,
            valid_until=expires + JOIN_GRACE,
        )
    except IntegrityError as err:
        raise ApiError(
            409, "already_requested", "A different person used this invite before."
        ) from err
    earners = Membership.objects.filter(
        workspace=workspace, active=True, role="earner"
    ).values_list("user_id", flat=True)
    # Tell the earners, but do not give the name of the person (protocol.md,
    # D9).
    alerts.after_commit("join-waiting", earners)
    return {"status": JoinRequest.WAITING}


@api()
def join_requests_waiting(request, workspace_id):
    """List the join requests that wait, for the devices of earners.

    Each request has the keys of the user and the proof. The device checks
    the proof against the invite.

    :param request: The request.
    :param workspace_id: The ID of the workspace.
    :returns: The requests that wait and are not expired, in the sequence
        that they came.
    :raises ApiError: If the user is not an earner.
    """
    m = _membership(request, workspace_id)
    if m.role != "earner":
        raise ApiError(403, "earners_only", "Only earners can approve a join request.")
    rows = (
        JoinRequest.objects.filter(
            workspace_id=workspace_id,
            status=JoinRequest.WAITING,
            valid_until__gt=timezone.now(),
        )
        .select_related("user")
        .order_by("created_at")
    )
    return {
        "requests": [
            {
                "invite_id": str(r.invite_id),
                "user_id": str(r.user_id),
                "username": r.user.username,
                "identity_pk": wire.b64e(bytes(r.user.identity_pk)),
                "exchange_pk": wire.b64e(bytes(r.user.exchange_pk)),
                "proof": wire.b64e(bytes(r.proof)),
            }
            for r in rows
        ]
    }


# --- snapshots ---------------------------------------------------------------

# The number of snapshots that the server keeps for each workspace.
KEEP_SNAPSHOTS = 3
# The maximum number of bytes in one snapshot file.
MAX_SNAPSHOT_BYTES = 200 * 1024 * 1024


def _snapshot_path(workspace_id, seq):
    """Find the path of a snapshot file.

    :param workspace_id: The ID of the workspace.
    :param seq: The ``seq`` of the snapshot.
    :returns: The path in the data folder.
    """
    return settings.DATA_DIR / "snapshots" / str(workspace_id) / f"{seq}.bin"


@api(methods=("GET", "POST"), json_body=False)
def snapshots(request, workspace_id):
    """Keep a snapshot (POST), or give the metadata of the last snapshot (GET).

    With POST, the body has only the encrypted file, and the headers have the
    metadata.

    :param request: The request.
    :param workspace_id: The ID of the workspace.
    :returns: For GET, the metadata of the last snapshot, or None. For POST,
        the ``seq`` of the snapshot.
    :raises ApiError: If a header is missing or bad, or if the device or the
        user cannot send snapshots. Also if the file is not correct.
    """
    m = _membership(request, workspace_id)
    if request.method == "GET":
        s = Snapshot.objects.filter(workspace_id=workspace_id).order_by("-seq").first()
        if not s:
            return {"snapshot": None}
        return {
            "snapshot": {
                "seq": s.seq,
                "epoch": s.epoch,
                "device_id": str(s.device_id),
                "size": s.size,
                "hash": wire.b64e(bytes(s.blob_hash)),
                "signature": wire.b64e(bytes(s.signature)),
                "made_at": int(s.created_at.timestamp() * 1000),
            }
        }
    try:
        seq, epoch = (
            int(request.headers["X-Tallybound-Seq"]),
            int(request.headers["X-Tallybound-Epoch"]),
        )
        device_id = uuid.UUID(request.headers["X-Tallybound-Device"])
        signature = wire.b64d(request.headers["X-Tallybound-Signature"])
    except (KeyError, ValueError, wire.WireError) as err:
        raise ApiError(
            400, "bad_snapshot", "the snapshot headers are missing or not correct"
        ) from err
    workspace = m.workspace
    state = wslog.current_state(workspace)
    cert = state.current_device(device_id.bytes, request.user.id.bytes)
    if not cert:
        raise ApiError(
            403,
            "unknown_device",
            "A snapshot must come from one of your active devices.",
        )
    # review A.14: since version 25, all roles record exports.
    if not state.writes(request.user.id.bytes):
        raise ApiError(
            403,
            "not_allowed",
            "Viewers keep no saved copy. Thus, they do not upload snapshots.",
        )
    if not 0 < seq <= workspace.last_seq or epoch != state.epoch:
        raise ApiError(
            400,
            "bad_snapshot",
            "seq must be in the Log, and epoch must be the latest epoch",
        )
    # Write the body to the disk in parts, and calculate the hash at the same
    # time. The body can be much more than the memory limit of Django.
    path = _snapshot_path(workspace.id, seq)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp, hasher, size = (
        path.with_suffix(f".{uuid.uuid4().hex}.tmp"),
        nacl_hashlib.blake2b(digest_size=32),
        0,
    )
    try:
        with tmp.open("wb") as f:
            while chunk := request.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_SNAPSHOT_BYTES:
                    raise ApiError(400, "bad_snapshot", "the snapshot is too large")
                hasher.update(chunk)
                f.write(chunk)
        if size == 0:
            raise ApiError(400, "bad_snapshot", "the snapshot is empty")
        blob_hash = hasher.digest()
        if not wire.verify(
            cert.sign_pk,
            wire.snapshot_signing_input(workspace.id.bytes, seq, epoch, blob_hash),
            signature,
        ):
            raise ApiError(400, "bad_snapshot", "the signature is not correct")
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)
    Snapshot.objects.update_or_create(
        workspace=workspace,
        seq=seq,
        defaults={
            "epoch": epoch,
            "device_id": device_id,
            "size": size,
            "blob_hash": blob_hash,
            "signature": signature,
        },
    )
    for old in Snapshot.objects.filter(workspace=workspace).order_by("-seq")[
        KEEP_SNAPSHOTS:
    ]:
        _snapshot_path(workspace.id, old.seq).unlink(missing_ok=True)
        old.delete()
    return {"seq": seq}


def snapshot_file(request, workspace_id, seq):
    """Send a snapshot file to a member of its workspace.

    :param request: The request.
    :param workspace_id: The ID of the workspace.
    :param seq: The ``seq`` of the snapshot.
    :returns: The file, as a stream.
    :raises Http404: If the user is not signed in or is not a member. Also if
        the snapshot is not there.
    """
    if not request.user.is_authenticated:
        raise Http404
    if not Membership.objects.filter(
        workspace_id=workspace_id, user=request.user, active=True
    ).exists():
        raise Http404
    path = _snapshot_path(workspace_id, seq)
    if (
        not Snapshot.objects.filter(workspace_id=workspace_id, seq=seq).exists()
        or not path.exists()
    ):
        raise Http404

    async def chunks():
        """Read the file in parts.

        :yields: The parts of the file, of 64 KiB each. The last part can be
            smaller.
        """
        # Use an async iterator. With ASGI, Django first reads all of a sync
        # iterator (as in ``FileResponse``) into memory.
        with path.open("rb") as f:
            while chunk := await sync_to_async(f.read)(64 * 1024):
                yield chunk

    response = StreamingHttpResponse(chunks(), content_type="application/octet-stream")
    response["Content-Length"] = str(path.stat().st_size)
    return response


# --- live updates ------------------------------------------------------------


async def stream(request):
    """Send a stream of events about new entries to a signed-in user.

    :param request: The request.
    :returns: The stream, or an error if the user is not signed in.
    """
    user = await request.auser()
    if not user.is_authenticated:
        return error_response(ApiError(401, "not_signed_in"))
    device_id, session_key = (
        await request.session.aget("device_id"),
        request.session.session_key,
    )

    @sync_to_async
    def still_allowed():
        """Find if the stream can continue.

        :returns: True if the same user is signed in, and the device is not
            revoked.
        """
        # The middleware checks each request, and a stream is one long
        # request. Thus, the server checks the stream again while it runs. The
        # server reads the session again. The user can sign out, the session
        # time can end, or a password change on a different device can stop
        # the session.
        fresh = HttpRequest()
        fresh.session = type(request.session)(session_key)
        now = get_user(fresh)
        return (
            now.is_authenticated
            and now.pk == user.pk
            and not Device.revoked(user, device_id)
        )

    response = StreamingHttpResponse(
        live.stream(user.id, still_allowed), content_type="text/event-stream"
    )
    response["Cache-Control"] = "no-cache"
    response["X-Accel-Buffering"] = "no"  # Tell proxies not to buffer the stream.
    return response
