"""Small helpers shared by the JSON API views."""

import json
import uuid
from datetime import UTC, datetime
from functools import wraps

from django.core.cache import cache
from django.http import JsonResponse
from django.middleware.csrf import get_token

from . import wire


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str = "", **extra):
        super().__init__(message or code)
        self.status, self.code, self.message, self.extra = (
            status,
            code,
            message or code,
            extra,
        )


def error_response(e: ApiError) -> JsonResponse:
    return JsonResponse(
        {"error": e.code, "message": e.message, **e.extra}, status=e.status
    )


def api(methods=("GET",), auth=True, json_body=True):
    """JSON endpoint: checks the method and sign-in, parses the body, turns
    ApiError into a JSON error.

    json_body=False leaves a raw body (e.g. an encrypted file) for the view to
    read from request.body.
    """

    def decorate(view):
        @wraps(view)
        def wrapper(request, *args, **kwargs):
            try:
                if request.method not in methods:
                    raise ApiError(405, "method_not_allowed")
                if auth and not request.user.is_authenticated:
                    raise ApiError(401, "not_signed_in")
                request.data = {}
                if (
                    json_body
                    and request.method in ("POST", "PUT", "PATCH", "DELETE")
                    and request.body
                ):
                    try:
                        request.data = json.loads(request.body)
                    except ValueError as e:
                        raise ApiError(400, "bad_json") from e
                    if not isinstance(request.data, dict):
                        raise ApiError(400, "bad_json")
                result = view(request, *args, **kwargs)
                response = (
                    result
                    if isinstance(result, JsonResponse)
                    else JsonResponse(result or {})
                )
            except ApiError as e:
                response = error_response(e)
            # The app's worker can't read cookies, so it takes the CSRF token
            # from here (it changes at sign-in).
            response["X-CSRFToken"] = get_token(request)
            return response

        return wrapper

    return decorate


# --- reading fields from a JSON body
# --------------------------------------------------------------------------


def field(data: dict, name: str, kind=str, *, required=True, default=None):
    value = data.get(name, default)
    if value is None:
        if required:
            raise ApiError(400, "missing_field", f"{name} is required", field=name)
        return default
    if kind is bytes:
        try:
            return wire.b64d(value)
        except wire.WireError as e:
            raise ApiError(
                400, "bad_field", f"{name} must be base64url", field=name
            ) from e
    if kind is uuid.UUID:
        try:
            return uuid.UUID(str(value))
        except ValueError as e:
            raise ApiError(
                400, "bad_field", f"{name} must be a UUID", field=name
            ) from e
    if kind is int and (isinstance(value, bool) or not isinstance(value, int)):
        raise ApiError(400, "bad_field", f"{name} must be an integer", field=name)
    if kind in (str, dict, list, bool) and not isinstance(value, kind):
        raise ApiError(400, "bad_field", f"{name} has the wrong type", field=name)
    return value


def key32(data: dict, name: str) -> bytes:
    value = field(data, name, bytes)
    if len(value) != 32:
        raise ApiError(400, "bad_field", f"{name} must be 32 bytes", field=name)
    return value


# --- rate limits
# ---------------------------------------------------------------------------------------------


def from_ms(ms: int) -> datetime:
    """Milliseconds since 1970, clamped to what datetime holds with room to add
    days: entries may carry any integer."""
    return datetime.fromtimestamp(min(max(ms, 0), 253_370_764_800_000) / 1000, tz=UTC)


def client_ip(request) -> str:
    # uvicorn applies X-Forwarded-For from the reverse proxy (compose publishes
    # on 127.0.0.1 only).
    return request.META.get("REMOTE_ADDR", "unknown")


def count_attempt(bucket: str, key: str, window_seconds: int) -> int:
    """One more in a fixed-window counter in the cache; returns the count. The
    window starts with the first."""
    cache_key = f"rl:{bucket}:{key}"
    cache.add(cache_key, 0, window_seconds)
    try:
        return cache.incr(cache_key)
    except ValueError:  # expired between add and incr
        cache.set(cache_key, 1, window_seconds)
        return 1


def too_many(bucket: str, key: str, limit: int):
    """Raises 429 if a counter is already at its limit, without counting this
    one (review C.1.24)."""
    if cache.get(f"rl:{bucket}:{key}", 0) >= limit:
        raise ApiError(
            429,
            "too_many_attempts",
            "Too many attempts. Wait a few minutes and try again.",
        )


def rate_limit(bucket: str, key: str, limit: int, window_seconds: int):
    """Fixed-window counter in the cache. Raises 429 once `limit` is exceeded
    within the window."""
    if count_attempt(bucket, key, window_seconds) > limit:
        raise ApiError(
            429,
            "too_many_attempts",
            "Too many attempts. Wait a few minutes and try again.",
        )
