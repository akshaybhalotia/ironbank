import re
import time

from django.conf import settings
from django.contrib.auth import logout
from django.http import HttpResponseNotFound
from django.utils import timezone

from .http import ApiError, error_response

RENEW_EVERY = 24 * 3600


class RevokedDevice:
    """A session whose device was revoked ends on its next request, with an
    answer the app can tell apart from an expired session: a revoked device
    wipes its local copy (protocol.md, Data on the device); an expired one
    keeps it."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        user = getattr(request, "user", None)
        device_id = (
            request.session.get("device_id")
            if user is not None and user.is_authenticated
            else None
        )
        if device_id:
            from accounts.models import Device

            if Device.revoked(user, device_id):
                logout(request)
                return error_response(
                    ApiError(401, "device_revoked", "This device was signed out.")
                )
        return self.get_response(request)


class RenewSession:
    """Keep a device signed in while it's used: once a day, push the session's
    expiry forward by SESSION_COOKIE_AGE (about 6 months) and note when the
    device was last seen. An unused device's session still expires."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        user = getattr(request, "user", None)
        if (
            user is not None
            and user.is_authenticated
            and time.time() - request.session.get("renewed_at", 0) > RENEW_EVERY
        ):
            from accounts.models import Device

            # a modified session is saved with a fresh expiry
            request.session["renewed_at"] = time.time()
            Device.objects.filter(
                id=request.session.get("device_id"), user=user
            ).update(last_seen_at=timezone.now())
        return response


CONSOLE_FILE = re.compile(r"^/assets/console-[A-Z0-9]{8}\.js(\.map)?$")


class LeaveOutConsole:
    """An install without the SQL console (IRONBANK_SQL_CONSOLE) doesn't serve
    its file either."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if not settings.SQL_CONSOLE and CONSOLE_FILE.match(request.path):
            return HttpResponseNotFound()
        return self.get_response(request)
