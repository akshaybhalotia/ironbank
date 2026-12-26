"""Connect the URL paths of the server to their views: the JSON API and the
pages of the app."""

from django.urls import include, path, re_path

from . import views

urlpatterns = [
    path("api/v1/health", views.health),
    path("api/v1/status", views.status),
    path("api/v1/", include("accounts.urls")),
    path("api/v1/", include("workspaces.urls")),
    path("api/v1/", include("push.urls")),
    # Whitenoise sends the files before a request gets to these paths.
    re_path(r"^docs(?:/.*)?$", views.docs_missing),
    re_path(r"^(?!api/|assets/|gallery/)[^.]*$", views.app),
]
