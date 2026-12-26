"""Test the passkeys: add, sign in, reauth and remove the password."""

from django.core.cache import cache
from django.test import TestCase

from tallybound.testing import Member, SoftAuthenticator, post


class PasskeyTests(TestCase):
    """Test the passkeys of an account, with a software authenticator."""

    def setUp(self):
        cache.clear()
        self.owner = Member("first-user")
        self.c = self.client_class()
        post(self.c, "signup", self.owner.signup_payload())
        self.authenticator = SoftAuthenticator()

    def add_passkey(self):
        """Add a passkey to the account, and make sure that it is accepted."""
        options = post(self.c, "passkeys/register/options", {}).json()
        r = post(
            self.c,
            "passkeys/register",
            {
                "name": "Laptop passkey",
                "credential": self.authenticator.create(options),
            },
        )
        self.assertEqual(r.json(), {"ok": True}, r.content)

    def passkey_signin(self, client, device_member):
        """Sign in with the passkey on a device.

        :param client: The test client of the device.
        :param device_member: The member that holds the keys of the device.
        :returns: The response of the server.
        """
        options = post(client, "passkeys/signin/options", {}).json()
        return post(
            client,
            "passkeys/signin",
            {
                "credential": self.authenticator.get(options, self.owner.user_id.bytes),
                "device": device_member.device_payload(),
            },
        )

    def test_add_then_sign_in_on_a_new_device(self):
        self.add_passkey()
        phone = self.client_class()
        r = self.passkey_signin(phone, Member("first-user", "Phone"))
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["username"], "first-user")
        self.assertEqual(phone.get("/api/v1/me").status_code, 200)

    def test_replayed_assertion_refused(self):
        self.add_passkey()
        phone = self.client_class()
        options = post(phone, "passkeys/signin/options", {}).json()
        assertion = self.authenticator.get(options, self.owner.user_id.bytes)
        body = {
            "credential": assertion,
            "device": Member("first-user", "Phone").device_payload(),
        }
        self.assertEqual(post(phone, "passkeys/signin", body).status_code, 200)
        self.assertEqual(
            post(phone, "passkeys/signin", body).json()["error"], "challenge_expired"
        )

    def test_reauth_with_passkey(self):
        self.add_passkey()
        options = post(self.c, "passkeys/reauth/options", {}).json()
        self.assertEqual(
            post(
                self.c,
                "passkeys/reauth",
                {"credential": self.authenticator.get(options)},
            ).json(),
            {"ok": True},
        )

    def test_become_passkey_only(self):
        self.assertEqual(
            post(self.c, "password/remove", {}).json()["error"], "last_sign_in_method"
        )
        self.add_passkey()
        r = post(self.c, "password/remove", {})
        self.assertEqual(
            (r.json()["has_password"], r.json()["umk_by_password"]), (False, None)
        )
        bad = post(self.client_class(), "signin", self.owner.signin_payload())
        self.assertEqual(bad.json()["error"], "wrong_credentials")
        passkey_id = self.c.get("/api/v1/passkeys").json()["passkeys"][0]["id"]
        self.assertEqual(
            post(self.c, f"passkeys/{passkey_id}/remove", {}).json()["error"],
            "last_sign_in_method",
        )
