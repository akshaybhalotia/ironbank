"""Workspace logs: create a household, append entries, read them back with your
wrapped keys."""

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
from ironbank import live, wire
from ironbank.http import ApiError, api, error_response, field, from_ms
from push import alerts
from push.models import drop_alerts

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

PAGE = 500


def _membership(request, workspace_id) -> Membership:
    m = (
        Membership.objects.filter(
            workspace_id=workspace_id, user=request.user, active=True
        )
        .select_related("workspace")
        .first()
    )
    if not m:
        raise ApiError(404, "not_found", "No such workspace, or you're not a member.")
    return m


def _only_own(request, entries):
    """Entries are signed, but each request may only carry the signed-in user's
    own entries, from this device: a key certified from a stolen phone would
    otherwise outlive reporting it lost (protocol.md, D7)."""
    me = request.user.id.bytes
    device = current_device(request)
    for i, e in enumerate(entries):
        try:
            body = wire.decode(e.body)
        except wire.WireError as err:
            raise ApiError(400, "entry_rejected", str(err), index=i) from err
        if body.get("signer" if e.kind == "control" else "author") != me:
            raise ApiError(400, "entry_rejected", "entries must be your own", index=i)
        if e.kind == "change" and body.get("device_id") != device.id.bytes:
            raise ApiError(
                400, "entry_rejected", "changes must come from this device", index=i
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
                400, "entry_rejected", "a device certifies only itself", index=i
            )


def _entry_json(kind, signature, body, nonce=None, ciphertext=None) -> dict:
    """An entry as devices read it: bytes in base64url, and a change's body
    named envelope."""
    e = {"kind": kind, "signature": wire.b64e(bytes(signature))}
    if kind == LogEntry.CONTROL:
        e["body"] = wire.b64e(bytes(body))
    else:
        e.update(
            envelope=wire.b64e(bytes(body)),
            nonce=wire.b64e(bytes(nonce)),
            ciphertext=wire.b64e(bytes(ciphertext)),
        )  # ty: ignore[invalid-argument-type]: changes always have both
    return e


def _wrapped(data):
    out = []
    for w in field(data, "wrapped_keys", list, required=False, default=[]):
        out.append(
            (
                field(w, "epoch", int),
                field(w, "user_id", uuid.UUID),
                field(w, "sealed", bytes),
            )
        )
    return out


@api(methods=("POST",))
def create_household(request):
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
            # a new workspace only its sender owns: nothing in it to protect
            # yet
            reauthed=True,
        )
    except wslog.Rejected as e:
        raise e.api_error() from e
    return {"id": str(ws_id), "seqs": seqs}


@api(methods=("GET", "POST"))
def workspace_log(request, workspace_id):
    _membership(request, workspace_id)
    if request.method == "POST":
        entries = [wslog.incoming(e) for e in field(request.data, "entries", list)]
        if not entries:
            raise ApiError(400, "missing_field", "entries is empty", field="entries")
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
            require_recent_reauth(request)  # raises reauth_required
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
    # kind=control: the control entries alone, for checking a snapshot before
    # using it (step 7, 5a).
    found = LogEntry.objects.filter(
        workspace_id=workspace_id, seq__gt=after, **({"kind": kind} if kind else {})
    )
    rows = list(found.order_by("seq")[: PAGE + 1])
    more = len(rows) > PAGE
    rows = rows[:PAGE]
    # The caller's keys, read after the entries: a rotation in this page stored
    # its keys with it, so they're all here.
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
    """Usernames of the current members. Devices show them only as a labelled
    fallback: members' own display names are signed content (protocol.md, Roles
    and scopes), and the server could relabel these."""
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


# devices queue 60 days ahead (protocol.md); this is only a sanity cap
MAX_QUEUE_AHEAD = timedelta(days=366)


MAX_QUEUED = 1000  # per member and workspace (review A.10)


