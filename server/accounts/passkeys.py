"""Give the views for passkeys (WebAuthn, through ``py_webauthn``).

The views add a passkey, sign in, and do the check again before an important
step. They also remove the password.

A passkey signs you in, but it does not unlock data. Thus, after a passkey
sign-in on a new device, the app must get a device approval or the recovery
code. See protocol.md, "Signing up and signing in".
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
from webauthn.helpers.exceptions import (
    InvalidAuthenticationResponse,
    InvalidRegistrationResponse,
)
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from tallybound.http import ApiError, api, client_ip, field, rate_limit

from .models import Passkey
from .views import _account, _device, _device_for, _sign_in, require_recent_reauth

# The maximum time in seconds between the options and the credential.
CHALLENGE_TTL = 300


def _rp():
    """Give the values of the relying party that each WebAuthn check uses.

    :returns: The ID and the URL of the server, as WebAuthn uses them.
    """
    return {
        "expected_rp_id": settings.TALLYBOUND_HOST,
        "expected_origin": settings.TALLYBOUND_ORIGIN,
    }


def _remember(request, purpose: str, challenge: bytes):
    """Keep a WebAuthn challenge in the session, with the time.

    :param request: The HTTP request.
    :param purpose: The step that uses the challenge, for example
        ``"signin"``.
    :param challenge: The challenge.
    """
    request.session[f"webauthn_{purpose}"] = {
        "c": bytes_to_base64url(challenge),
        "t": time.time(),
    }


def _challenge(request, purpose: str) -> bytes:
    """Get a WebAuthn challenge from the session and remove it.

    The session gives each challenge one time only.

    :param request: The HTTP request.
    :param purpose: The step that uses the challenge, for example
        ``"signin"``.
    :returns: The challenge.
    :raises ApiError: If the session has no challenge, or the challenge
        expired.
    """
    saved = request.session.pop(f"webauthn_{purpose}", None)
    if not saved or time.time() - saved["t"] > CHALLENGE_TTL:
        raise ApiError(400, "challenge_expired", "The time limit expired. Try again.")
    return base64url_to_bytes(saved["c"])


def _options(options) -> dict:
    """Change WebAuthn options into a JSON body.

    :param options: The options from ``py_webauthn``.
    :returns: The options as a ``dict``.
    """
    return json.loads(options_to_json(options))


def _credential(request) -> dict:
    """Get the WebAuthn credential from the body of the request.

    :param request: The HTTP request.
    :returns: The credential.
    """
    return field(request.data, "credential", dict)


def _use(passkey: Passkey, credential: dict, challenge: bytes):
    """Do a check of a passkey signature, and record the use of the passkey.

    :param passkey: The passkey that the credential is for.
    :param credential: The credential from the browser.
    :param challenge: The challenge that the server sent.
    :raises ApiError: If the signature is not correct.
    """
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
        raise ApiError(
            401, "passkey_failed", "tallybound did not accept that passkey."
        ) from e
    passkey.sign_count, passkey.last_used_at = verified.new_sign_count, timezone.now()
    passkey.save(update_fields=["sign_count", "last_used_at"])


def _find(credential: dict) -> Passkey:
    """Find the passkey of a credential.

    :param credential: The credential from the browser.
    :returns: The passkey, with its user.
    :raises ApiError: If the server does not have the passkey.
    """
    raw_id = field(credential, "rawId", bytes)
    passkey = (
        Passkey.objects.filter(credential_id=raw_id).select_related("user").first()
    )
    if not passkey:
        raise ApiError(401, "passkey_failed", "This server does not know that passkey.")
    return passkey


# --- Add a passkey ---


@api(methods=("POST",))
def register_options(request):
    """Give the WebAuthn options to add a passkey.

    The user must do a check of the password or passkey a short time before.

    :param request: The HTTP request.
    :returns: The options for the browser.
    """
    require_recent_reauth(request)
    existing = [
        PublicKeyCredentialDescriptor(id=bytes(p.credential_id))
        for p in request.user.passkeys.all()
    ]
    options = generate_registration_options(
        rp_id=settings.TALLYBOUND_HOST,
        rp_name="tallybound",
        user_id=request.user.id.bytes,
        user_name=request.user.username,
        exclude_credentials=existing,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
    )
    _remember(request, "register", options.challenge)
    return _options(options)


@api(methods=("POST",))
def register(request):
    """Add a passkey from the credential that the browser gives.

    :param request: The HTTP request, with the name and the credential.
    :returns: ``{"ok": True}``.
    :raises ApiError: If the credential is not correct, or if the server has
        the passkey before.
    """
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
        raise ApiError(
            400, "passkey_failed", "tallybound could not add that passkey."
        ) from e
    try:
        Passkey.objects.create(
            user=request.user,
            credential_id=verified.credential_id,
            public_key=verified.credential_public_key,
            sign_count=verified.sign_count,
            name=name,
        )
    except IntegrityError as e:
        raise ApiError(409, "conflict", "This server has that passkey.") from e
    return {"ok": True}


@api()
def passkeys(request):
    """Show the passkeys of the user.

    :param request: The HTTP request.
    :returns: The list of passkeys, in the sequence that the user added them.
    """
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
    """Remove a passkey of the user.

    The user must keep one method to sign in.

    :param request: The HTTP request.
    :param passkey_id: The ID of the passkey.
    :returns: ``{"ok": True}``.
    :raises ApiError: If the user has no passkey with this ID, or if it is the
        last method to sign in.
    """
    require_recent_reauth(request)
    passkey = request.user.passkeys.filter(id=passkey_id).first()
    if not passkey:
        raise ApiError(404, "not_found", "tallybound cannot find that passkey.")
    if not request.user.has_password and request.user.passkeys.count() == 1:
        raise ApiError(
            400,
            "last_sign_in_method",
            "Add a password or a different passkey first. Without one, you "
            "cannot sign in.",
        )
    passkey.delete()
    return {"ok": True}


# --- Sign in, and do the check again ---


@api(methods=("POST",), auth=False)
def signin_options(request):
    """Give the WebAuthn options to sign in with a passkey.

    :param request: The HTTP request.
    :returns: The options for the browser.
    """
    rate_limit("passkey-ip", client_ip(request), limit=30, window_seconds=900)
    options = generate_authentication_options(
        rp_id=settings.TALLYBOUND_HOST,
        user_verification=UserVerificationRequirement.REQUIRED,
    )
    _remember(request, "signin", options.challenge)
    return _options(options)


@api(methods=("POST",), auth=False)
def signin(request):
    """Sign in with a passkey, and record the device.

    :param request: The HTTP request, with the credential and the device.
    :returns: The account of the user.
    """
    rate_limit("passkey-ip", client_ip(request), limit=30, window_seconds=900)
    challenge = _challenge(request, "signin")
    credential = _credential(request)
    passkey = _find(credential)
    _use(passkey, credential, challenge)
    _sign_in(request, passkey.user, _device_for(passkey.user, _device(request.data)))
    return _account(passkey.user)


@api(methods=("POST",))
def reauth_options(request):
    """Give the WebAuthn options to do the check of a passkey again.

    :param request: The HTTP request.
    :returns: The options for the browser, with the passkeys of the user.
    :raises ApiError: If the user has no passkeys.
    """
    allow = [
        PublicKeyCredentialDescriptor(id=bytes(p.credential_id))
        for p in request.user.passkeys.all()
    ]
    if not allow:
        raise ApiError(400, "no_passkeys", "This account has no passkeys.")
    options = generate_authentication_options(
        rp_id=settings.TALLYBOUND_HOST,
        allow_credentials=allow,
        user_verification=UserVerificationRequirement.REQUIRED,
    )
    _remember(request, "reauth", options.challenge)
    return _options(options)


@api(methods=("POST",))
def reauth(request):
    """Do the check of a passkey again, before an important step.

    :param request: The HTTP request, with the credential.
    :returns: ``{"ok": True}``.
    :raises ApiError: If the passkey is for a different account.
    """
    challenge = _challenge(request, "reauth")
    credential = _credential(request)
    passkey = _find(credential)
    if passkey.user_id != request.user.id:
        raise ApiError(
            401, "passkey_failed", "That passkey is for a different account."
        )
    _use(passkey, credential, challenge)
    request.session["reauth_at"] = time.time()
    return {"ok": True}


@api(methods=("POST",))
def remove_password(request):
    """Remove the password, thus the user signs in only with passkeys.

    The data then unlocks with a device approval or the recovery code
    (protocol.md).

    :param request: The HTTP request.
    :returns: The account of the user.
    :raises ApiError: If the user has no passkey.
    """
    require_recent_reauth(request)
    if not request.user.passkeys.exists():
        raise ApiError(
            400,
            "last_sign_in_method",
            "Add a passkey first. Without a passkey or a password, you cannot sign in.",
        )
    user = request.user
    user.set_unusable_password()
    user.has_password, user.umk_by_password = False, None
    user.save()
    # Keep this device signed in.
    update_session_auth_hash(request, user)
    return _account(user)
