"""Sending Web Push messages. Payloads are either content-free or text already sealed by a device."""

import json
import logging

from django.db.models import Q
from pywebpush import WebPushException, webpush

from . import vapid
from .models import PushSubscription

log = logging.getLogger(__name__)


def to_user(user_id, payload: dict, ttl: int = 24 * 3600) -> int:
    """Send to every current device of a user. Returns how many went out. Gone subscriptions are removed."""
    sent = 0
    subs = PushSubscription.objects.filter(Q(device__user_id=user_id) & Q(device__revoked_at__isnull=True))
    for sub in subs:
        try:
            webpush(
                {"endpoint": sub.endpoint, "keys": {"p256dh": sub.p256dh, "auth": sub.auth}},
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
