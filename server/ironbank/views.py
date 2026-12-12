from django.conf import settings
from django.db import connection
from django.http import Http404, HttpResponse, JsonResponse


def health(request):
    with connection.cursor() as cursor:
        cursor.execute("SELECT 1")
    return JsonResponse({"ok": True})


def app(request):
    """The app's own paths (/join/..., /pair, /settings...): the same page as /, which reads the path itself."""
    index = settings.CLIENT_DIR / "index.html"
    if not index.is_file():
        raise Http404
    response = HttpResponse(index.read_bytes(), content_type="text/html; charset=utf-8")
    response["Cache-Control"] = "no-cache"
    return response
