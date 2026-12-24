"""Sign-up, sign-in and the account's locked key material (protocol.md, Signing
up and signing in)."""

import hmac
import os
import re
import time
import uuid

from django.conf import settings
from django.contrib.auth import login, logout, update_session_auth_hash
from django.contrib.auth.hashers import make_password
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.utils import timezone
from django.views.decorators.csrf import ensure_csrf_cookie

from ironbank import instance_secrets, wire
from ironbank.http import (
    ApiError,
    api,
    client_ip,
    count_attempt,
    field,
    key32,
    rate_limit,
    too_many,
)
from workspaces import log as wslog
from workspaces.models import Membership

from .models import Device, Pairing, ServerSettings, SigninReset, User

USERNAME = re.compile(r"^[a-z0-9][a-z0-9_.-]{2,39}$")
# protocol.md: Argon2id, 64 MiB and 3 passes
MIN_OPSLIMIT, MIN_MEMLIMIT = 3, 64 * 1024 * 1024
DEFAULT_KDF = {"opslimit": MIN_OPSLIMIT, "memlimit": MIN_MEMLIMIT}


def _username(data) -> str:
    name = field(data, "username").strip().lower()
    if not USERNAME.match(name):
        raise ApiError(
            400,
            "bad_username",
            "3 to 40 characters: letters, digits, '.', '_' or '-', "
            "starting with a letter or digit.",
        )
    return name


def _device(data) -> dict:
    d = field(data, "device", dict)
    name = field(d, "name").strip()
    if not 0 < len(name) <= 60:
        raise ApiError(
            400,
            "bad_field",
            "device name must be 1 to 60 characters",
            field="device.name",
        )
    return {
        "id": field(d, "id", uuid.UUID),
        "sign_pk": key32(d, "sign_pk"),
        "exchange_pk": key32(d, "exchange_pk"),
        "name": name,
    }


def _kdf(data) -> tuple[bytes, int, int]:
    kdf = field(data, "kdf", dict)
    salt_bytes, opslimit, memlimit = (
        field(kdf, "salt", bytes),
        field(kdf, "opslimit", int),
        field(kdf, "memlimit", int),
    )
    if len(salt_bytes) != 16 or opslimit < MIN_OPSLIMIT or memlimit < MIN_MEMLIMIT:
        raise ApiError(
            400,
            "weak_kdf",
            "Argon2id needs a 16-byte salt, at least 3 passes and 64 MiB.",
        )
    return salt_bytes, opslimit, memlimit


def _password_hash(data) -> str:
    """The stored hash of auth_key. Slow on purpose, so it's made before taking
    the database's write lock."""
    return make_password(wire.b64e(key32(data, "auth_key")))


def _set_password(user: User, data, umk_by_password: bytes | None, hashed: str):
    user.kdf_salt, user.kdf_opslimit, user.kdf_memlimit = _kdf(data)
    user.password = hashed
    user.umk_by_password, user.has_password = umk_by_password, True


def _device_for(user: User, device: dict) -> Device:
    """This device's row for signing in: an existing one of the user's, or a
    new one."""
    existing = Device.objects.filter(id=device["id"]).first()
    if existing and existing.user_id != user.id:
        raise ApiError(409, "conflict", "That device id is taken.")
    if existing and existing.revoked_at:
        raise ApiError(
            403,
            "device_revoked",
            "This device was signed out. Its saved copy is wiped; sign in again.",
        )
    return existing or Device.objects.create(user=user, **device)


def _sign_in(request, user: User, device: Device):
    login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    request.session["device_id"] = str(device.id)
    request.session["reauth_at"] = time.time()


