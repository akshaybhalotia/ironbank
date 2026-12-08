import os

from django.core.cache import cache
from django.test import TestCase, override_settings

from accounts.models import ServerSettings, User
from ironbank import wire
from ironbank.testing import Member


def post(client, path, data):
    return client.post(f"/api/v1/{path}", data, content_type="application/json")


class SetupAndSignupTests(TestCase):
    def setUp(self):
        cache.clear()

    def test_fresh_install_offers_the_first_account(self):
        r = self.client.get("/api/v1/setup")
        self.assertEqual(r.json(), {"first_account": True, "signups_open": True})
        self.assertIn("csrftoken", r.cookies)

    def test_first_account_then_signups_follow_the_setting(self):
        owner = Member("first-user")
        r = post(self.client, "signup", owner.signup_payload())
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body["username"], "first-user")
        self.assertEqual([w["kind"] for w in body["workspaces"]], ["personal"])
        self.assertEqual(body["workspaces"][0]["last_seq"], 2)

        other = Member("second-user")
        r = post(self.client_class(), "signup", other.signup_payload())
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json()["error"], "signups_closed")

        ServerSettings.objects.create(allow_signups=True)
        r = post(self.client_class(), "signup", other.signup_payload())
        self.assertEqual(r.status_code, 200, r.content)

    @override_settings(ALLOW_SIGNUPS_DEFAULT=True)
    def test_username_taken(self):
        post(self.client, "signup", Member("taken-name").signup_payload())
        r = post(self.client_class(), "signup", Member("Taken-Name").signup_payload())
        self.assertEqual(r.status_code, 409)

    def test_weak_kdf_refused(self):
        payload = Member("new-user").signup_payload()
        payload["kdf"]["memlimit"] = 8 * 1024 * 1024
        r = post(self.client, "signup", payload)
        self.assertEqual(r.json()["error"], "weak_kdf")
        self.assertFalse(User.objects.exists())

    def test_personal_workspace_must_be_signed_with_the_accounts_keys(self):
        someone, impostor = Member("new-user"), Member("impostor")
        payload = someone.signup_payload()
        payload["identity_pk"] = wire.b64e(bytes(impostor.identity.verify_key))
        r = post(self.client, "signup", payload)
        self.assertEqual(r.json()["error"], "bad_personal_workspace")
        self.assertFalse(User.objects.exists())

    def test_server_stores_a_hash_not_the_sign_in_key(self):
        owner = Member("first-user")
        post(self.client, "signup", owner.signup_payload())
        user = User.objects.get()
        self.assertTrue(user.password.startswith("argon2$"))
        self.assertNotIn(wire.b64e(owner.auth_key), user.password)


