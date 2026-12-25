"""Remove the rows that the server does not use after a long time."""

from datetime import timedelta

from celery import shared_task
from django.contrib.sessions.backends.db import SessionStore
from django.utils import timezone

from push.models import Reminder
from workspaces.models import JoinRequest

from .models import SigninReset

# Remove the rows only a long time after their use. A device that waits for a
# join request continues to wait if the server does not find the request. If
# the server removes a request after a short time, the device does not stop.
KEEP = timedelta(days=90)


@shared_task
def prune() -> dict:
    """Remove the join requests, reset links and sent reminders after ``KEEP``.

    ``KEEP`` starts at the time when each row stops: ``valid_until`` for a
    join request, ``expires_at`` for a reset link, and ``sent_at`` for a
    reminder. The job also removes the expired sessions. The scheduler runs it
    one time each day.

    :returns: The number of rows that the job removed from each of the 3
        tables. The count does not include the sessions.
    """
    cutoff = timezone.now() - KEEP
    counts = {
        "join_requests": JoinRequest.objects.filter(valid_until__lt=cutoff).delete()[0],
        "signin_resets": SigninReset.objects.filter(expires_at__lt=cutoff).delete()[0],
        "reminders": Reminder.objects.filter(sent_at__lt=cutoff).delete()[0],
    }
    SessionStore.clear_expired()
    return counts
