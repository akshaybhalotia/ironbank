"""Test the devices of an account: pairing, notifications, revoke and CSRF."""

import os
import time
from unittest import mock

from django.core.cache import cache
from django.test import TestCase
from django.utils import timezone

from accounts.models import Device
from tallybound import wire
from tallybound.testing import Member, post, stale_reauth


class DeviceTests(TestCase):
    """Test the pairing, the list and the sign-out of devices."""

    def setUp(self):
        cache.clear()
        self.owner = Member("first-user")
        self.laptop = self.client_class()
        post(self.laptop, "signup", self.owner.signup_payload())
        # Sign in one more device. It has a session as after a passkey sign-in,
        # but its data stays locked.
        self.phone_member = Member("first-user", "Phone")
        self.phone = self.client_class()
        post(self.phone, "signin", self.owner.signin_payload(self.phone_member))

    def test_pairing_relay(self):
        secret = os.urandom(15)
        exchange_pk = bytes(self.phone_member.device_exchange.public_key)
        pid = post(
            self.phone,
            "pairing",
            {
                "exchange_pk": wire.b64e(exchange_pk),
                "mac": wire.b64e(wire.pairing_mac(secret, exchange_pk)),
            },
        ).json()["id"]
        self.assertEqual(
            self.phone.get(f"/api/v1/pairing/{pid}").json(), {"status": "waiting"}
        )
        waiting = self.laptop.get("/api/v1/pairing/waiting").json()["pairings"]
        self.assertEqual(
            wire.pairing_mac(secret, wire.b64d(waiting[0]["exchange_pk"])),
            wire.b64d(waiting[0]["mac"]),
        )
        sealed = os.urandom(80)
        self.assertEqual(
            post(
                self.phone,
                f"pairing/{pid}",
                {"sealed_umk": wire.b64e(sealed), "mac": wire.b64e(os.urandom(32))},
            ).json()["error"],
            "same_device",
        )
        stale_reauth(self.laptop)
        handover = {"sealed_umk": wire.b64e(sealed), "mac": wire.b64e(os.urandom(32))}
        self.assertEqual(
            post(self.laptop, f"pairing/{pid}", handover).json()["error"],
            "reauth_required",
            "D6",
        )
        session = self.laptop.session
        session["reauth_at"] = time.time()
        session.save()
        post(self.laptop, f"pairing/{pid}", handover)
        got = self.phone.get(f"/api/v1/pairing/{pid}").json()
        self.assertEqual(
            (got["status"], wire.b64d(got["sealed_umk"])), ("approved", sealed)
        )
        self.assertEqual(
            self.phone.get(f"/api/v1/pairing/{pid}").status_code, 404, "collected once"
        )

    def test_a_signed_out_devices_pairing_isnt_offered(self):
        exchange_pk = bytes(self.phone_member.device_exchange.public_key)
        mac = wire.b64e(wire.pairing_mac(os.urandom(15), exchange_pk))
        post(self.phone, "pairing", {"exchange_pk": wire.b64e(exchange_pk), "mac": mac})
        Device.objects.filter(id=self.phone_member.device_id).update(
            revoked_at=timezone.now()
        )
        self.assertEqual(
            self.laptop.get("/api/v1/pairing/waiting").json()["pairings"], []
        )

    def test_a_device_waiting_for_approval_says_so(self):
        exchange_pk = bytes(self.phone_member.device_exchange.public_key)
        post(
            self.phone,
            "pairing",
            {"exchange_pk": wire.b64e(exchange_pk), "mac": wire.b64e(os.urandom(32))},
        )
        listed = {
            d["name"]: d["waiting_since"]
            for d in self.laptop.get("/api/v1/devices").json()["devices"]
        }
        self.assertIsNone(listed["Work laptop"])
        self.assertIsNotNone(listed["Phone"])

    def alerts(self, act):
        """Find the notifications that a step sends after the commit.

        :param act: The step to do, as a function without parameters.
        :returns: For each notification, a group of 3 items: the user ID, the
            type, and the device that does not get the notification.
        """
        with (
            mock.patch("push.send.to_user") as to_user,
            self.captureOnCommitCallbacks(execute=True),
        ):
            act()
        return [
            (str(c.args[0]), c.args[1]["t"], c.kwargs.get("except_device"))
            for c in to_user.call_args_list
        ]

    def test_a_waiting_device_is_listed_for_the_other_devices_and_alerts_them(self):
        exchange_pk = bytes(self.phone_member.device_exchange.public_key)

        def start():
            """Send a pairing request from the phone.

            :returns: The response of the server.
            """
            return post(
                self.phone,
                "pairing",
                {
                    "exchange_pk": wire.b64e(exchange_pk),
                    "mac": wire.b64e(os.urandom(32)),
                },
            )

        self.assertEqual(
            self.alerts(start), [(str(self.owner.user_id), "device-waiting", None)]
        )
        waiting = self.laptop.get("/api/v1/me").json()["waiting_devices"]
        self.assertEqual(
            [(w["id"], w["name"]) for w in waiting],
            [(str(self.phone_member.device_id), "Phone")],
        )
        self.assertTrue(waiting[0]["pairing"], "each wait is its own notification")

    def test_signing_a_device_out_alerts_once(self):
        """Test that only the first sign-out of a device sends a notification.

        The request and the signed entries each sign out the device. Only the
        first sends a notification. The device that does the sign-out does not
        get the notification.
        """
        ws, phone = self.owner.personal_id, self.phone_member
        self.owner.reauth(self.laptop)
        sent = self.alerts(
            lambda: post(self.laptop, f"devices/{phone.device_id}/revoke", {})
        )
        self.assertEqual(
            sent,
            [(str(self.owner.user_id), "device-signed-out", str(self.owner.device_id))],
        )
        cert = self.owner.control(
            ws,
            "device",
            device_id=phone.device_id.bytes,
            sign_pk=bytes(phone.device_sign.verify_key),
            exchange_pk=bytes(phone.device_exchange.public_key),
            notify_pk=bytes(phone.notify.public_key),
            name="Phone",
        )
        revoke = self.owner.control(
            ws, "revoke-device", device_id=phone.device_id.bytes, lost=False
        )
        self.assertEqual(
            self.alerts(
                lambda: post(
                    self.laptop, f"workspaces/{ws}/log", {"entries": [cert, revoke]}
                )
            ),
            [],
        )

    def test_a_signed_revoke_entry_signs_the_device_out_too(self):
        """Test that the signed entry alone can sign out the device.

        This is necessary if ``POST devices/<id>/revoke`` did not get to the
        server first.
        """
        ws, phone = self.owner.personal_id, self.phone_member
        cert = self.owner.control(
            ws,
            "device",
            device_id=phone.device_id.bytes,
            sign_pk=bytes(phone.device_sign.verify_key),
            exchange_pk=bytes(phone.device_exchange.public_key),
            notify_pk=bytes(phone.notify.public_key),
            name="Phone",
        )
        revoke = self.owner.control(
            ws, "revoke-device", device_id=phone.device_id.bytes, lost=False
        )
        self.assertEqual(
            post(self.phone, f"workspaces/{ws}/log", {"entries": [cert]}).status_code,
            200,
            "a device certifies itself",
        )
        r = post(self.laptop, f"workspaces/{ws}/log", {"entries": [revoke]})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(self.phone.get("/api/v1/me").json()["error"], "device_revoked")

    def test_revoke_needs_reauth_and_ends_the_session(self):
        phone_id = self.phone_member.device_id
        stale_reauth(self.laptop)
        self.assertEqual(
            post(self.laptop, f"devices/{phone_id}/revoke", {}).json()["error"],
            "reauth_required",
        )
        self.owner.reauth(self.laptop)
        self.assertEqual(
            post(self.laptop, f"devices/{phone_id}/revoke", {}).json(), {"ok": True}
        )
        # The server tells the phone that its access is revoked. Then the phone
        # erases its copy. A session that only expired does not get
        # this error.
        r = self.phone.get("/api/v1/me")
        self.assertEqual((r.status_code, r.json()["error"]), (401, "device_revoked"))
        self.assertEqual(self.phone.get("/api/v1/me").json()["error"], "not_signed_in")
        names = [
            d["name"] for d in self.laptop.get("/api/v1/devices").json()["devices"]
        ]
        self.assertEqual(names, ["Work laptop"])
        # A new sign-in with the ID of the revoked device gets the same error.
        r = post(self.phone, "signin", self.owner.signin_payload(self.phone_member))
        self.assertEqual((r.status_code, r.json()["error"]), (403, "device_revoked"))

    def test_api_responses_carry_the_csrf_token(self):
        token = self.laptop.get("/api/v1/me")["X-CSRFToken"]
        self.assertTrue(token)
        strict = self.client_class(enforce_csrf_checks=True)
        self.assertEqual(
            post(strict, "salt", {"username": "first-user"}).status_code,
            403,
            "no token, no write",
        )
        token = strict.get("/api/v1/setup")["X-CSRFToken"]
        r = strict.post(
            "/api/v1/salt",
            {"username": "first-user"},
            content_type="application/json",
            headers={"X-CSRFToken": token},
        )
        self.assertEqual(r.status_code, 200)
