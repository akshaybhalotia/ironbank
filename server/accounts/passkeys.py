"""Passkeys (WebAuthn, via py_webauthn): add, sign in, re-check before sensitive actions, remove the password.

A passkey signs you in but doesn't unlock data, so after a passkey sign-in on a new device the app asks for a
device approval or the recovery code (protocol.md, Signing up and signing in).
"""

import json
import time

from django.conf import settings
from django.contrib.auth import update_session_auth_hash
from django.db import IntegrityError
from django.utils import timezone
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.exceptions import InvalidAuthenticationResponse, InvalidRegistrationResponse
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from ironbank.http import ApiError, api, client_ip, field, rate_limit

from .models import Passkey
from .views import _account, _device, _sign_in, require_recent_reauth

CHALLENGE_TTL = 300


def _rp():
    return {"expected_rp_id": settings.IRONBANK_HOST, "expected_origin": settings.IRONBANK_ORIGIN}


def _remember(request, purpose: str, challenge: bytes):
    request.session[f"webauthn_{purpose}"] = {"c": bytes_to_base64url(challenge), "t": time.time()}


def _challenge(request, purpose: str) -> bytes:
    saved = request.session.pop(f"webauthn_{purpose}", None)
    if not saved or time.time() - saved["t"] > CHALLENGE_TTL:
        raise ApiError(400, "challenge_expired", "That took too long. Try again.")
    return base64url_to_bytes(saved["c"])


def _options(options) -> dict:
    return json.loads(options_to_json(options))


def _credential(request) -> dict:
    return field(request.data, "credential", dict)


def _use(passkey: Passkey, credential: dict, challenge: bytes):
    try:
        verified = verify_authentication_response(
            credential=credential,
            expected_challenge=challenge,
            credential_public_key=bytes(passkey.public_key),
            credential_current_sign_count=passkey.sign_count,
            require_user_verification=True,
            **_rp(),
        )
    except InvalidAuthenticationResponse as e:
        raise ApiError(401, "passkey_failed", "That passkey didn't work.") from e
    passkey.sign_count, passkey.last_used_at = verified.new_sign_count, timezone.now()
    passkey.save(update_fields=["sign_count", "last_used_at"])


def _find(credential: dict) -> Passkey:
    try:
        raw_id = base64url_to_bytes(field(credential, "rawId"))
    except ValueError as e:
        raise ApiError(400, "bad_field", "rawId must be base64url", field="rawId") from e
    passkey = Passkey.objects.filter(credential_id=raw_id).select_related("user").first()
    if not passkey:
        raise ApiError(401, "passkey_failed", "That passkey isn't registered here.")
    return passkey


# --- adding a passkey ---


@api(methods=("POST",))
def register_options(request):
    require_recent_reauth(request)
    existing = [PublicKeyCredentialDescriptor(id=bytes(p.credential_id)) for p in request.user.passkeys.all()]
    options = generate_registration_options(
        rp_id=settings.IRONBANK_HOST,
        rp_name="ironbank",
        user_id=request.user.id.bytes,
        user_name=request.user.username,
        exclude_credentials=existing,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED, user_verification=UserVerificationRequirement.REQUIRED
        ),
    )
    _remember(request, "register", options.challenge)
    return _options(options)


@api(methods=("POST",))
def register(request):
    require_recent_reauth(request)
    name = field(request.data, "name").strip()[:60] or "Passkey"
    try:
        verified = verify_registration_response(
            credential=_credential(request),
            expected_challenge=_challenge(request, "register"),
            require_user_verification=True,
            **_rp(),
        )
    except InvalidRegistrationResponse as e:
        raise ApiError(400, "passkey_failed", "Couldn't add that passkey.") from e
    try:
        Passkey.objects.create(
            user=request.user,
            credential_id=verified.credential_id,
            public_key=verified.credential_public_key,
            sign_count=verified.sign_count,
            name=name,
        )
    except IntegrityError as e:
        raise ApiError(409, "conflict", "That passkey is already registered.") from e
    return {"ok": True}


@api()
def passkeys(request):
    return {
        "passkeys": [
            {
                "id": p.id,
                "name": p.name,
                "created_at": p.created_at.isoformat(),
                "last_used_at": p.last_used_at.isoformat() if p.last_used_at else None,
            }
            for p in request.user.passkeys.order_by("created_at")
        ]
    }


@api(methods=("POST",))
def remove(request, passkey_id):
    require_recent_reauth(request)
    passkey = request.user.passkeys.filter(id=passkey_id).first()
    if not passkey:
        raise ApiError(404, "not_found", "No such passkey.")
    if not request.user.has_password and request.user.passkeys.count() == 1:
        raise ApiError(400, "last_sign_in_method", "Add a password or another passkey first, so you can still sign in.")
    passkey.delete()
    return {"ok": True}


# --- signing in, and re-checking ---


@api(methods=("POST",), auth=False)
def signin_options(request):
    rate_limit("passkey-ip", client_ip(request), limit=30, window_seconds=900)
    options = generate_authentication_options(
        rp_id=settings.IRONBANK_HOST, user_verification=UserVerificationRequirement.REQUIRED
    )
    _remember(request, "signin", options.challenge)
    return _options(options)


@api(methods=("POST",), auth=False)
def signin(request):
    rate_limit("passkey-ip", client_ip(request), limit=30, window_seconds=900)
    challenge = _challenge(request, "signin")
    credential = _credential(request)
    passkey = _find(credential)
    _use(passkey, credential, challenge)
    device = _device(request.data)
    from .models import Device

    existing = Device.objects.filter(id=device["id"]).first()
    if existing and (existing.user_id != passkey.user_id or existing.revoked_at):
        raise ApiError(409, "conflict", "That device id is taken.")
    dev = existing or Device.objects.create(user=passkey.user, **device)
    _sign_in(request, passkey.user, dev)
    return _account(passkey.user)


@api(methods=("POST",))
def reauth_options(request):
    allow = [PublicKeyCredentialDescriptor(id=bytes(p.credential_id)) for p in request.user.passkeys.all()]
    if not allow:
        raise ApiError(400, "no_passkeys", "This account has no passkeys.")
    options = generate_authentication_options(
        rp_id=settings.IRONBANK_HOST, allow_credentials=allow, user_verification=UserVerificationRequirement.REQUIRED
    )
    _remember(request, "reauth", options.challenge)
    return _options(options)


@api(methods=("POST",))
def reauth(request):
    challenge = _challenge(request, "reauth")
    credential = _credential(request)
    passkey = _find(credential)
    if passkey.user_id != request.user.id:
        raise ApiError(401, "passkey_failed", "That passkey belongs to another account.")
    _use(passkey, credential, challenge)
    request.session["reauth_at"] = time.time()
    return {"ok": True}


@api(methods=("POST",))
def remove_password(request):
    """Become passkey-only. Data then unlocks with a device approval or the recovery code (protocol.md)."""
    require_recent_reauth(request)
    if not request.user.passkeys.exists():
        raise ApiError(400, "last_sign_in_method", "Add a passkey first, so you can still sign in.")
    user = request.user
    user.set_unusable_password()
    user.has_password, user.umk_by_password = False, None
    user.save()
    update_session_auth_hash(request, user)  # keep this device signed in
    return _account(user)
