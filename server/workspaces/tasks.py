"""Run the jobs of the workspaces app that Celery starts."""

import logging
from datetime import timedelta

from celery import shared_task
from django.utils import timezone

from push.models import drop_alerts

from . import log as wslog
from . import projection
from .models import QueuedChange

log = logging.getLogger(__name__)


# The maximum number of releases for one workspace in one run.
PER_WORKSPACE = 50
# The time that the changes of a damaged workspace wait before the next try.
DAMAGED_WAIT = timedelta(hours=1)


@shared_task
def release_due(batch: int = 200) -> int:
    """Add the changes in the queue to the logs when their time comes.

    The scheduler runs this job at short intervals. If a change is not correct
    at the time of release, the job removes it. For example, its author went
    out of the workspace. Then the device of the next earner puts the change
    in the queue again.

    :param batch: The maximum number of workspaces in one run.
    :returns: The number of changes that the job released.
    """
    released = 0
    now = timezone.now()
    # Each workspace that has due changes gets a part of the run. Thus, one
    # workspace cannot stop the releases of the other workspaces (review
    # B.1.1).
    due = QueuedChange.objects.filter(release_at__lte=now)
    for workspace_id in list(
        due.order_by().values_list("workspace_id", flat=True).distinct()[:batch]
    ):
        items = list(
            due.filter(workspace_id=workspace_id).order_by("release_at")[:PER_WORKSPACE]
        )
        # The job adds the items of a workspace in one operation. If one item
        # is not correct, the job removes it and tries the remaining items
        # again.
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
                # The change was signed when it went into the queue. The
                # release adds no control entry.
                wslog.append(workspace_id, entries, reauthed=True)
            except wslog.Rejected as e:
                log.info(
                    "removed a change from the queue, because the rules refuse it "
                    "now: %s",
                    e.reason,
                )
                dropped = items.pop(e.index)
                # No person gets a notification about an entry that the
                # server will not make (review A.24).
                drop_alerts([dropped.change_id])
                dropped.delete()
                continue
            except projection.Damaged:
                log.exception(
                    "workspace %s is damaged. Its changes in the queue wait for "
                    "one hour.",
                    workspace_id,
                )
                # The job tries these changes again after ``DAMAGED_WAIT``,
                # not in each run.
                due.filter(workspace_id=workspace_id).update(
                    release_at=now + DAMAGED_WAIT
                )
                break  # The releases of the other workspaces continue.
            released += len(items)
            QueuedChange.objects.filter(id__in=[q.id for q in items]).delete()
            items = []
    return released
