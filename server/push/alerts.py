"""Send notifications about the events that the server can see.

The text of each notification does not change, and it has no names
(protocol.md, "Push notifications").
"""

from celery import shared_task
from django.db import transaction

from . import send


@shared_task
def alert(kind: str, user_ids: list[str], except_device: str | None = None):
    """Send one notification to all the devices of each user in a list.

    :param kind: The code of the notification. The app shows a set text for
        it.
    :param user_ids: The IDs of the users that get the notification.
    :param except_device: The ID of a device that does not get the
        notification, or None.
    """
    for user_id in user_ids:
        send.to_user(user_id, {"t": kind}, except_device=except_device)


def after_commit(kind: str, user_ids, except_device=None) -> None:
    """Send a notification after the transaction commits.

    If the transaction does not commit, the change does not send a
    notification.

    :param kind: The code of the notification. The app shows a set text for
        it.
    :param user_ids: The IDs of the users that get the notification.
    :param except_device: The device that made the change, or None. This
        device knows about the change, thus it does not get the notification.
    """
    ids = sorted({str(u) for u in user_ids})
    device = str(except_device) if except_device else None
    if ids:
        transaction.on_commit(lambda: alert.delay(kind, ids, device))
