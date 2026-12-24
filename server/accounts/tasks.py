from datetime import timedelta

from celery import shared_task
from django.contrib.sessions.backends.db import SessionStore
from django.utils import timezone

from push.models import Reminder
from workspaces.models import JoinRequest

from .models import SigninReset

# Long past their use: a device still waiting on a join request reads "not
# found" as "still waiting".
KEEP = timedelta(days=90)


@shared_task
def prune() -> dict:
    """Run daily: delete join requests, sign-in reset links and sent reminders
    long finished, and expired sessions."""
    cutoff = timezone.now() - KEEP
    counts = {
        "join_requests": JoinRequest.objects.filter(valid_until__lt=cutoff).delete()[0],
        "signin_resets": SigninReset.objects.filter(expires_at__lt=cutoff).delete()[0],
        "reminders": Reminder.objects.filter(sent_at__lt=cutoff).delete()[0],
    }
    SessionStore.clear_expired()
    return counts
