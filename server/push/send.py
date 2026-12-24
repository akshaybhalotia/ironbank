"""Sending Web Push messages. Payloads are either content-free or text already
sealed by a device."""

import json
import logging

from pywebpush import WebPushException, webpush

from . import vapid
from .models import PushSubscription

log = logging.getLogger(__name__)


def to_user(user_id, payload: dict, ttl: int = 24 * 3600, except_device=None) -> int:
    """Send to every current device of a user (but `except_device`). Returns
    how many went out. Gone subscriptions are removed."""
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
