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
    """Run by the scheduler every few seconds: send reminders whose time has come, once each."""
    sent = 0
    for reminder in Reminder.objects.filter(sent_at__isnull=True, send_at__lte=timezone.now()).order_by("send_at")[:batch]:
        if not Membership.objects.filter(workspace_id=reminder.workspace_id, user_id=reminder.recipient_id, active=True).exists():
            reminder.delete()  # they've left the workspace
            continue
        # Claim it first, so two workers never send the same reminder.
        if Reminder.objects.filter(id=reminder.id, sent_at__isnull=True).update(sent_at=timezone.now()):
            send.to_user(reminder.recipient_id, payload(reminder))
            sent += 1
    return sent


@shared_task
def nudge_earners(workspace_id: str):
    """Someone is waiting to join: tell the workspace's earners, without naming anyone (protocol.md, D9)."""
    for user_id in Membership.objects.filter(workspace_id=workspace_id, active=True, role="earner").values_list(
        "user_id", flat=True
    ):
        send.to_user(user_id, {"t": "join-waiting"})
