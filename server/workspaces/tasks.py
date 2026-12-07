import logging

from celery import shared_task
from django.utils import timezone

from . import log as wslog
from .models import QueuedChange

log = logging.getLogger(__name__)


@shared_task
def release_due(batch: int = 200) -> int:
    """Run by the scheduler every few seconds: append queued recurring occurrences whose time has come.

    One that's no longer valid (its author left, say) is dropped; the next earner's device re-queues it.
    """
    released = 0
    for q in QueuedChange.objects.filter(release_at__lte=timezone.now()).order_by("release_at")[:batch]:
        entry = wslog.Incoming("change", bytes(q.envelope), bytes(q.signature), bytes(q.nonce), bytes(q.ciphertext), queued=True)
        try:
            wslog.append(q.workspace_id, [entry])
            released += 1
        except wslog.Rejected as e:
            log.info("dropped a queued change that's no longer valid: %s", e.reason)
        q.delete()
    return released
