import time

from django.utils import timezone

RENEW_EVERY = 24 * 3600


class RenewSession:
    """Keep a device signed in while it's used: once a day, push the session's expiry forward by SESSION_COOKIE_AGE
    (about 6 months) and note when the device was last seen. An unused device's session still expires."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        user = getattr(request, "user", None)
        if user is not None and user.is_authenticated and time.time() - request.session.get("renewed_at", 0) > RENEW_EVERY:
            from accounts.models import Device

            request.session["renewed_at"] = time.time()  # a modified session is saved with a fresh expiry
            Device.objects.filter(id=request.session.get("device_id"), user=user).update(last_seen_at=timezone.now())
        return response
