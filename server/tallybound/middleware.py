"""Hold the middleware of Tallybound.

- ``RevokedDevice`` ends the sessions of revoked devices.
- ``RenewSession`` keeps the sessions of devices in use.
- ``LeaveOutConsole`` does not send the files of the SQL console when the
  console is off.
- ``SendFiles`` sends the files of the app and of the user guide.
"""

import re
import time

from django.conf import settings
from django.contrib.auth import logout
from django.http import HttpResponseNotFound
from django.utils import timezone
from whitenoise.middleware import WhiteNoiseMiddleware

from .http import ApiError, error_response

RENEW_EVERY = 24 * 3600


class RevokedDevice:
    """End the session of a revoked device at its next request.

    The response is different from the response for an expired session.
    Thus the app can tell the two conditions apart. A revoked device removes
    its local copy of the data (protocol.md, Data on the device). A device
    with an expired session keeps its copy.
    """

    def __init__(self, get_response):
        """Keep the next handler of the request.

        :param get_response: The next middleware, or the view.
        """
        self.get_response = get_response

    def __call__(self, request):
        """End the session if its device is revoked.

        :param request: The request.
        :returns: A 401 ``device_revoked`` error, or the response of the next
            handler.
        """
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
                    ApiError(401, "device_revoked", "This device is signed out.")
                )
        return self.get_response(request)


class RenewSession:
    """Keep a device signed in while it is in use.

    One time each day, the session gets a new expiry date:
    ``SESSION_COOKIE_AGE`` (approximately 6 months) after the request. The
    server also records when it last saw the device. The session of a device
    that is not in use ends at its expiry date.
    """

    def __init__(self, get_response):
        """Keep the next handler of the request.

        :param get_response: The next middleware, or the view.
        """
        self.get_response = get_response

    def __call__(self, request):
        """Give the session a new expiry date if the server gave the last one
        more than one day before.

        :param request: The request.
        :returns: The response of the next handler.
        """
        response = self.get_response(request)
        user = getattr(request, "user", None)
        if (
            user is not None
            and user.is_authenticated
            and time.time() - request.session.get("renewed_at", 0) > RENEW_EVERY
        ):
            from accounts.models import Device

            # Django writes a changed session with a new expiry date.
            request.session["renewed_at"] = time.time()
            Device.objects.filter(
                id=request.session.get("device_id"), user=user
            ).update(last_seen_at=timezone.now())
        return response


CONSOLE_FILE = re.compile(r"^/assets/console-[A-Z0-9]{8}\.js(\.map)?$")


class LeaveOutConsole:
    """Do not send the file of the SQL console if the installation does not
    have the console (``TALLYBOUND_SQL_CONSOLE``)."""

    def __init__(self, get_response):
        """Keep the next handler of the request.

        :param get_response: The next middleware, or the view.
        """
        self.get_response = get_response

    def __call__(self, request):
        """Send 404 for the files of the SQL console when the console is off.

        :param request: The request.
        :returns: A 404 response, or the response of the next handler.
        """
        if not settings.SQL_CONSOLE and CONSOLE_FILE.match(request.path):
            return HttpResponseNotFound()
        return self.get_response(request)


class SendFiles(WhiteNoiseMiddleware):
    """Send the files of the app (``WHITENOISE_ROOT``) and of the user guide.

    The files of the guide (``DOCS_DIR``) are at /docs/. Their headers come
    from ``docs_headers`` in the settings.
    """

    def __init__(self, get_response=None, settings=settings):
        """Add the files of the guide, if the folder is there.

        :param get_response: The next middleware, or the view.
        :param settings: The settings.
        """
        super().__init__(get_response, settings=settings)
        if settings.DOCS_DIR.is_dir():
            self.add_files(settings.DOCS_DIR, prefix="docs/")
