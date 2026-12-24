"""Signed-in devices: list, revoke, and the pairing relay for approving a new
device."""

import uuid

from django.utils import timezone

from ironbank import wire
from ironbank.http import ApiError, api, field, key32
from push import alerts

from .models import Device, Pairing
from .views import require_recent_reauth


def current_device(request) -> Device:
    device = Device.objects.filter(
        id=request.session.get("device_id"), user=request.user, revoked_at__isnull=True
    ).first()
    if not device:
        raise ApiError(
            403, "unknown_device", "This device isn't registered. Sign in again."
        )
    return device


@api()
def devices(request):
    current = request.session.get("device_id")
    rows = Device.objects.filter(user=request.user, revoked_at__isnull=True).order_by(
        "created_at"
    )
    # and since when
    waiting = dict(Pairing.waiting(request.user).values_list("device_id", "created_at"))
    return {
        "devices": [
            {
                "id": str(d.id),
                "name": d.name,
                "created_at": d.created_at.isoformat(),
                "last_seen_at": d.last_seen_at.isoformat(),
                "this_device": str(d.id) == current,
                "waiting_since": waiting[d.id].isoformat() if d.id in waiting else None,
            }
            for d in rows
        ]
    }


@api(methods=("POST",))
def revoke(request, device_id):
    """Revoke one of your devices (needs a recent password or passkey check,
    D6) and end its sessions.

    The app also posts a signed revoke-device entry in each workspace; if the
    device was lost or stolen it then replaces the user's keys and rotates
    every workspace (D7).
    """
    require_recent_reauth(request)
    device = Device.objects.filter(
        id=device_id, user=request.user, revoked_at__isnull=True
    ).first()
    if not device:
        raise ApiError(404, "not_found", "No such device.")
    device.revoked_at = timezone.now()
    device.save(update_fields=["revoked_at"])
    # Once (the signed entries find it signed out), and not to the device doing
    # it.
    alerts.after_commit(
        "device-signed-out",
        [request.user.id],
        except_device=request.session.get("device_id"),
    )
    # Its session ends on its next request: the middleware in ironbank
    # answers device_revoked.
    return {"ok": True}


@api(methods=("POST",))
def pairing_start(request):
    """The new device (signed in, data still locked) offers its exchange key,
    MACed with the secret it displays."""
    device = current_device(request)
    Pairing.objects.filter(
        user=request.user, created_at__lt=timezone.now() - Pairing.TTL
    ).delete()
    p = Pairing.objects.create(
        id=uuid.uuid4(),
        user=request.user,
        device=device,
        exchange_pk=key32(request.data, "exchange_pk"),
        mac=key32(request.data, "mac"),
    )
    # the new device has no subscription yet
    alerts.after_commit("device-waiting", [request.user.id])
    return {"id": str(p.id)}


@api(methods=("GET",))
def pairing_waiting(request):
    """For an existing device: pairings to approve. It checks the MAC with the
    secret the user typed or scanned."""
    current_device(request)
    rows = Pairing.waiting(request.user)  # not from a device signed out since
    return {
        "pairings": [
            {
                "id": str(p.id),
                "device_name": p.device.name,
                "exchange_pk": wire.b64e(bytes(p.exchange_pk)),
                "mac": wire.b64e(bytes(p.mac)),
            }
            for p in rows.select_related("device")
        ]
    }


@api(methods=("GET", "POST"))
def pairing(request, pairing_id):
    """POST (existing device): hand over the master key, sealed to the new
    device. GET (new device): collect it."""
    p = Pairing.objects.filter(
        id=pairing_id, user=request.user, created_at__gt=timezone.now() - Pairing.TTL
    ).first()
    if not p:
        raise ApiError(
            404,
            "not_found",
            "This approval has expired. Start again on the new device.",
        )
    me = current_device(request)
    if request.method == "POST":
        if me.id == p.device_id:
            raise ApiError(400, "same_device", "Approve from another of your devices.")
        require_recent_reauth(request)  # D6: handing over the master key
        p.sealed_umk = field(request.data, "sealed_umk", bytes)
        p.sealed_mac = key32(request.data, "mac")
        p.save(update_fields=["sealed_umk", "sealed_mac"])
        return {"ok": True}
    if me.id != p.device_id:
        raise ApiError(403, "not_this_device", "Only the new device collects this.")
    if p.sealed_umk is None or p.sealed_mac is None:
        return {"status": "waiting"}
    out = {
        "status": "approved",
        "sealed_umk": wire.b64e(bytes(p.sealed_umk)),
        "mac": wire.b64e(bytes(p.sealed_mac)),
    }
    p.delete()  # collected once
    return out
