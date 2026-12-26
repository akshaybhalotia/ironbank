"""Test the set-up, the sign-up, the sign-in and the commands of accounts."""

import os
from unittest import mock

from django.core.cache import cache
from django.test import TestCase, override_settings

from accounts.models import ServerSettings, User
from tallybound import wire
from tallybound.testing import MIN_KDF, Member, post, stale_reauth


class SetupAndSignupTests(TestCase):
    """Test the set-up of a new server and the sign-up of accounts."""

    def setUp(self):
        cache.clear()

    def test_fresh_install_offers_the_first_account(self):
        r = self.client.get("/api/v1/setup")
        self.assertEqual(
            r.json(),
            {
                "first_account": True,
                "signups_open": True,
                "landing": True,
                "console": False,
            },
        )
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
        # 64 MiB was the minimum before 256 MiB.
        for memlimit in (8 * 1024 * 1024, 64 * 1024 * 1024):
            with self.subTest(memlimit=memlimit):
                payload = Member("new-user").signup_payload()
                payload["kdf"]["memlimit"] = memlimit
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
    """Test the salt, the sign-in, its limits and the reauth."""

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
        self.assertNotEqual(
            a.pop("challenge"),
            b.pop("challenge"),
            "a new challenge each time (review A.13)",
        )
        self.assertEqual(a, b)
        self.assertEqual(set(a) | {"challenge"}, set(real))
        self.assertEqual(len(wire.b64d(a["salt"])), 16)
        self.assertEqual(
            (a["opslimit"], a["memlimit"]), (real["opslimit"], real["memlimit"])
        )

    def test_signin_right_and_wrong(self):
        good = self.owner.signin_payload()
        r = post(self.client, "signin", good)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["umk_by_password"], self.signup["umk_by_password"])
        self.assertEqual(self.client.get("/api/v1/me").status_code, 200)

        bad = {**good, "auth_key": wire.b64e(os.urandom(32))}
        self.assertEqual(
            post(self.client_class(), "signin", bad).json()["error"],
            "wrong_credentials",
        )
        unknown = {**good, "username": "nobody-here"}
        self.assertEqual(
            post(self.client_class(), "signin", unknown).json()["error"],
            "wrong_credentials",
        )

    def test_failed_signins_lock_out_an_address_not_the_account(self):
        bad = {**self.owner.signin_payload(), "auth_key": wire.b64e(os.urandom(32))}
        codes = [
            post(
                self.client_class(REMOTE_ADDR="203.0.113.9"), "signin", bad
            ).status_code
            for _ in range(11)
        ]
        self.assertEqual(codes[:10], [401] * 10)
        self.assertEqual(codes[10], 429)
        good = {**bad, "auth_key": wire.b64e(self.owner.auth_key)}
        r = post(self.client_class(REMOTE_ADDR="198.51.100.7"), "signin", good)
        self.assertEqual(r.status_code, 200, "the owner, elsewhere, still signs in")

    def test_only_wrong_passwords_count_towards_the_per_username_limit(self):
        good = self.owner.signin_payload()
        bad = {
            **self.owner.signin_payload(device=Member("guesser")),
            "auth_key": wire.b64e(os.urandom(32)),
        }
        with mock.patch("accounts.views.SIGNIN_USER_LIMIT", 3):
            for i in range(4):
                self.assertEqual(
                    post(
                        self.client_class(REMOTE_ADDR=f"198.51.100.{i}"), "signin", good
                    ).status_code,
                    200,
                )
            codes = [
                post(
                    self.client_class(REMOTE_ADDR=f"203.0.113.{i}"), "signin", bad
                ).status_code
                for i in range(4)
            ]
            self.assertEqual(
                codes,
                [401, 401, 401, 429],
                "right passwords didn't count; three wrong ones did",
            )
            elsewhere = self.owner.signin_payload(device=Member("new-phone"))
            new = post(
                self.client_class(REMOTE_ADDR="198.51.100.9"), "signin", elsewhere
            )
            self.assertEqual(
                new.status_code, 429, "a new device waits, even with the right password"
            )
            claimed = post(
                self.client_class(REMOTE_ADDR="203.0.113.20"), "signin", good
            )
            self.assertEqual(
                claimed.status_code,
                429,
                "a known device's ID alone doesn't get past (review A.13)",
            )
            c = self.client_class(REMOTE_ADDR="198.51.100.10")
            proven = self.owner.proven_signin_payload(c)
            self.assertEqual(
                post(c, "signin", proven).status_code,
                200,
                "a device that signs the challenge still signs in",
            )
            self.assertEqual(
                post(c, "signin", proven).status_code, 429, "a challenge works once"
            )

    def test_me_needs_a_session(self):
        self.assertEqual(self.client_class().get("/api/v1/me").status_code, 401)

    def test_reauth(self):
        c = self.client_class()
        post(c, "signin", self.owner.signin_payload())
        self.assertEqual(
            post(c, "reauth", {"auth_key": wire.b64e(os.urandom(32))}).status_code, 401
        )
        self.assertEqual(self.owner.reauth(c).status_code, 200)


class ConsoleAndResetTests(TestCase):
    """Test the server commands, the ``reset_signin`` link and the password."""

    def setUp(self):
        cache.clear()
        self.owner = Member("first-user")
        post(self.client_class(), "signup", self.owner.signup_payload())

    def run_command(self, *args):
        """Run a Django management command and get its output.

        :param args: The name of the command and its arguments.
        :returns: The standard output of the command, without the spaces at
            the two ends.
        """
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
            "kdf": {"salt": wire.b64e(os.urandom(16)), **MIN_KDF},
            "auth_key": wire.b64e(new_key),
            "device": Member("first-user", "New phone").device_payload(),
        }
        r = post(self.client, "reset-signin", payload)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIsNone(
            r.json()["umk_by_password"],
            "the old locked copy no longer matches the password",
        )
        self.assertEqual(
            post(self.client_class(), "reset-signin", payload).json()["error"],
            "bad_link",
        )
        # Lock the master key again with the new password. The session that
        # is signed in sends the request.
        r = post(
            self.client,
            "password",
            {**payload, "umk_by_password": wire.b64e(os.urandom(72))},
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIsNotNone(r.json()["umk_by_password"])
        self.assertEqual(
            self.client.get("/api/v1/me").status_code,
            200,
            "still signed in on this device",
        )

    def test_password_change_needs_recent_reauth(self):
        c = self.client_class()
        post(c, "signin", self.owner.signin_payload())
        stale_reauth(c)
        body = {
            "kdf": {"salt": wire.b64e(os.urandom(16)), **MIN_KDF},
            "auth_key": wire.b64e(os.urandom(32)),
            "umk_by_password": wire.b64e(os.urandom(72)),
        }
        self.assertEqual(post(c, "password", body).json()["error"], "reauth_required")

    def test_server_report_shows_metadata_only(self):
        report = self.run_command("server_report")
        self.assertIn("first-user", report)
        self.assertIn("personal", report)
