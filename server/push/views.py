import uuid

from django.db import transaction

from accounts.devices import current_device
from ironbank import wire
from ironbank.http import ApiError, api, field, from_ms, rate_limit
from workspaces.models import Membership, QueuedChange

from . import vapid
from .models import PushSubscription, Reminder

# push services take at least 4 KB; base64 and JSON framing fit well within it
MAX_SEALED = 2048
MAX_REMINDERS_AN_HOUR = 30  # per sender, to others
# unsent reminders to yourself: written 60 days ahead, so not limited by the
# hour (step 4, PR 4)
MAX_OWN_WAITING = 2000


@api(auth=False)
def vapid_key(request):
    return {"public_key": vapid.public_key()}


@api(methods=("POST", "DELETE"))
def subscription(request):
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
    """Queue reminders written ahead of time. Each is sealed to its recipient;
    recipients share the workspace."""
    items = field(request.data, "reminders", list)
    counted = 0  # to someone else, and not a queued occurrence's (review A.10, A.25)
    # Looked up once for the request, not per reminder (review C.4.14).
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
                    f"reminder {i}: both people must be members of the workspace",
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
                    f"reminder {i}: that occurrence isn't one of yours in the queue",
                    index=i,
                )
            counted += recipient != request.user.id and not change_id
            reminder_id = ids[i]
            if reminder_id in taken:
                raise ApiError(
                    409,
                    "conflict",
                    f"reminder {i}: that id belongs to someone else",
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
        # Counted once checked (review A.19); a refusal rolls the request back.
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
                f"at most {MAX_OWN_WAITING} reminders to yourself can wait to be sent",
            )
    return {"ok": True, "count": len(items)}


@api(methods=("POST",))
def withdraw_reminders(request):
    ids = [field({"id": x}, "id", uuid.UUID) for x in field(request.data, "ids", list)]
    n, _ = Reminder.objects.filter(
        id__in=ids, created_by=request.user, sent_at__isnull=True
    ).delete()
    return {"withdrawn": n}


def payload(reminder: Reminder) -> dict:
    return {
        "t": "reminder",
        "id": str(reminder.id),
        "sealed": wire.b64e(bytes(reminder.sealed)),
    }
