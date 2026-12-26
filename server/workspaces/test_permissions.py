"""Test the permissions of the members of a workspace.

The tests show who can give keys to members, and which entries in the Log
must have a new password check. They also test other limits of the
permissions.
"""

import os
import time
import uuid
from datetime import timedelta

from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone

from accounts.models import Device, User
from push import tasks as push_tasks
from push.models import Reminder
from tallybound import wire
from tallybound.testing import Member, ms, post, stale_reauth

from .models import QueuedChange, WrappedKey


@override_settings(ALLOW_SIGNUPS_DEFAULT=True)
class HouseholdPermissionTests(TestCase):
    """Test the permissions of an earner and a viewer in a household."""

    def setUp(self):
        cache.clear()
        self.earner, self.viewer = (
            Member("household-earner"),
            Member("household-viewer", "Phone"),
        )
        self.ce, self.cv = self.client_class(), self.client_class()
        post(self.ce, "signup", self.earner.signup_payload())
        post(self.cv, "signup", self.viewer.signup_payload())
        self.ws, self.key0 = uuid.uuid4(), os.urandom(32)
        post(self.ce, "workspaces", self.earner.household_payload(self.ws, self.key0))
        entries = self.earner.invite_and_join(self.ws, self.viewer, "viewer")
        r = self.log(
            self.ce,
            *entries,
            wrapped_keys=[self.earner.wrapped(self.viewer, 0, self.key0)],
        )
        assert r.status_code == 200, r.content
        self.viewer.keys[self.ws] = {0: self.key0}
        self.viewer.prev[self.ws] = self.earner.prev[self.ws]

    def log(self, client, *entries, **extra):
        """Send entries to the Log of the household.

        :param client: The test client that sends the entries.
        :param entries: The entries, in sequence.
        :param extra: More fields for the body of the request.
        :returns: The response of the server.
        """
        return post(
            client, f"workspaces/{self.ws}/log", {"entries": list(entries), **extra}
        )

    def test_viewer_uploads_no_snapshot(self):
        """Test that a viewer cannot send a snapshot.

        Since version 25, each role records exports. But this alone does not
        make a viewer a writer (review A.14).
        """
        r = self.log(self.cv, self.viewer.device_entry(self.ws))
        assert r.status_code == 200, r.content
        blob = os.urandom(1000)
        sig = self.viewer.device_sign.sign(
            wire.snapshot_signing_input(self.ws.bytes, 2, 0, wire.blake2b(blob))
        ).signature
        r = self.cv.post(
            f"/api/v1/workspaces/{self.ws}/snapshots",
            blob,
            content_type="application/octet-stream",
            headers={
                "X-Tallybound-Seq": "2",
                "X-Tallybound-Epoch": "0",
                "X-Tallybound-Device": str(self.viewer.device_id),
                "X-Tallybound-Signature": wire.b64e(sig),
            },
        )
        self.assertEqual(r.status_code, 403, r.content)
        self.assertIn("Viewers", r.json()["message"])

    def test_no_snippets_without_the_console(self):
        """Test that the server does not accept snippets if the console is off.

        The install sets if the console is on. If the console is off, the
        server also does not accept snippets (review C.3.6).
        """
        snippet = self.earner.change(
            self.ws,
            entity_type="snippet",
            payload={"name": "x", "sql": "select 1"},
            rules=26,
        )
        with override_settings(SQL_CONSOLE=False):
            r = self.log(self.ce, snippet)
        self.assertEqual((r.status_code, r.json()["reason"]), (409, "not_allowed"))

    def test_non_earner_cannot_hand_out_keys(self):
        r = self.log(
            self.cv,
            self.viewer.device_entry(self.ws),
            wrapped_keys=[self.earner.wrapped(self.earner, 0, os.urandom(32))],
        )
        self.assertEqual(r.json()["reason"], "earners_only")

    def test_nobody_replaces_someone_elses_key(self):
        self.earner.prev[self.ws] = self.viewer.prev[self.ws]
        r = self.log(
            self.ce,
            self.earner.control(
                self.ws,
                "invite",
                invite_id=uuid.uuid4().bytes,
                role="viewer",
                expires=1,
                invite_pk=bytes(32),
            ),
            wrapped_keys=[self.earner.wrapped(self.viewer, 0, os.urandom(32))],
        )
        self.assertEqual(r.json()["reason"], "duplicate_id")
        from nacl.public import SealedBox

        stored = WrappedKey.objects.get(
            workspace_id=self.ws, user_id=self.viewer.user_id, epoch=0
        )
        self.assertEqual(
            SealedBox(self.viewer.exchange).decrypt(bytes(stored.sealed)),
            self.key0,
            "the original copy is untouched",
        )

    def test_own_key_copy_can_be_replaced(self):
        r = self.log(
            self.cv,
            self.viewer.device_entry(self.ws),
            wrapped_keys=[self.viewer.wrapped(self.viewer, 0, self.key0)],
        )
        self.assertEqual(r.status_code, 200, r.content)

    def test_removing_a_member_needs_a_fresh_password_check(self):
        self.earner.prev[self.ws] = self.viewer.prev[self.ws]
        stale_reauth(self.ce)
        remove = self.earner.control(
            self.ws, "remove", member=self.viewer.user_id.bytes
        )
        self.assertEqual(self.log(self.ce, remove).json()["error"], "reauth_required")
        self.earner.reauth(self.ce)
        self.assertEqual(self.log(self.ce, remove).status_code, 200)

    def test_reminders_stop_for_people_who_left(self):
        Reminder.objects.create(
            id=uuid.uuid4(),
            workspace_id=self.ws,
            recipient_id=self.viewer.user_id,
            created_by_id=self.earner.user_id,
            send_at=timezone.now() - timedelta(seconds=1),
            sealed=b"x",
        )
        self.earner.prev[self.ws] = self.viewer.prev[self.ws]
        self.log(
            self.ce,
            self.earner.control(self.ws, "remove", member=self.viewer.user_id.bytes),
        )
        self.assertEqual(push_tasks.send_due_reminders(), 0)
        self.assertFalse(Reminder.objects.exists())

    def test_reminder_ids_belong_to_their_writer(self):
        rid = str(uuid.uuid4())
        item = {
            "id": rid,
            "workspace_id": str(self.ws),
            "recipient": str(self.viewer.user_id),
            "send_at": int(time.time() * 1000) + 60_000,
            "sealed": wire.b64e(b"x" * 40),
        }
        self.assertEqual(
            post(self.ce, "reminders", {"reminders": [item]}).status_code, 200
        )
        self.assertEqual(
            post(self.cv, "reminders", {"reminders": [item]}).json()["error"],
            "conflict",
        )


