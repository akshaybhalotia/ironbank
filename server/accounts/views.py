"""Give the views for sign-up, sign-in and the locked keys of the account.

See protocol.md, "Signing up and signing in".
"""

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

from tallybound import instance_secrets, wire
from tallybound.http import (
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
# The minimum values from protocol.md: Argon2id, 256 MiB and 3 passes.
MIN_OPSLIMIT, MIN_MEMLIMIT = 3, 256 * 1024 * 1024
DEFAULT_KDF = {"opslimit": MIN_OPSLIMIT, "memlimit": MIN_MEMLIMIT}


def _username(data) -> str:
    """Get the username from a body, in lowercase.

    :param data: The body of the request.
    :returns: The username.
    :raises ApiError: If the username does not agree with the rules.
    """
    name = field(data, "username").strip().lower()
    if not USERNAME.match(name):
        raise ApiError(
            400,
            "bad_username",
            "Use 3 to 40 characters: letters, digits, '.', '_' or '-'. "
            "Start with a letter or a digit.",
        )
    return name


def _device(data) -> dict:
    """Get the data of the device from a body.

    :param data: The body of the request.
    :returns: The ID, the keys and the name of the device.
    :raises ApiError: If the name of the device is empty or too long.
    """
    d = field(data, "device", dict)
    name = field(d, "name").strip()
    if not 0 < len(name) <= 60:
        raise ApiError(
            400,
            "bad_field",
            "the device name must have 1 to 60 characters",
            field="device.name",
        )
    return {
        "id": field(d, "id", uuid.UUID),
        "sign_pk": key32(d, "sign_pk"),
        "exchange_pk": key32(d, "exchange_pk"),
        "name": name,
    }


def _kdf(data) -> tuple[bytes, int, int]:
    """Get the Argon2id settings from a body.

    :param data: The body of the request.
    :returns: The salt, the number of passes and the memory limit.
    :raises ApiError: If a setting is missing or bad, or if the salt is not
        16 bytes. Also if the passes or the memory limit is less than the
        minimum.
    """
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
            "Argon2id must have a 16-byte salt, a minimum of 3 passes and 256 MiB.",
        )
    return salt_bytes, opslimit, memlimit


def _password_hash(data) -> str:
    """Calculate the hash of ``auth_key`` that the server keeps.

    The hash must be slow. Thus, the function runs before the transaction gets
    the write lock of the database.

    :param data: The body of the request.
    :returns: The hash.
    """
    return make_password(wire.b64e(key32(data, "auth_key")))


def _set_password(user: User, data, umk_by_password: bytes | None, hashed: str):
    """Set a new password on a user, but do not write the user to the database.

    :param user: The user.
    :param data: The body of the request, with the Argon2id settings.
    :param umk_by_password: The master key, locked by the new password key, or
        None.
    :param hashed: The hash from ``_password_hash``.
    """
    user.kdf_salt, user.kdf_opslimit, user.kdf_memlimit = _kdf(data)
    user.password = hashed
    user.umk_by_password, user.has_password = umk_by_password, True


def _device_for(user: User, device: dict) -> Device:
    """Find or make the row of a device for the sign-in.

    :param user: The user that signs in.
    :param device: The data of the device, from ``_device``.
    :returns: The row of the user for this device, or a new row.
    :raises ApiError: If a different user has the device ID, or if the device
        is revoked.
    """
    existing = Device.objects.filter(id=device["id"]).first()
    if existing and existing.user_id != user.id:
        raise ApiError(409, "conflict", "A different user has a device with that id.")
    if existing and existing.revoked_at:
        raise ApiError(
            403,
            "device_revoked",
            "This device is signed out, and the app erases its saved copy. "
            "Sign in again.",
        )
    return existing or Device.objects.create(user=user, **device)


def _sign_in(request, user: User, device: Device):
    """Sign in a user on a device, and start the session.

    A sign-in with a password or a passkey is also a check of the user. Thus
    the session records the time of the check.

    :param request: The HTTP request.
    :param user: The user.
    :param device: The device.
    """
    login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    request.session["device_id"] = str(device.id)
    request.session["reauth_at"] = time.time()


def _account(user: User) -> dict:
    """Make the data of an account that the app gets.

    :param user: The user.
    :returns: The keys, the locked keys, the workspaces, the households that
        the user left, and the devices that wait for approval.
    """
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
        # A 160-bit code locks this copy, thus each signed-in device can have
        # it. A user with no device uses it to unlock the data.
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
        # The households that the user left or that removed the user, and the
        # time (build.md, "Your Home head"). Only this user gets this data.
        "left": [
            {
                "id": str(m.workspace_id),
                "at": m.left_at.isoformat(),
                "removed": m.removed,
            }
            for m in Membership.objects.filter(user=user, active=False)
            if m.left_at
        ],
        # The other devices use this list for their notifications. The app
        # gets the list at each sync.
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
    """Give the data that the sign-in screen must have.

    This view also sets the CSRF cookie. The app sends the cookie back when it
    writes.

    :param request: The HTTP request.
    :returns: If this is the first account, if sign-up is open, and the
        settings for the landing page and the console.
    """
    first = not User.objects.exists()
    return {
        "first_account": first,
        "signups_open": first or ServerSettings.signups_open(),
        "landing": settings.LANDING_PAGE,
        "console": settings.SQL_CONSOLE,
    }