class SaltAndSigninTests(TestCase):
    def setUp(self):
        cache.clear()
        self.owner = Member("first-user")
        self.signup = self.owner.signup_payload()
        post(self.client_class(), "signup", self.signup)

    def test_real_salt(self):
        r = post(self.client, "salt", {"username": "first-user"})
        self.assertEqual(r.json()["salt"], self.signup["kdf"]["salt"])

    def test_made_up_salt_looks_real_and_is_stable(self):
        a = post(self.client, "salt", {"username": "nobody-here"}).json()
        b = post(self.client, "salt", {"username": "nobody-here"}).json()
        real = post(self.client, "salt", {"username": "first-user"}).json()
        self.assertEqual(a, b)
        self.assertEqual(set(a), set(real))
        self.assertEqual(len(wire.b64d(a["salt"])), 16)
        self.assertEqual((a["opslimit"], a["memlimit"]), (real["opslimit"], real["memlimit"]))

    def test_signin_right_and_wrong(self):
        good = {"username": "first-user", "auth_key": wire.b64e(self.owner.auth_key), "device": self.owner.device_payload()}
        r = post(self.client, "signin", good)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["umk_by_password"], self.signup["umk_by_password"])
        self.assertEqual(self.client.get("/api/v1/me").status_code, 200)

        bad = {**good, "auth_key": wire.b64e(os.urandom(32))}
        self.assertEqual(post(self.client_class(), "signin", bad).json()["error"], "wrong_credentials")
        unknown = {**good, "username": "nobody-here"}
        self.assertEqual(post(self.client_class(), "signin", unknown).json()["error"], "wrong_credentials")

    def test_failed_signins_lock_out_an_address_not_the_account(self):
        bad = {"username": "first-user", "auth_key": wire.b64e(os.urandom(32)), "device": self.owner.device_payload()}
        codes = [post(self.client_class(REMOTE_ADDR="203.0.113.9"), "signin", bad).status_code for _ in range(11)]
        self.assertEqual(codes[:10], [401] * 10)
        self.assertEqual(codes[10], 429)
        good = {**bad, "auth_key": wire.b64e(self.owner.auth_key)}
        r = post(self.client_class(REMOTE_ADDR="198.51.100.7"), "signin", good)
        self.assertEqual(r.status_code, 200, "the owner, elsewhere, still signs in")

    def test_me_needs_a_session(self):
        self.assertEqual(self.client_class().get("/api/v1/me").status_code, 401)

    def test_reauth(self):
        c = self.client_class()
        post(
            c,
            "signin",
            {"username": "first-user", "auth_key": wire.b64e(self.owner.auth_key), "device": self.owner.device_payload()},
        )
        self.assertEqual(post(c, "reauth", {"auth_key": wire.b64e(os.urandom(32))}).status_code, 401)
        self.assertEqual(post(c, "reauth", {"auth_key": wire.b64e(self.owner.auth_key)}).status_code, 200)


class ConsoleAndResetTests(TestCase):
    def setUp(self):
        cache.clear()
        self.owner = Member("first-user")
        post(self.client_class(), "signup", self.owner.signup_payload())

    def run_command(self, *args):
        from io import StringIO

        from django.core.management import call_command

        out, err = StringIO(), StringIO()
        call_command(*args, stdout=out, stderr=err)
        return out.getvalue().strip()

    def test_signups_switch(self):
        self.assertIn("closed", self.run_command("signups"))
        self.assertIn("open", self.run_command("signups", "on"))
        self.assertTrue(self.client.get("/api/v1/setup").json()["signups_open"])
        self.assertIn("closed", self.run_command("signups", "off"))

    def test_reset_link_works_once_and_needs_unlocking_again(self):
        link = self.run_command("reset_signin", "first-user")
        token = link.split("#", 1)[1]
        new_key = os.urandom(32)
        payload = {
            "token": token,
            "kdf": {"salt": wire.b64e(os.urandom(16)), "opslimit": 3, "memlimit": 64 * 1024 * 1024},
            "auth_key": wire.b64e(new_key),
            "device": Member("first-user", "New phone").device_payload(),
        }
        r = post(self.client, "reset-signin", payload)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIsNone(r.json()["umk_by_password"], "the old locked copy no longer matches the password")
        self.assertEqual(post(self.client_class(), "reset-signin", payload).json()["error"], "bad_link")
        # re-lock the master key with the new password, from the signed-in session
        r = post(self.client, "password", {**payload, "umk_by_password": wire.b64e(os.urandom(72))})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIsNotNone(r.json()["umk_by_password"])
        self.assertEqual(self.client.get("/api/v1/me").status_code, 200, "still signed in on this device")

    def test_password_change_needs_recent_reauth(self):
        import time as _time

        c = self.client_class()
        post(
            c,
            "signin",
            {"username": "first-user", "auth_key": wire.b64e(self.owner.auth_key), "device": self.owner.device_payload()},
        )
        session = c.session
        session["reauth_at"] = _time.time() - 3600
        session.save()
        body = {
            "kdf": {"salt": wire.b64e(os.urandom(16)), "opslimit": 3, "memlimit": 64 * 1024 * 1024},
            "auth_key": wire.b64e(os.urandom(32)),
            "umk_by_password": wire.b64e(os.urandom(72)),
        }
        self.assertEqual(post(c, "password", body).json()["error"], "reauth_required")

    def test_server_report_shows_metadata_only(self):
        report = self.run_command("server_report")
        self.assertIn("first-user", report)
        self.assertIn("personal", report)
