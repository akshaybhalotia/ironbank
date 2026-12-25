"""Send Web Push messages.

A message contains no text from the user, or it contains text that a device
sealed before.
"""

import json
import logging

from pywebpush import WebPushException, webpush

from . import vapid
from .models import PushSubscription

log = logging.getLogger(__name__)


def to_user(user_id, payload: dict, ttl: int = 24 * 3600, except_device=None) -> int:
    """Send a message to all the devices of a user that are not revoked.

    This function removes the subscriptions that the push service does not
    know.

    :param user_id: The ID of the user.
    :param payload: The message, which the function sends as JSON.
    :param ttl: The time in seconds that the push service keeps the message.
    :param except_device: The ID of a device that does not get the message,
        or None.
    :returns: The number of messages that the function sent.
    """
    sent = 0
    subs = PushSubscription.objects.filter(
        device__user_id=user_id, device__revoked_at__isnull=True
    ).exclude(device_id=except_device)
    for sub in subs:
        try:
            webpush(
                {
                    "endpoint": sub.endpoint,
                    "keys": {"p256dh": sub.p256dh, "auth": sub.auth},
                },
                data=json.dumps(payload),
                vapid_private_key=vapid.key(),
                vapid_claims=vapid.claims(),
                ttl=ttl,
                timeout=10,
            )
            sent += 1
        except WebPushException as e:
            status = getattr(e.response, "status_code", None)
            if status in (404, 410):
                sub.delete()
            else:
                log.warning("push to a device failed with status %s", status)
    return sent
