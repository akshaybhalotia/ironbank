"""Give the views for signed-in devices.

The views show the list of devices and revoke a device. They also send the
data of a pairing, which gives approval to a new device.
"""

import uuid

from django.utils import timezone

from push import alerts
from tallybound import wire
from tallybound.http import ApiError, api, field, key32

from .models import Device, Pairing
from .views import require_recent_reauth


def current_device(request) -> Device:
    """Find the device that sends the request.

    :param request: The HTTP request.
    :returns: The device of the session, if the user did not revoke it.
    :raises ApiError: If the session has no device that is not revoked.
    """
    device = Device.objects.filter(
        id=request.session.get("device_id"), user=request.user, revoked_at__isnull=True
    ).first()
    if not device:
        raise ApiError(
            403,
            "unknown_device",
            "This server does not know this device. Sign in again.",
        )
    return device


@api()
def devices(request):
    """Show the devices of the user that are not revoked.

    :param request: The HTTP request.
    :returns: The list of devices, in the sequence that the user added them.
        Each device shows if it waits for a pairing approval, and the time
        when it started to wait.
    """
    current = request.session.get("device_id")
    rows = Device.objects.filter(user=request.user, revoked_at__isnull=True).order_by(
        "created_at"
    )
    # The devices that wait for a pairing approval, and the time when each
    # started to wait.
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
    """Revoke one of the devices of the user and stop its sessions.

    The user must do a check of the password or passkey a short time before
    (D6).

    The app also sends a signed revoke-device entry to each workspace. If the
    device is missing (for example, a thief has it), the app then replaces
    the keys of the user. It also makes new keys for all workspaces (D7).

    :param request: The HTTP request.
    :param device_id: The ID of the device to revoke.
    :returns: ``{"ok": True}``.
    :raises ApiError: If the user has no device with this ID that is not
        revoked.
    """
    require_recent_reauth(request)
    device = Device.objects.filter(
        id=device_id, user=request.user, revoked_at__isnull=True
    ).first()
    if not device:
        raise ApiError(404, "not_found", "Tallybound cannot find that device.")
    device.revoked_at = timezone.now()
    device.save(update_fields=["revoked_at"])
    # Only the first sign-out of the device sends the notification. This
    # view or a signed entry can be first. A signed entry that comes later
    # finds the device signed out, and sends nothing. The device that does
    # the revoke does not get the notification.
    alerts.after_commit(
        "device-signed-out",
        [request.user.id],
        except_device=request.session.get("device_id"),
    )
    # The session of the device stops at its next request. The middleware in
    # Tallybound gives the error code ``device_revoked``.
    return {"ok": True}


@api(methods=("POST",))
def pairing_start(request):
    """Start a pairing for the new device.

    The new device is signed in, but its data is locked. It sends its
    exchange key and a MAC of this key. The MAC uses the secret that the new
    device shows on its screen.

    :param request: The HTTP request.
    :returns: The ID of the pairing.
    """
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
    # The new device does not have a push subscription at this time.
    alerts.after_commit("device-waiting", [request.user.id])
    return {"id": str(p.id)}


@api(methods=("GET",))
def pairing_waiting(request):
    """Show the pairings that a different device of the user can give
    approval for.

    That device does a check of the MAC with the secret that the user typed,
    or that the camera read.

    :param request: The HTTP request.
    :returns: The list of pairings, with the exchange key and the MAC of each.
    """
    current_device(request)
    # The list does not include a device that signed out after it started the
    # pairing.
    rows = Pairing.waiting(request.user)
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
    """Send the master key to the new device through a pairing.

    A device that the user signed in before sends a ``POST``. It gives the
    master key, sealed to the new device. The new device sends a ``GET`` to
    get the sealed key.

    :param request: The HTTP request.
    :param pairing_id: The ID of the pairing.
    :returns: ``ok`` for a ``POST``. For a ``GET``, the status. If a device
        approved the pairing, also the sealed key and the MAC. The server then
        removes the pairing.
    :raises ApiError: If the pairing is not there or it expired, or if an
        incorrect device sends the request.
    """
    p = Pairing.objects.filter(
        id=pairing_id, user=request.user, created_at__gt=timezone.now() - Pairing.TTL
    ).first()
    if not p:
        raise ApiError(
            404,
            "not_found",
            "This approval is out of date. Start again on the new device.",
        )
    me = current_device(request)
    if request.method == "POST":
        if me.id == p.device_id:
            raise ApiError(
                400, "same_device", "Approve this request on a different device."
            )
        # The device gives the master key. Thus, the user must do a check of
        # the password or passkey a short time before (D6).
        require_recent_reauth(request)
        p.sealed_umk = field(request.data, "sealed_umk", bytes)
        p.sealed_mac = key32(request.data, "mac")
        p.save(update_fields=["sealed_umk", "sealed_mac"])
        return {"ok": True}
    if me.id != p.device_id:
        raise ApiError(403, "not_this_device", "Only the new device can get this.")
    if p.sealed_umk is None or p.sealed_mac is None:
        return {"status": "waiting"}
    out = {
        "status": "approved",
        "sealed_umk": wire.b64e(bytes(p.sealed_umk)),
        "mac": wire.b64e(bytes(p.sealed_mac)),
    }
    # The new device can get the key only one time.
    p.delete()
    return out
