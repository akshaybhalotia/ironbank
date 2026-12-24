import logging
from datetime import timedelta

from celery import shared_task
from django.utils import timezone

from push.models import drop_alerts

from . import log as wslog
from . import projection
from .models import QueuedChange

log = logging.getLogger(__name__)


PER_WORKSPACE = 50  # a workspace's releases per run
DAMAGED_WAIT = timedelta(hours=1)


@shared_task
def release_due(batch: int = 200) -> int:
    """Run by the scheduler every few seconds: append queued recurring
    occurrences whose time has come.

    One that's no longer valid (its author left, say) is dropped; the next
    earner's device re-queues it.
    """
    released = 0
    now = timezone.now()
    # Each workspace with something due gets its own share, so no workspace
    # holds up the others (review B.1.1).
    due = QueuedChange.objects.filter(release_at__lte=now)
    for workspace_id in list(
        due.order_by().values_list("workspace_id", flat=True).distinct()[:batch]
    ):
        items = list(
            due.filter(workspace_id=workspace_id).order_by("release_at")[:PER_WORKSPACE]
        )
        # one append per workspace; an invalid item is dropped and the rest
        # tried again
        while items:
            entries = [
                wslog.Incoming(
                    "change",
                    bytes(q.envelope),
                    bytes(q.signature),
                    bytes(q.nonce),
                    bytes(q.ciphertext),
                    queued=True,
                )
                for q in items
            ]
            try:
                # signed when queued; the release adds no control entry
                wslog.append(workspace_id, entries, reauthed=True)
            except wslog.Rejected as e:
                log.info("dropped a queued change that's no longer valid: %s", e.reason)
                dropped = items.pop(e.index)
                # nobody's told about an entry that won't be made (review A.24)
                drop_alerts([dropped.change_id])
                dropped.delete()
                continue
            except projection.Damaged:
                log.exception(
                    "workspace %s is damaged; its queued changes wait an hour",
                    workspace_id,
                )
                # tried again later, not every run
                due.filter(workspace_id=workspace_id).update(
                    release_at=now + DAMAGED_WAIT
                )
                break  # the other workspaces' releases go on
            released += len(items)
            QueuedChange.objects.filter(id__in=[q.id for q in items]).delete()
            items = []
    return released
