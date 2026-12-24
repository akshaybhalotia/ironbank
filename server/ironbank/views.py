from django.conf import settings
from django.db import connection
from django.http import Http404, HttpResponse, JsonResponse
from django.utils import timezone

from accounts.devices import current_device

from . import about
from .http import api


def health(request):
    with connection.cursor() as cursor:
        cursor.execute("SELECT 1")
    return JsonResponse({"ok": True})


@api()
def status(request):
    """What's running, for a signed-in device (README, 'What's running').
    /api/v1/health stays public and says only ok."""
    current_device(request)
    from accounts.models import ServerVersion

    b, since = about.build(), about.started()
    return {
        "ok": True,
        "version": b["version"],
        "commit": b["commit"],
        "built": b["built"],
        "image": about.image(),
        "started": since.isoformat(),
        "uptime_s": int((timezone.now() - since).total_seconds()),
        "deployments": [
            {
                "version": v.version,
                "commit": v.commit or None,
                "first_started": v.first_started.isoformat(),
            }
            for v in ServerVersion.objects.order_by("-first_started")[:20]
        ],
        "client_sha256": about.client_sha256(),
        "sw_sha256": about.sw_sha256(),
        "migrations": about.migrations(),
    }


def app(request):
    """The app's own paths (/join/..., /pair, /settings...): the same page as
    /, which reads the path itself."""
    index = settings.CLIENT_DIR / "index.html"
    if not index.is_file():
        raise Http404
    response = HttpResponse(index.read_bytes(), content_type="text/html; charset=utf-8")
    response["Cache-Control"] = "no-cache"
    return response
