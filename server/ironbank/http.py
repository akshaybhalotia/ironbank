"""Hold small helpers for the views of the JSON API."""

import json
import uuid
from datetime import UTC, datetime
from functools import wraps

from django.core.cache import cache
from django.http import JsonResponse
from django.middleware.csrf import get_token

from . import wire


class ApiError(Exception):
    """An error that the API sends to the client as JSON, with an HTTP
    status."""

    def __init__(self, status: int, code: str, message: str = "", **extra):
        """Keep the parts of the error.

        :param status: The HTTP status, for example 400.
        :param code: The error code, for example ``bad_json``.
        :param message: The text for persons. If it is empty, the error code
            is the text.
        :param extra: More fields for the JSON body, for example ``field``.
        """
        super().__init__(message or code)
        self.status, self.code, self.message, self.extra = (
            status,
            code,
            message or code,
            extra,
        )


def error_response(e: ApiError) -> JsonResponse:
    """Make the JSON response for an API error.

    :param e: The error.
    :returns: The response, with the status of the error.
    """
    return JsonResponse(
        {"error": e.code, "message": e.message, **e.extra}, status=e.status
    )


def api(methods=("GET",), auth=True, json_body=True):
    """Make a decorator for a JSON endpoint.

    The decorator examines the method and the sign-in, and parses the body. It
    changes an ``ApiError`` into a JSON error. With ``json_body=False``, it
    does not parse the body. Then the view reads the body as bytes (for
    example, an encrypted file) from ``request.body``.

    :param methods: The HTTP methods that the endpoint accepts.
    :param auth: If ``True``, the user must be signed in.
    :param json_body: If ``True``, the decorator parses a JSON object from the
        body into ``request.data``.
    :returns: The decorator.
    """

    def decorate(view):
        """Make the wrapper for one view.

        :param view: The view.
        :returns: The wrapped view.
        """

        @wraps(view)
        def wrapper(request, *args, **kwargs):
            """Run the view, and change its result or its error into a JSON
            response.

            :param request: The request.
            :param args: The positional arguments from the URL.
            :param kwargs: The keyword arguments from the URL.
            :returns: The JSON response, with the CSRF token in a header.
            :raises ApiError: Only in the wrapper. The wrapper catches each
                one and sends it as a JSON error.
            """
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
            # The app sends its requests from a web worker (not the service
            # worker), and a web worker cannot read cookies. Thus it gets the
            # CSRF token from this header. The token changes at sign-in.
            response["X-CSRFToken"] = get_token(request)
            return response

        return wrapper

    return decorate


# --- fields from a JSON body -------------------------------------------------


def field(data: dict, name: str, kind=str, *, required=True, default=None):
    """Get one field from a JSON body, and examine its type.

    :param data: The JSON body.
    :param name: The name of the field.
    :param kind: The type that the field must have: ``str``, ``int``,
        ``bytes`` (as base64url), ``uuid.UUID`` (as text), ``dict``, ``list``
        or ``bool``.
    :param required: If ``True``, a missing field is an error.
    :param default: The value if the field is missing or null.
    :returns: The value, decoded for ``bytes`` and ``uuid.UUID``.
    :raises ApiError: ``missing_field`` if a necessary field is missing.
        ``bad_field`` if the value does not have the correct type.
    """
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
    """Get a field that holds a key of 32 bytes, as base64url.

    :param data: The JSON body.
    :param name: The name of the field.
    :returns: The key.
    :raises ApiError: ``bad_field`` if the key is not 32 bytes.
    """
    value = field(data, name, bytes)
    if len(value) != 32:
        raise ApiError(400, "bad_field", f"{name} must be 32 bytes", field=name)
    return value


# --- rate limits -------------------------------------------------------------


def from_ms(ms: int) -> datetime:
    """Change a time in milliseconds since 1970 into a datetime.

    Entries can contain all integers. Thus the function limits the value to the
    range of datetime, with space to add days.

    :param ms: The time, in milliseconds since 1970.
    :returns: The time, in UTC.
    """
    return datetime.fromtimestamp(min(max(ms, 0), 253_370_764_800_000) / 1000, tz=UTC)


def client_ip(request) -> str:
    """Get the IP address of the client.

    :param request: The request.
    :returns: The address, or ``unknown``.
    """
    # uvicorn sets the address from the X-Forwarded-For header of the reverse
    # proxy. Compose publishes the port on 127.0.0.1 only.
    return request.META.get("REMOTE_ADDR", "unknown")


def count_attempt(bucket: str, key: str, window_seconds: int) -> int:
    """Add one to a counter in the cache, and give the new count.

    The counter uses a fixed window. The window starts at the first count.

    :param bucket: The name of the limit, for example ``salt-ip``.
    :param key: The item that the limit counts, for example an IP address.
    :param window_seconds: The length of the window, in seconds.
    :returns: The count in the window, with this request.
    """
    cache_key = f"rl:{bucket}:{key}"
    cache.add(cache_key, 0, window_seconds)
    try:
        return cache.incr(cache_key)
    except ValueError:  # The counter expired between add and incr.
        cache.set(cache_key, 1, window_seconds)
        return 1


def too_many(bucket: str, key: str, limit: int):
    """Stop a request if its counter is at its limit.

    This function does not count the request (review C.1.24).

    :param bucket: The name of the limit, for example ``salt-ip``.
    :param key: The item that the limit counts, for example an IP address.
    :param limit: The maximum count in the window.
    :raises ApiError: ``too_many_attempts`` (429) if the counter is at the
        limit.
    """
    if cache.get(f"rl:{bucket}:{key}", 0) >= limit:
        raise ApiError(
            429,
            "too_many_attempts",
            "Too many attempts. Wait a few minutes and try again.",
        )


def rate_limit(bucket: str, key: str, limit: int, window_seconds: int):
    """Count a request in a counter with a fixed window, in the cache.

    :param bucket: The name of the limit, for example ``salt-ip``.
    :param key: The item that the limit counts, for example an IP address.
    :param limit: The maximum count in the window.
    :param window_seconds: The length of the window, in seconds.
    :raises ApiError: ``too_many_attempts`` (429) if the count in the window
        is more than ``limit``.
    """
    if count_attempt(bucket, key, window_seconds) > limit:
        raise ApiError(
            429,
            "too_many_attempts",
            "Too many attempts. Wait a few minutes and try again.",
        )