@api(methods=("POST",))
def queue(request, workspace_id):
    """Queue occurrences of a recurring rule. Each is a fully signed change
    with no device_seq (protocol.md)."""
    workspace = _membership(request, workspace_id).workspace
    state = wslog.current_state(workspace)  # once for the batch, not per item
    items = field(request.data, "items", list)
    rows = []
    for i, item in enumerate(items):
        e = wslog.incoming(field(item, "entry", dict))
        e.queued = True
        if e.kind != "change":
            raise ApiError(400, "entry_rejected", "only changes can be queued", index=i)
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
                400, "bad_field", "release_at must be within the next year", index=i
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
            # At most MAX_QUEUED waiting per member here, so one member can't
            # crowd out everyone's releases (review A.10).
            waiting = QueuedChange.objects.filter(
                workspace_id=workspace_id, author=request.user.id
            ).count()
            if waiting + len(rows) > MAX_QUEUED:
                raise ApiError(
                    429,
                    "too_many_queued",
                    f"at most {MAX_QUEUED} changes can wait to be released here",
                )
            QueuedChange.objects.bulk_create(rows)
    except IntegrityError as err:
        raise ApiError(
            409, "duplicate", "one of these changes is already queued"
        ) from err
    return {"queued": len(rows)}


@api(methods=("POST",))
def withdraw_queued(request, workspace_id):
    """Withdraw queued occurrences, e.g. after editing a rule. Authors withdraw
    their own; earners any (rotation, D5)."""
    m = _membership(request, workspace_id)
    ids = [
        field({"id": x}, "id", uuid.UUID)
        for x in field(request.data, "change_ids", list)
    ]
    qs = QueuedChange.objects.filter(workspace_id=workspace_id, change_id__in=ids)
    if m.role != "earner":
        qs = qs.filter(author=request.user.id)
    with transaction.atomic():
        # whoever may withdraw it withdraws its alerts (review A.24)
        drop_alerts(qs.values_list("change_id", flat=True))
        n, _ = qs.delete()
    return {"withdrawn": n}


@api()
def queued_list(request, workspace_id):
    """What's queued, so a device can check and top up the next 60 days."""
    _membership(request, workspace_id)
    # What a device checks, from each envelope: no ciphertext or signature,
    # which it never reads here (review C.4.1).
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


# --- invites and join requests (protocol.md, Inviting someone; D9)
#     ----------------------------------------

JOIN_GRACE = timedelta(days=7)


def _open_invite(workspace_id, invite_id):
    workspace = Workspace.objects.filter(id=workspace_id).first()
    if not workspace:
        raise ApiError(404, "not_found", "This invite link isn't valid.")
    invite = wslog.current_state(workspace).invites.get(invite_id.bytes)
    if not invite:
        raise ApiError(404, "not_found", "This invite link isn't valid.")
    return workspace, invite


@api()
def invite_chain(request, workspace_id, invite_id):
    """The workspace's control entries, for an invitee to check against the
    hash in their link before joining."""
    workspace, invite = _open_invite(workspace_id, invite_id)
    if invite.used:
        raise ApiError(
            410, "invite_used", "This invite was used or cancelled. Ask for a new one."
        )
    rows = workspace.entries.filter(kind=LogEntry.CONTROL).order_by("seq")
    return {
        "entries": [
            {"seq": r.seq, **_entry_json(r.kind, r.signature, r.body)} for r in rows
        ]
    }


@api(methods=("GET", "POST"))
def join_request(request, workspace_id, invite_id):
    """POST: ask to join (the invitee). GET: is my request still waiting, or
    was I let in?"""
    if request.method == "GET":
        jr = JoinRequest.objects.filter(
            workspace_id=workspace_id, invite_id=invite_id, user=request.user
        ).first()
        if not jr:
            raise ApiError(404, "not_found", "No request for this invite.")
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
            "This invite has expired, was used or was cancelled. Ask for a new one.",
        )
    proof = field(request.data, "proof", bytes)
    user = request.user
    if Membership.objects.filter(workspace=workspace, user=user, active=True).exists():
        raise ApiError(
            409, "already_a_member", "You're already a member of this workspace."
        )
    signed = wire.join_signing_input(
        workspace.id.bytes,
        invite_id.bytes,
        user.id.bytes,
        bytes(user.identity_pk),
        bytes(user.exchange_pk),
    )
    if not wire.verify(invite.invite_pk, signed, proof):
        # Only the link's holder can sign, so nobody else can take the invite's
        # one request.
        raise ApiError(
            403,
            "bad_proof",
            "This request wasn't made with the invite link.",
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
            409, "already_requested", "Someone has already used this invite."
        ) from err
    earners = Membership.objects.filter(
        workspace=workspace, active=True, role="earner"
    ).values_list("user_id", flat=True)
    # tell the earners, without naming anyone (protocol.md, D9)
    alerts.after_commit("join-waiting", earners)
    return {"status": JoinRequest.WAITING}


