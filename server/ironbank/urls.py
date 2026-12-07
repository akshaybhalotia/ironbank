from django.urls import include, path

from . import views

urlpatterns = [
    path("api/v1/health", views.health),
    path("api/v1/", include("accounts.urls")),
    path("api/v1/", include("workspaces.urls")),
    path("api/v1/", include("push.urls")),
]
