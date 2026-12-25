"""Connect the URL paths of the workspace API to their views."""

from django.urls import path

from . import views

urlpatterns = [
    path("workspaces", views.create_household),
    path("workspaces/<uuid:workspace_id>/log", views.workspace_log),
    path("workspaces/<uuid:workspace_id>/members", views.members),
    path("workspaces/<uuid:workspace_id>/queue", views.queue),
    path("workspaces/<uuid:workspace_id>/queue/list", views.queued_list),
    path("workspaces/<uuid:workspace_id>/queue/withdraw", views.withdraw_queued),
    path("workspaces/<uuid:workspace_id>/join-requests", views.join_requests_waiting),
    path(
        "workspaces/<uuid:workspace_id>/invites/<uuid:invite_id>/chain",
        views.invite_chain,
    ),
    path(
        "workspaces/<uuid:workspace_id>/invites/<uuid:invite_id>/request",
        views.join_request,
    ),
    path("workspaces/<uuid:workspace_id>/snapshots", views.snapshots),
    path("workspaces/<uuid:workspace_id>/snapshots/<int:seq>", views.snapshot_file),
    path("stream", views.stream),
]