def _account(user: User) -> dict:
    return {
        "user_id": str(user.id),
        "username": user.username,
        "has_password": user.has_password,
        "kdf": {
            "salt": wire.b64e(bytes(user.kdf_salt)),
            "opslimit": user.kdf_opslimit,
            "memlimit": user.kdf_memlimit,
        },
        "identity_pk": wire.b64e(bytes(user.identity_pk)),
        "exchange_pk": wire.b64e(bytes(user.exchange_pk)),
        "notify_pk": wire.b64e(bytes(user.notify_pk)),
        "private_bundle": wire.b64e(bytes(user.private_bundle)),
        "umk_by_password": wire.b64e(bytes(user.umk_by_password))
        if user.umk_by_password
        else None,
        # Locked by a 160-bit code, so any signed-in device may have it: it's
        # how a user with no device unlocks.
        "umk_by_recovery": wire.b64e(bytes(user.umk_by_recovery)),
        "workspaces": [
            {
                "id": str(m.workspace_id),
                "kind": m.workspace.kind,
                "role": m.role,
                "last_seq": m.workspace.last_seq,
            }
            for m in Membership.objects.filter(user=user, active=True)
            .select_related("workspace")
            .order_by("workspace__created_at")
        ],
        # Households you've left or were removed from, and when (build.md, Your
        # Home head): yours alone to know.
        "left": [
            {
                "id": str(m.workspace_id),
                "at": m.left_at.isoformat(),
                "removed": m.removed,
            }
            for m in Membership.objects.filter(user=user, active=False)
            if m.left_at
        ],
        # For the other devices' notifications (the app fetches this on every
        # sync).
        "waiting_devices": [
            {
                "id": str(p.device_id),
                "pairing": str(p.id),
                "name": p.device.name,
                "since": p.created_at.isoformat(),
            }
            for p in Pairing.waiting(user).select_related("device")
        ],
    }


@ensure_csrf_cookie
@api(auth=False)
def setup(request):
    """What the sign-in screen needs to know. Also sets the CSRF cookie the app
    sends back on writes."""
    first = not User.objects.exists()
    return {
        "first_account": first,
        "signups_open": first or ServerSettings.signups_open(),
        "landing": settings.LANDING_PAGE,
        "console": settings.SQL_CONSOLE,
    }


@api(methods=("POST",), auth=False)
def salt(request):
    """The user's Argon2id settings. Unknown usernames get made-up ones that
    look the same and never change."""
    username = _username(request.data)
    rate_limit("salt-ip", client_ip(request), limit=60, window_seconds=60)
    user = (
        User.objects.filter(username=username)
        .only("kdf_salt", "kdf_opslimit", "kdf_memlimit")
        .first()
    )
    # A one-time challenge, for a device this account already has to sign at
    # sign-in (review A.13); for any username alike.
    challenge = os.urandom(32)
    cache.set(f"signin-challenge:{challenge.hex()}", username, SIGNIN_CHALLENGE_SECONDS)
    if user:
        kdf = {
            "salt": wire.b64e(bytes(user.kdf_salt)),
            "opslimit": user.kdf_opslimit,
            "memlimit": user.kdf_memlimit,
        }
        return {**kdf, "challenge": wire.b64e(challenge)}
    made_up = hmac.digest(
        instance_secrets.salt_key(settings.DATA_DIR), username.encode(), "sha256"
    )[:16]
    return {
        "salt": wire.b64e(made_up),
        **DEFAULT_KDF,
        "challenge": wire.b64e(challenge),
    }


@api(methods=("POST",), auth=False)
def signup(request):
    d = request.data
    rate_limit("signup-ip", client_ip(request), limit=10, window_seconds=3600)
    # checked again under the lock; this one is cheap
    if User.objects.exists() and not ServerSettings.signups_open():
        raise ApiError(
            403,
            "signups_closed",
            "Sign-up is closed on this server. Ask its admin to open it.",
        )
    username = _username(d)
    _kdf(d)  # refuse weak settings before the slow hash
    hashed = _password_hash(d)
    device = _device(d)
    personal = field(d, "personal_workspace", dict)
    ws_id = field(personal, "id", uuid.UUID)
    entries = [wslog.incoming(e) for e in field(personal, "entries", list)]
    wrapped = field(personal, "wrapped_key", bytes)

    with transaction.atomic():
        first = not User.objects.exists()
        if not first and not ServerSettings.signups_open():
            raise ApiError(
                403,
                "signups_closed",
                "Sign-up is closed on this server. Ask its admin to open it.",
            )
        # told only after the slow hash, 10 an hour (review B.1.3)
        if User.objects.filter(username=username).exists():
            raise ApiError(409, "username_taken", "That username is taken.")
        user = User(
            id=field(d, "user_id", uuid.UUID),
            username=username,
            identity_pk=key32(d, "identity_pk"),
            exchange_pk=key32(d, "exchange_pk"),
            notify_pk=key32(d, "notify_pk"),
            private_bundle=field(d, "private_bundle", bytes),
            umk_by_recovery=field(d, "umk_by_recovery", bytes),
        )
        _set_password(user, d, field(d, "umk_by_password", bytes), hashed)
        try:
            user.save()
            dev = Device.objects.create(user=user, **device)
        except IntegrityError as e:
            raise ApiError(
                409, "conflict", "That device or username is already registered."
            ) from e
        try:
            _check_personal_entries(user, dev, entries)
        except wire.WireError as e:
            raise ApiError(
                400,
                "bad_personal_workspace",
                "The personal workspace's entries are malformed.",
            ) from e
        try:
            # Signing up: the password was just given.
            wslog.append(
                ws_id,
                entries,
                [(0, user.id, wrapped)],
                create="personal",
                requester=user.id,
                reauthed=True,
            )
        except wslog.Rejected as e:
            raise e.api_error() from e
    _sign_in(request, user, dev)
    return _account(user)


