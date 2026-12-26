"""Give the views for push subscriptions and reminders."""

import uuid

from django.db import transaction

from accounts.devices import current_device
from tallybound import wire
from tallybound.http import ApiError, api, field, from_ms, rate_limit
from workspaces.models import Membership, QueuedChange

from . import vapid
from .models import PushSubscription, Reminder

# Each push service accepts a message of 4 KB or more. This limit, after
# base64 and JSON, makes a message that is much smaller than 4 KB.
MAX_SEALED = 2048
# The limit is for each person that sends, for reminders to other persons.
MAX_REMINDERS_AN_HOUR = 30
# This limit is for the reminders from a user to the same user that the
# server did not send yet. A device writes them 60 days before, thus there
# is no limit for each hour (step 4, PR 4).
MAX_OWN_WAITING = 2000


@api(auth=False)
def vapid_key(request):
    """Give the VAPID public key of the server.

    :param request: The HTTP request.
    :returns: The public key, in base64url.
    """
    return {"public_key": vapid.public_key()}


@api(methods=("POST", "DELETE"))
def subscription(request):
    """Keep or remove the push subscription of the device that sends the
    request.

    A ``POST`` keeps the subscription in the body. A ``DELETE`` removes it.

    :param request: The HTTP request.
    :returns: ``{"ok": True}``.
    :raises ApiError: If the endpoint is not an https URL, or it is too long.
    """
    device = current_device(request)
    if request.method == "DELETE":
        PushSubscription.objects.filter(device=device).delete()
        return {"ok": True}
    d = request.data
    endpoint = field(d, "endpoint")
    if not endpoint.startswith("https://") or len(endpoint) > 1000:
        raise ApiError(
            400, "bad_field", "endpoint must be an https URL", field="endpoint"
        )
    keys = field(d, "keys", dict)
    PushSubscription.objects.update_or_create(
        device=device,
        defaults={
            "endpoint": endpoint,
            "p256dh": field(keys, "p256dh"),
            "auth": field(keys, "auth"),
        },
    )
    return {"ok": True}


@api(methods=("POST",))
def reminders(request):
    """Keep the reminders that a device wrote before the time to send them.

    Each reminder is sealed to its recipient. The recipient and the person
    that sends are members of the same workspace.

    :param request: The HTTP request.
    :returns: ``ok`` and the number of reminders.
    :raises ApiError: If a reminder is not correct, or if the request is
        more than a limit. For example, a person is not a member, or a
        different person has the ID.
    """
    items = field(request.data, "reminders", list)
    # The number of reminders to other persons that are not for a queued
    # occurrence (review A.10, A.25).
    counted = 0
    # Find the members one time for the request, not for each reminder
    # (review C.4.14).
    members_of: dict[uuid.UUID, set] = {}
    ids = [field(item, "id", uuid.UUID) for item in items]
    with transaction.atomic():
        taken = set(
            Reminder.objects.filter(id__in=ids)
            .exclude(created_by=request.user)
            .values_list("id", flat=True)
        )
        for i, item in enumerate(items):
            ws = field(item, "workspace_id", uuid.UUID)
            recipient = field(item, "recipient", uuid.UUID)
            sealed = field(item, "sealed", bytes)
            send_at = field(item, "send_at", int)
            if len(sealed) > MAX_SEALED:
                raise ApiError(400, "too_large", f"reminder {i} is too long", index=i)
            if ws not in members_of:
                members_of[ws] = set(
                    Membership.objects.filter(workspace_id=ws, active=True).values_list(
                        "user_id", flat=True
                    )
                )
            members = members_of[ws]
            if request.user.id not in members or recipient not in members:
                raise ApiError(
                    403,
                    "not_a_member",
                    f"reminder {i}: the two persons must be members of the workspace",
                    index=i,
                )
            change_id = (
                field(item, "change_id", uuid.UUID)
                if item.get("change_id") is not None
                else None
            )
            queued = QueuedChange.objects.filter(
                workspace_id=ws, change_id=change_id, author=request.user.id
            )
            if change_id and not queued.exists():
                raise ApiError(
                    400,
                    "bad_field",
                    f"reminder {i}: the queue has no change of yours with that id",
                    index=i,
                )
            counted += recipient != request.user.id and not change_id
            reminder_id = ids[i]
            if reminder_id in taken:
                raise ApiError(
                    409,
                    "conflict",
                    f"reminder {i}: that id is for a different user",
                    index=i,
                )
            Reminder.objects.update_or_create(
                id=reminder_id,
                defaults={
                    "workspace_id": ws,
                    "recipient_id": recipient,
                    "created_by": request.user,
                    "sealed": sealed,
                    "send_at": from_ms(send_at),
                    "sent_at": None,
                    "change_id": change_id,
                },
            )
        # Count the reminders after all the checks (review A.19). If the
        # request is more than the limit, the transaction does not commit.
        for _ in range(counted):
            rate_limit(
                "reminders-sender",
                str(request.user.id),
                limit=MAX_REMINDERS_AN_HOUR,
                window_seconds=3600,
            )
        own = Reminder.objects.filter(
            created_by=request.user, recipient=request.user, sent_at__isnull=True
        ).count()
        if own > MAX_OWN_WAITING:
            raise ApiError(
                429,
                "too_many_reminders",
                f"a maximum of {MAX_OWN_WAITING} reminders to you can wait in "
                "the queue",
            )
    return {"ok": True, "count": len(items)}


@api(methods=("POST",))
def withdraw_reminders(request):
    """Remove the reminders that the user wrote and the server did not send.

    :param request: The HTTP request, with the reminder IDs in the body.
    :returns: The number of reminders that the view removed.
    """
    ids = [field({"id": x}, "id", uuid.UUID) for x in field(request.data, "ids", list)]
    n, _ = Reminder.objects.filter(
        id__in=ids, created_by=request.user, sent_at__isnull=True
    ).delete()
    return {"withdrawn": n}


def payload(reminder: Reminder) -> dict:
    """Make the push message for a reminder.

    :param reminder: The reminder.
    :returns: The message, with the sealed text in base64.
    """
    return {
        "t": "reminder",
        "id": str(reminder.id),
        "sealed": wire.b64e(bytes(reminder.sealed)),
    }