@api()
def join_requests_waiting(request, workspace_id):
    """For earners' devices: requests to admit, with the keys and the proof
    they'll check against the invite."""
    m = _membership(request, workspace_id)
    if m.role != "earner":
        raise ApiError(403, "earners_only", "Only earners can let people in.")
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


# --- snapshots
# ------------------------------------------------------------------------------------------

KEEP_SNAPSHOTS = 3
MAX_SNAPSHOT_BYTES = 200 * 1024 * 1024


def _snapshot_path(workspace_id, seq):
    return settings.DATA_DIR / "snapshots" / str(workspace_id) / f"{seq}.bin"


@api(methods=("GET", "POST"), json_body=False)
def snapshots(request, workspace_id):
    """POST the encrypted file as the raw body, metadata in headers. GET
    returns the latest snapshot's metadata."""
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
            int(request.headers["X-Ironbank-Seq"]),
            int(request.headers["X-Ironbank-Epoch"]),
        )
        device_id = uuid.UUID(request.headers["X-Ironbank-Device"])
        signature = wire.b64d(request.headers["X-Ironbank-Signature"])
    except (KeyError, ValueError, wire.WireError) as err:
        raise ApiError(400, "bad_snapshot", "missing or bad snapshot headers") from err
    workspace = m.workspace
    state = wslog.current_state(workspace)
    cert = state.current_device(device_id.bytes, request.user.id.bytes)
    if not cert:
        raise ApiError(
            403, "unknown_device", "Snapshots come from one of your current devices."
        )
    # review A.14: every role records exports since version 25
    if not state.writes(request.user.id.bytes):
        raise ApiError(
            403,
            "not_allowed",
            "Viewers keep no saved copy, so they don't upload snapshots.",
        )
    if not 0 < seq <= workspace.last_seq or epoch != state.epoch:
        raise ApiError(400, "bad_snapshot", "seq must be in the log and epoch current")
    # Stream to disk while hashing; the body can be far bigger than Django's
    # in-memory limit.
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
                    raise ApiError(400, "bad_snapshot", "too large")
                hasher.update(chunk)
                f.write(chunk)
        if size == 0:
            raise ApiError(400, "bad_snapshot", "empty")
        blob_hash = hasher.digest()
        if not wire.verify(
            cert.sign_pk,
            wire.snapshot_signing_input(workspace.id.bytes, seq, epoch, blob_hash),
            signature,
        ):
            raise ApiError(400, "bad_snapshot", "bad signature")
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
        # An async iterator: under ASGI, Django reads a sync one
        # (FileResponse's) wholly into memory first.
        with path.open("rb") as f:
            while chunk := await sync_to_async(f.read)(64 * 1024):
                yield chunk

    response = StreamingHttpResponse(chunks(), content_type="application/octet-stream")
    response["Content-Length"] = str(path.stat().st_size)
    return response


# --- live updates
# ----------------------------------------------------------------------------------------


async def stream(request):
    user = await request.auser()
    if not user.is_authenticated:
        return error_response(ApiError(401, "not_signed_in"))
    device_id, session_key = (
        await request.session.aget("device_id"),
        request.session.session_key,
    )

    @sync_to_async
    def still_allowed():
        # The middleware checks every request, and a stream is one long
        # request: so it's checked again as it runs. The session is read
        # afresh: signed out, expired, or ended by a password change elsewhere.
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
    response["X-Accel-Buffering"] = "no"  # tell proxies not to buffer the stream
    return response