def _check_personal_entries(user: User, device: Device, entries):
    """A new personal workspace starts with exactly: create (by this user, with
    their keys), then this device."""
    if (
        len(entries) != 2
        or entries[0].kind != "control"
        or entries[1].kind != "control"
    ):
        raise ApiError(
            400,
            "bad_personal_workspace",
            "Expected a create entry followed by this device's entry.",
        )
    create, dev = wire.decode(entries[0].body), wire.decode(entries[1].body)
    if (
        create.get("type"),
        create.get("signer"),
        create.get("identity_pk"),
        create.get("exchange_pk"),
    ) != (
        "create",
        user.id.bytes,
        bytes(user.identity_pk),
        bytes(user.exchange_pk),
    ):
        raise ApiError(
            400,
            "bad_personal_workspace",
            "The create entry must be signed with this account's keys.",
        )
    if (
        dev.get("type"),
        dev.get("device_id"),
        dev.get("sign_pk"),
        dev.get("exchange_pk"),
    ) != (
        "device",
        device.id.bytes,
        bytes(device.sign_pk),
        bytes(device.exchange_pk),
    ):
        raise ApiError(
            400, "bad_personal_workspace", "The device entry must describe this device."
        )


SIGNIN_USER_LIMIT = 100  # wrong passwords per username an hour
SIGNIN_CHALLENGE_SECONDS = 600


def _proven(d, username: str, user: User, device_id: uuid.UUID) -> bool:
    """A current device of this account that signed the salt call's challenge
    with its key (review A.13). A device ID alone proves nothing: it's in every
    household log the device is in."""
    proof = d.get("device_proof")
    if not isinstance(proof, dict):
        return False
    try:
        challenge, signature = (
            wire.b64d(proof.get("challenge", "")),
            wire.b64d(proof.get("signature", "")),
        )
    except wire.WireError:
        return False
    if cache.get(f"signin-challenge:{challenge.hex()}") != username:
        return False
    cache.delete(f"signin-challenge:{challenge.hex()}")  # once only
    row = Device.objects.filter(
        id=device_id, user=user, revoked_at__isnull=True
    ).first()
    signed = wire.signin_device_signing_input(challenge, device_id.bytes, username)
    return bool(row) and wire.verify(bytes(row.sign_pk), signed, signature)


@api(methods=("POST",), auth=False)
def signin(request):
    d = request.data
    username = _username(d)
    ip = client_ip(request)
    rate_limit("signin-ip", ip, limit=30, window_seconds=900)
    # Per username and address, so nobody can lock someone else out; the looser
    # per-username limit still slows guessing spread across addresses.
    rate_limit("signin-user-ip", f"{username}|{ip}", limit=10, window_seconds=900)
    auth_key = key32(d, "auth_key")
    user = User.objects.filter(username=username).first()
    # The per-username limit counts wrong passwords only, and devices this
    # account already has get past it, so guessing from elsewhere can't keep
    # its owner out (review B.1.3).
    device = _device(d)
    known = bool(user) and _proven(d, username, user, device["id"])
    if not known:
        too_many("signin-user", username, SIGNIN_USER_LIMIT)
    if user and user.has_password:
        ok = user.check_password(wire.b64e(auth_key))
    else:
        # same hashing cost, so timing doesn't reveal which usernames exist
        User().set_password(wire.b64e(auth_key))
        ok = False
    if not (user and ok):
        count_attempt("signin-user", username, 3600)
        raise ApiError(
            401, "wrong_credentials", "That username and password don't match."
        )
    _sign_in(request, user, _device_for(user, device))
    return _account(user)