@api(methods=("POST",), auth=False)
def salt(request):
    """Give the Argon2id settings of a user and a sign-in challenge.

    For a username that no account has, the view makes settings that look the
    same. These settings do not change.

    :param request: The HTTP request, with the username.
    :returns: The salt, the limits and the challenge.
    """
    username = _username(request.data)
    rate_limit("salt-ip", client_ip(request), limit=60, window_seconds=60)
    user = (
        User.objects.filter(username=username)
        .only("kdf_salt", "kdf_opslimit", "kdf_memlimit")
        .first()
    )
    # Make a challenge for one use. A device of this account signs it at
    # sign-in (review A.13). Each username gets a challenge, also a username
    # that no account has.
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
    """Make a new account, its first device and its personal workspace.

    :param request: The HTTP request, with the keys, the device and the first
        entries of the personal workspace.
    :returns: The account of the new user.
    :raises ApiError: If sign-up is closed, a different account has the
        username or the device, or the entries are not correct.
    """
    d = request.data
    rate_limit("signup-ip", client_ip(request), limit=10, window_seconds=3600)
    # The transaction does this check again. This first check is fast.
    if User.objects.exists() and not ServerSettings.signups_open():
        raise ApiError(
            403,
            "signups_closed",
            "Sign-up is closed on this server. Tell the person who operates "
            "the server to open sign-up.",
        )
    username = _username(d)
    # Find weak settings before the slow hash.
    _kdf(d)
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
                "Sign-up is closed on this server. Tell the person who operates "
                "the server to open sign-up.",
            )
        # The view tells that a different account has the username only after
        # the slow hash.
        # The limit is 10 requests in one hour (review B.1.3).
        if User.objects.filter(username=username).exists():
            raise ApiError(409, "username_taken", "A different user has that username.")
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
                409, "conflict", "A different user has that device or username."
            ) from e
        try:
            _check_personal_entries(user, dev, entries)
        except wire.WireError as e:
            raise ApiError(
                400,
                "bad_personal_workspace",
                "The entries of the personal workspace are not correct.",
            ) from e
        try:
            # At sign-up, the user gave the password a short time before.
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
    """Do a check of the first entries of a new personal workspace.

    The workspace must start with these two entries only:

    - a ``create`` entry, which this user signs with the keys of the user.
    - the entry of this device.

    :param user: The new user.
    :param device: The first device of the user.
    :param entries: The entries from the request.
    :raises ApiError: If the entries are not these two entries.
    """
    if (
        len(entries) != 2
        or entries[0].kind != "control"
        or entries[1].kind != "control"
    ):
        raise ApiError(
            400,
            "bad_personal_workspace",
            "The first entry must be a create entry. The next entry must be "
            "the entry for this device.",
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
            "The keys of this account must sign the create entry.",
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
            400, "bad_personal_workspace", "The device entry must be for this device."
        )


# The maximum number of incorrect passwords for each username in one hour.
SIGNIN_USER_LIMIT = 100
SIGNIN_CHALLENGE_SECONDS = 600


def _proven(d, username: str, user: User, device_id: uuid.UUID) -> bool:
    """Find if a device of this account signed the challenge from ``salt``.

    The device must not be revoked, and it signs with its key (review A.13).
    A device ID is not sufficient as a proof. The ID is in the log of each
    household that has the device.

    :param d: The body of the request, with the proof.
    :param username: The username.
    :param user: The user of the username.
    :param device_id: The ID of the device.
    :returns: ``True`` if the challenge is for this username, the device is a
        device of the user that is not revoked, and the signature is correct.
    """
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
    # A challenge is for one use only.
    cache.delete(f"signin-challenge:{challenge.hex()}")
    row = Device.objects.filter(
        id=device_id, user=user, revoked_at__isnull=True
    ).first()
    signed = wire.signin_device_signing_input(challenge, device_id.bytes, username)
    return bool(row) and wire.verify(bytes(row.sign_pk), signed, signature)


