"""Send the reminders when their time comes."""

import logging

from celery import shared_task
from django.utils import timezone

from workspaces.models import Membership

from . import send
from .alerts import alert  # noqa: F401  (registered with the worker, which imports tasks modules)
from .models import Reminder
from .views import payload

log = logging.getLogger(__name__)


@shared_task
def send_due_reminders(batch: int = 200) -> int:
    """Send each reminder one time when its time comes.

    The scheduler runs this job at short intervals.

    :param batch: The maximum number of reminders for one run.
    :returns: The number of reminders that the job sent.
    """
    sent = 0
    for reminder in Reminder.objects.filter(
        sent_at__isnull=True, send_at__lte=timezone.now()
    ).order_by("send_at")[:batch]:
        if not Membership.objects.filter(
            workspace_id=reminder.workspace_id,
            user_id=reminder.recipient_id,
            active=True,
        ).exists():
            # The recipient left the workspace.
            reminder.delete()
            continue
        # Mark the reminder first, thus two workers cannot send the same one.
        if Reminder.objects.filter(id=reminder.id, sent_at__isnull=True).update(
            sent_at=timezone.now()
        ):
            send.to_user(reminder.recipient_id, payload(reminder))
            sent += 1
    return sent