@api(methods=("POST",))
def signout(request):
    logout(request)
    return {"ok": True}


@api(methods=("POST",))
def reauth(request):
    """Confirm the password again before a sensitive action (protocol.md,
    D6)."""
    rate_limit("reauth-user", str(request.user.id), limit=10, window_seconds=900)
    if not request.user.has_password or not request.user.check_password(
        wire.b64e(key32(request.data, "auth_key"))
    ):
        raise ApiError(401, "wrong_credentials", "That password isn't right.")
    request.session["reauth_at"] = time.time()
    return {"ok": True}


def recently_reauthed(request) -> bool:
    return (
        time.time() - request.session.get("reauth_at", 0)
        <= settings.REAUTH_WINDOW_SECONDS
    )


def require_recent_reauth(request):
    if not recently_reauthed(request):
        raise ApiError(403, "reauth_required", "Confirm your password first.")


@api()
def me(request):
    return _account(request.user)


@api(methods=("POST",), auth=False)
def reset_signin(request):
    """Use a one-time link from the admin: set a new password and sign in.

    The new password can't unlock data yet (the server never had the old key);
    the app asks for a device approval or the recovery code, then re-locks the
    master key with the new password via `password`.
    """
    d = request.data
    rate_limit("reset-ip", client_ip(request), limit=10, window_seconds=900)
    token_hash = SigninReset.digest(field(d, "token"))
    device = _device(d)
    hashed = _password_hash(d)
    with transaction.atomic():
        reset = (
            SigninReset.objects.select_related("user")
            .filter(
                token_hash=token_hash,
                used_at__isnull=True,
                expires_at__gt=timezone.now(),
            )
            .first()
        )
        if not reset:
            raise ApiError(
                400,
                "bad_link",
                "This link has expired or was already used. "
                "Ask the server admin for a new one.",
            )
        user = reset.user
        _set_password(user, d, None, hashed)
        user.save()
        reset.used_at = timezone.now()
        reset.save(update_fields=["used_at"])
        dev = _device_for(user, device)
    _sign_in(request, user, dev)
    return _account(user)


@api(methods=("POST",))
def password(request):
    """Set a new password, with the master key re-locked by the new password
    key. Needs a recent re-authentication."""
    require_recent_reauth(request)
    user = request.user
    _set_password(
        user,
        request.data,
        field(request.data, "umk_by_password", bytes),
        _password_hash(request.data),
    )
    user.save()
    # keep this device signed in; other sessions end
    update_session_auth_hash(request, user)
    request.session["reauth_at"] = time.time()
    return _account(user)


@api(methods=("POST",))
def recovery(request):
    """Replace the recovery code: the master key's recovery copy and the key
    bundle (which holds the code), together (D6)."""
    require_recent_reauth(request)
    request.user.umk_by_recovery = field(request.data, "umk_by_recovery", bytes)
    request.user.private_bundle = field(request.data, "private_bundle", bytes)
    request.user.save(update_fields=["umk_by_recovery", "private_bundle"])
    return {"ok": True}


@api(methods=("POST",))
def replace_keys(request):
    """After a lost or stolen device (D7): the account's new public keys and
    newly locked key material.

    The app also posts a signed replace-keys entry in every workspace; this
    updates the account's own copy.
    """
    require_recent_reauth(request)
    d, user = request.data, request.user
    user.identity_pk, user.exchange_pk, user.notify_pk = (
        key32(d, "identity_pk"),
        key32(d, "exchange_pk"),
        key32(d, "notify_pk"),
    )
    user.private_bundle = field(d, "private_bundle", bytes)
    user.umk_by_recovery = field(d, "umk_by_recovery", bytes)
    user.umk_by_password = field(
        d, "umk_by_password", bytes, required=user.has_password
    )
    user.save()
    return _account(user)
