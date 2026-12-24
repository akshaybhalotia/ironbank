from django.urls import include, path, re_path

from . import views

urlpatterns = [
    path("api/v1/health", views.health),
    path("api/v1/status", views.status),
    path("api/v1/", include("accounts.urls")),
    path("api/v1/", include("workspaces.urls")),
    path("api/v1/", include("push.urls")),
    # files are served before this, by whitenoise
    re_path(r"^(?!api/|assets/|gallery/)[^.]*$", views.app),
]
