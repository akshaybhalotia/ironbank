import logging
from itertools import groupby

from celery import shared_task
from django.utils import timezone

from . import log as wslog
from . import projection
from .models import QueuedChange

log = logging.getLogger(__name__)


@shared_task
def release_due(batch: int = 200) -> int:
    """Run by the scheduler every few seconds: append queued recurring occurrences whose time has come.

    One that's no longer valid (its author left, say) is dropped; the next earner's device re-queues it.
    """
    released = 0
    due = QueuedChange.objects.filter(release_at__lte=timezone.now()).order_by("workspace_id", "release_at")[:batch]
    for workspace_id, group in groupby(due, key=lambda q: q.workspace_id):
        items = list(group)
        while items:  # one append per workspace; an invalid item is dropped and the rest tried again
            entries = [
                wslog.Incoming("change", bytes(q.envelope), bytes(q.signature), bytes(q.nonce), bytes(q.ciphertext), queued=True)
                for q in items
            ]
            try:
                wslog.append(workspace_id, entries)
            except wslog.Rejected as e:
                log.info("dropped a queued change that's no longer valid: %s", e.reason)
                items.pop(e.index).delete()
                continue
            except projection.Damaged:
                log.exception("workspace %s is damaged; its queued changes wait", workspace_id)
                break  # the other workspaces' releases go on
            released += len(items)
            QueuedChange.objects.filter(id__in=[q.id for q in items]).delete()
            items = []
    return released
