import os
import time

from django.core.cache import cache
from django.test import TestCase

from ironbank import wire
from ironbank.testing import Member, post, stale_reauth


class DeviceTests(TestCase):
    def setUp(self):
        cache.clear()
        self.owner = Member("first-user")
        self.laptop = self.client_class()
        post(self.laptop, "signup", self.owner.signup_payload())
        # a second device, signed in with a passkey-style session but data still locked
        self.phone_member = Member("first-user", "Phone")
        self.phone = self.client_class()
        post(self.phone, "signin", self.owner.signin_payload(self.phone_member))

    def test_pairing_relay(self):
        secret = os.urandom(15)
        exchange_pk = bytes(self.phone_member.device_exchange.public_key)
        pid = post(
            self.phone,
            "pairing",
            {"exchange_pk": wire.b64e(exchange_pk), "mac": wire.b64e(wire.pairing_mac(secret, exchange_pk))},
        ).json()["id"]
        self.assertEqual(self.phone.get(f"/api/v1/pairing/{pid}").json(), {"status": "waiting"})
        waiting = self.laptop.get("/api/v1/pairing/waiting").json()["pairings"]
        self.assertEqual(wire.pairing_mac(secret, wire.b64d(waiting[0]["exchange_pk"])), wire.b64d(waiting[0]["mac"]))
        sealed = os.urandom(80)
        self.assertEqual(
            post(self.phone, f"pairing/{pid}", {"sealed_umk": wire.b64e(sealed), "mac": wire.b64e(os.urandom(32))}).json()[
                "error"
            ],
            "same_device",
        )
        stale_reauth(self.laptop)
        handover = {"sealed_umk": wire.b64e(sealed), "mac": wire.b64e(os.urandom(32))}
        self.assertEqual(post(self.laptop, f"pairing/{pid}", handover).json()["error"], "reauth_required", "D6")
        session = self.laptop.session
        session["reauth_at"] = time.time()
        session.save()
        post(self.laptop, f"pairing/{pid}", handover)
        got = self.phone.get(f"/api/v1/pairing/{pid}").json()
        self.assertEqual((got["status"], wire.b64d(got["sealed_umk"])), ("approved", sealed))
        self.assertEqual(self.phone.get(f"/api/v1/pairing/{pid}").status_code, 404, "collected once")

    def test_a_device_waiting_for_approval_says_so(self):
        exchange_pk = bytes(self.phone_member.device_exchange.public_key)
        post(self.phone, "pairing", {"exchange_pk": wire.b64e(exchange_pk), "mac": wire.b64e(os.urandom(32))})
        listed = {d["name"]: d["waiting_since"] for d in self.laptop.get("/api/v1/devices").json()["devices"]}
        self.assertIsNone(listed["Work laptop"])
        self.assertIsNotNone(listed["Phone"])

    def test_a_signed_revoke_entry_signs_the_device_out_too(self):
        """Even if POST devices/<id>/revoke didn't get through first."""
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
        revoke = self.owner.control(ws, "revoke-device", device_id=phone.device_id.bytes, lost=False)
        r = post(self.laptop, f"workspaces/{ws}/log", {"entries": [cert, revoke]})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(self.phone.get("/api/v1/me").json()["error"], "device_revoked")

    def test_revoke_needs_reauth_and_ends_the_session(self):
        phone_id = self.phone_member.device_id
        stale_reauth(self.laptop)
        self.assertEqual(post(self.laptop, f"devices/{phone_id}/revoke", {}).json()["error"], "reauth_required")
        post(self.laptop, "reauth", {"auth_key": wire.b64e(self.owner.auth_key)})
        self.assertEqual(post(self.laptop, f"devices/{phone_id}/revoke", {}).json(), {"ok": True})
        # the phone hears it was revoked (so it wipes its copy), unlike a session that merely expired
        r = self.phone.get("/api/v1/me")
        self.assertEqual((r.status_code, r.json()["error"]), (401, "device_revoked"))
        self.assertEqual(self.phone.get("/api/v1/me").json()["error"], "not_signed_in")
        names = [d["name"] for d in self.laptop.get("/api/v1/devices").json()["devices"]]
        self.assertEqual(names, ["Work laptop"])
        # and signing in again with the revoked device's id says so too
        r = post(self.phone, "signin", self.owner.signin_payload(self.phone_member))
        self.assertEqual((r.status_code, r.json()["error"]), (403, "device_revoked"))

    def test_api_responses_carry_the_csrf_token(self):
        token = self.laptop.get("/api/v1/me")["X-CSRFToken"]
        self.assertTrue(token)
        strict = self.client_class(enforce_csrf_checks=True)
        self.assertEqual(post(strict, "salt", {"username": "first-user"}).status_code, 403, "no token, no write")
        token = strict.get("/api/v1/setup")["X-CSRFToken"]
        r = strict.post(
            "/api/v1/salt", {"username": "first-user"}, content_type="application/json", headers={"X-CSRFToken": token}
        )
        self.assertEqual(r.status_code, 200)
