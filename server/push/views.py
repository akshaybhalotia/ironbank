import uuid
from datetime import UTC, datetime

from django.db import transaction

from accounts.models import Device
from ironbank import wire
from ironbank.http import ApiError, api, field
from workspaces.models import Membership

from . import vapid
from .models import PushSubscription, Reminder

MAX_SEALED = 2048  # push services take at least 4 KB; base64 and JSON framing fit well within it


def _device(request) -> Device:
    device = Device.objects.filter(id=request.session.get("device_id"), user=request.user, revoked_at__isnull=True).first()
    if not device:
        raise ApiError(403, "unknown_device", "This device isn't registered. Sign in again.")
    return device


@api(auth=False)
def vapid_key(request):
    return {"public_key": vapid.public_key()}


@api(methods=("POST", "DELETE"))
def subscription(request):
    device = _device(request)
    if request.method == "DELETE":
        PushSubscription.objects.filter(device=device).delete()
        return {"ok": True}
    d = request.data
    endpoint = field(d, "endpoint")
    if not endpoint.startswith("https://") or len(endpoint) > 1000:
        raise ApiError(400, "bad_field", "endpoint must be an https URL", field="endpoint")
    keys = field(d, "keys", dict)
    PushSubscription.objects.update_or_create(
        device=device, defaults={"endpoint": endpoint, "p256dh": field(keys, "p256dh"), "auth": field(keys, "auth")}
    )
    return {"ok": True}


@api(methods=("POST",))
def reminders(request):
    """Queue reminders written ahead of time. Each is sealed to its recipient; recipients share the workspace."""
    items = field(request.data, "reminders", list)
    with transaction.atomic():
        for i, item in enumerate(items):
            ws = field(item, "workspace_id", uuid.UUID)
            recipient = field(item, "recipient", uuid.UUID)
            sealed = field(item, "sealed", bytes)
            send_at = field(item, "send_at", int)
            if len(sealed) > MAX_SEALED:
                raise ApiError(400, "too_large", f"reminder {i} is too long", index=i)
            members = set(Membership.objects.filter(workspace_id=ws, active=True).values_list("user_id", flat=True))
            if request.user.id not in members or recipient not in members:
                raise ApiError(403, "not_a_member", f"reminder {i}: both people must be members of the workspace", index=i)
            reminder_id = field(item, "id", uuid.UUID)
            if Reminder.objects.filter(id=reminder_id).exclude(created_by=request.user).exists():
                raise ApiError(409, "conflict", f"reminder {i}: that id belongs to someone else", index=i)
            Reminder.objects.update_or_create(
                id=reminder_id,
                defaults={
                    "workspace_id": ws,
                    "recipient_id": recipient,
                    "created_by": request.user,
                    "sealed": sealed,
                    "send_at": datetime.fromtimestamp(send_at / 1000, tz=UTC),
                    "sent_at": None,
                },
            )
    return {"ok": True, "count": len(items)}


@api(methods=("POST",))
def withdraw_reminders(request):
    ids = [field({"id": x}, "id", uuid.UUID) for x in field(request.data, "ids", list)]
    n, _ = Reminder.objects.filter(id__in=ids, created_by=request.user, sent_at__isnull=True).delete()
    return {"withdrawn": n}


def payload(reminder: Reminder) -> dict:
    return {"t": "reminder", "id": str(reminder.id), "sealed": wire.b64e(bytes(reminder.sealed))}
