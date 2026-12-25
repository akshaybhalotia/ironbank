"""Give the URLs of the push and reminder views."""

from django.urls import path

from . import views

urlpatterns = [
    path("push/key", views.vapid_key),
    path("push/subscription", views.subscription),
    path("reminders", views.reminders),
    path("reminders/withdraw", views.withdraw_reminders),
]