@api(methods=("POST",), auth=False)
def signin(request):
    """Sign in with a username and password.

    :param request: The HTTP request, with the username, ``auth_key`` and the
        device.
    :returns: The account of the user.
    :raises ApiError: If the username and the password do not agree.
    """
    d = request.data
    username = _username(d)
    ip = client_ip(request)
    rate_limit("signin-ip", ip, limit=30, window_seconds=900)
    # This limit is for each username and IP address together. Thus, a person
    # cannot stop the sign-in of a different person. The limit for each
    # username is more than this limit, but it makes incorrect passwords from
    # many IP addresses slow.
    rate_limit("signin-user-ip", f"{username}|{ip}", limit=10, window_seconds=900)
    auth_key = key32(d, "auth_key")
    user = User.objects.filter(username=username).first()
    # The limit for each username counts only incorrect passwords. The devices
    # of this account do not have this limit. Thus, incorrect passwords from
    # other locations cannot stop the sign-in of the owner (review B.1.3).
    device = _device(d)
    known = bool(user) and _proven(d, username, user, device["id"])
    if not known:
        too_many("signin-user", username, SIGNIN_USER_LIMIT)
    if user and user.has_password:
        ok = user.check_password(wire.b64e(auth_key))
    else:
        # Calculate a hash that uses the same time. Thus, the time that the
        # server uses does not show which usernames have an account.
        User().set_password(wire.b64e(auth_key))
        ok = False
    if not (user and ok):
        count_attempt("signin-user", username, 3600)
        raise ApiError(
            401, "wrong_credentials", "The username or the password is not correct."
        )
    _sign_in(request, user, _device_for(user, device))
    return _account(user)


@api(methods=("POST",))
def signout(request):
    """Sign out the session.

    :param request: The HTTP request.
    :returns: ``{"ok": True}``.
    """
    logout(request)
    return {"ok": True}


@api(methods=("POST",))
def reauth(request):
    """Do the check of the password again before an important step.

    See protocol.md, D6.

    :param request: The HTTP request, with ``auth_key``.
    :returns: ``{"ok": True}``.
    :raises ApiError: If the user has no password, or the password is not
        correct.
    """
    rate_limit("reauth-user", str(request.user.id), limit=10, window_seconds=900)
    if not request.user.has_password or not request.user.check_password(
        wire.b64e(key32(request.data, "auth_key"))
    ):
        raise ApiError(401, "wrong_credentials", "That password is not correct.")
    request.session["reauth_at"] = time.time()
    return {"ok": True}


def recently_reauthed(request) -> bool:
    """Find if the user did a check a short time before, in this session.

    A sign-in, a password check and a passkey check each count.

    :param request: The HTTP request.
    :returns: ``True`` if the check is in ``REAUTH_WINDOW_SECONDS``.
    """
    return (
        time.time() - request.session.get("reauth_at", 0)
        <= settings.REAUTH_WINDOW_SECONDS
    )


def require_recent_reauth(request):
    """Stop the request if the session did not do a check a short time before.

    :param request: The HTTP request.
    :raises ApiError: If the time since the last check of the password or
        passkey is more than the limit.
    """
    if not recently_reauthed(request):
        raise ApiError(403, "reauth_required", "Type your password again first.")


@api()
def me(request):
    """Give the account of the user that is signed in.

    :param request: The HTTP request.
    :returns: The account of the user.
    """
    return _account(request.user)


@api(methods=("POST",), auth=False)
def reset_signin(request):
    """Use a link from the admin to set a new password and sign in.

    The link is for one use only. The new password cannot unlock data at this
    time, because the server did not have the key of the last password. Thus,
    the app must get a device approval or the recovery code. Then it locks the
    master key with the new password again, through ``password``.

    :param request: The HTTP request, with the token, the device and the new
        password.
    :returns: The account of the user.
    :raises ApiError: If the link expired, or a person used it before.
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
                "This link is out of date, or a person used it before. "
                "Get a new link from the person who operates the server.",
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
    """Set a new password, and lock the master key with the new password key.

    The user must do a check of the password or passkey a short time before.

    :param request: The HTTP request, with the new password and the locked
        master key.
    :returns: The account of the user.
    """
    require_recent_reauth(request)
    user = request.user
    _set_password(
        user,
        request.data,
        field(request.data, "umk_by_password", bytes),
        _password_hash(request.data),
    )
    user.save()
    # Keep this device signed in. The other sessions stop.
    update_session_auth_hash(request, user)
    request.session["reauth_at"] = time.time()
    return _account(user)


@api(methods=("POST",))
def recovery(request):
    """Replace the recovery code.

    The view replaces two items together (D6): the recovery copy of the
    master key, and the key bundle, which holds the code.

    :param request: The HTTP request, with the two new items.
    :returns: ``{"ok": True}``.
    """
    require_recent_reauth(request)
    request.user.umk_by_recovery = field(request.data, "umk_by_recovery", bytes)
    request.user.private_bundle = field(request.data, "private_bundle", bytes)
    request.user.save(update_fields=["umk_by_recovery", "private_bundle"])
    return {"ok": True}


@api(methods=("POST",))
def replace_keys(request):
    """Keep the new public keys and the new locked keys of the account.

    The app uses this view when a device of the user is missing (for example,
    a thief has it) (D7). The app also sends a signed replace-keys entry to
    each workspace. This view changes the copy that the account has.

    :param request: The HTTP request, with the new keys.
    :returns: The account of the user.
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