@override_settings(ALLOW_SIGNUPS_DEFAULT=True)
class QueueScopeTests(TestCase):
    """Test which queued changes go when a device is revoked."""

    def test_revoking_drops_only_that_authors_queue_in_that_workspace(self):
        cache.clear()
        a, b = Member("first-member"), Member("second-member")
        ca, cb = self.client_class(), self.client_class()
        post(ca, "signup", a.signup_payload())
        post(cb, "signup", b.signup_payload())
        entry = a.change(a.personal_id, seen_seq=2, queued=True)
        release = ms(timezone.now() + timedelta(days=1))
        post(
            ca,
            f"workspaces/{a.personal_id}/queue",
            {"items": [{"release_at": release, "entry": entry}]},
        )
        # A different user records a device with the same ID in the personal
        # workspace of that user. Then the user revokes it.
        b.device_id = a.device_id
        post(
            cb,
            f"workspaces/{b.personal_id}/log",
            {"entries": [b.device_entry(b.personal_id)]},
        )
        post(
            cb,
            f"workspaces/{b.personal_id}/log",
            {"entries": [b.revoke_entry(b.personal_id)]},
        )
        self.assertEqual(
            QueuedChange.objects.count(), 1, "the other user's queue is untouched"
        )


class SessionRenewalTests(TestCase):
    """Test that the server extends the session of a device that is in use."""

    def test_used_device_stays_signed_in_and_is_seen(self):
        cache.clear()
        owner = Member("first-user")
        c = self.client_class()
        post(c, "signup", owner.signup_payload())
        Device.objects.update(last_seen_at=timezone.now() - timedelta(days=30))
        session = c.session
        session["renewed_at"] = time.time() - 2 * 86400
        session.save()
        before = c.session.get_expiry_date()
        c.get("/api/v1/me")
        self.assertGreater(c.session.get_expiry_date(), before)
        self.assertGreater(
            Device.objects.get().last_seen_at, timezone.now() - timedelta(minutes=1)
        )


class AccountKeyTests(TestCase):
    """Test the change of the recovery code and of the account keys."""

    def test_recovery_and_key_replacement_need_a_fresh_check(self):
        cache.clear()
        owner = Member("first-user")
        c = self.client_class()
        post(c, "signup", owner.signup_payload())
        stale_reauth(c)
        new_code = {
            "umk_by_recovery": wire.b64e(b"r" * 72),
            "private_bundle": wire.b64e(b"b" * 120),
        }
        self.assertEqual(
            post(c, "recovery", new_code).json()["error"], "reauth_required"
        )
        owner.reauth(c)
        self.assertEqual(post(c, "recovery", new_code).json(), {"ok": True})
        me = c.get("/api/v1/me").json()
        self.assertEqual(
            (me["umk_by_recovery"], me["private_bundle"]),
            (new_code["umk_by_recovery"], new_code["private_bundle"]),
        )
        new = {
            k: wire.b64e(os.urandom(32))
            for k in ("identity_pk", "exchange_pk", "notify_pk")
        }
        r = post(
            c,
            "account/keys",
            {
                **new,
                "private_bundle": wire.b64e(b"p" * 100),
                "umk_by_recovery": wire.b64e(b"r" * 72),
                "umk_by_password": wire.b64e(b"w" * 72),
            },
        )
        self.assertEqual(r.json()["identity_pk"], new["identity_pk"])
        self.assertEqual(bytes(User.objects.get().umk_by_recovery), b"r" * 72)
