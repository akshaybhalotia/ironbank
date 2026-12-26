"""Test the Log of a workspace, households, notifications and appends."""

import itertools
import json
import os
import subprocess
import sys
import time
import uuid
from unittest import mock

from django.conf import settings
from django.core.cache import cache
from django.test import TestCase, TransactionTestCase, override_settings

from tallybound import live, wire
from tallybound.testing import Member, invite_key, post, stale_reauth

from . import log as wslog
from . import projection, views
from .models import LogEntry, Workspace


@override_settings(ALLOW_SIGNUPS_DEFAULT=True)
class LogTests(TestCase):
    """Test the Log of the personal workspace: entries, checks and keys."""

    def setUp(self):
        cache.clear()
        self.owner = Member("household-owner")
        self.c = self.client_class()
        assert post(self.c, "signup", self.owner.signup_payload()).status_code == 200
        self.ws = self.owner.personal_id

    def append(self, client, ws, *entries, **extra):
        """Send entries to the Log of a workspace.

        :param client: The test client that sends the entries.
        :param ws: The workspace ID.
        :param entries: The entries, in sequence.
        :param extra: More fields for the body of the request.
        :returns: The response of the server.
        """
        return post(client, f"workspaces/{ws}/log", {"entries": list(entries), **extra})

    def test_change_round_trips_byte_for_byte(self):
        change = self.owner.change(self.ws, seen_seq=2)
        r = self.append(self.c, self.ws, change)
        self.assertEqual(r.json(), {"seqs": [3]})
        got = self.c.get(f"/api/v1/workspaces/{self.ws}/log?after=2").json()
        self.assertFalse(got["more"])
        with mock.patch.object(views, "PAGE", 1):
            self.assertTrue(
                self.c.get(f"/api/v1/workspaces/{self.ws}/log").json()["more"],
                "a full page says so",
            )
        entry = got["entries"][0]
        for k in ("envelope", "nonce", "ciphertext", "signature"):
            self.assertEqual(entry[k], change[k])

    def test_full_log_reads_back(self):
        got = self.c.get(f"/api/v1/workspaces/{self.ws}/log").json()
        self.assertEqual([e["seq"] for e in got["entries"]], [1, 2])
        self.assertEqual(
            wire.decode(wire.b64d(got["entries"][0]["body"]))["type"], "create"
        )

    def test_tampered_signature_rejected(self):
        change = self.owner.change(self.ws, seen_seq=2)
        sig = bytearray(wire.b64d(change["signature"]))
        sig[0] ^= 1
        change["signature"] = wire.b64e(bytes(sig))
        r = self.append(self.c, self.ws, change)
        self.assertEqual(r.status_code, 409)
        self.assertIn("signature", r.json()["message"])

    def test_device_seq_must_not_skip(self):
        r = self.append(
            self.c, self.ws, self.owner.change(self.ws, seen_seq=2, device_seq=2)
        )
        self.assertIn("device_seq", r.json()["message"])

    def test_batch_is_all_or_nothing(self):
        good = self.owner.change(self.ws, seen_seq=2)
        bad = self.owner.change(self.ws, seen_seq=2, device_seq=9)
        self.assertEqual(self.append(self.c, self.ws, good, bad).json()["index"], 1)
        self.assertEqual(Workspace.objects.get(id=self.ws).last_seq, 2)

    def test_replayed_change_rejected(self):
        change = self.owner.change(self.ws, seen_seq=2)
        self.append(self.c, self.ws, change)
        r = self.append(self.c, self.ws, change)
        self.assertEqual(r.status_code, 409)

    def test_seen_seq_cannot_be_in_the_future(self):
        r = self.append(self.c, self.ws, self.owner.change(self.ws, seen_seq=50))
        self.assertIn("seen_seq", r.json()["message"])

    def test_outsiders_see_nothing(self):
        outsider = Member("outsider")
        c = self.client_class()
        post(c, "signup", outsider.signup_payload())
        self.assertEqual(
            c.get(f"/api/v1/workspaces/{self.ws}/log").status_code,
            404,
            "nor the keys that come with it",
        )

    def test_cannot_post_someone_elses_entries(self):
        other = Member("other-user")
        c = self.client_class()
        post(c, "signup", other.signup_payload())
        other.keys[self.ws] = {0: os.urandom(32)}
        r = self.append(self.c, self.ws, other.change(self.ws, seen_seq=2))
        self.assertEqual(r.json()["message"], "each entry must be from you")

    def test_entries_come_from_this_device(self):
        # Use a key that a different device certified, for example a stolen
        # phone.
        self.owner.device_id = uuid.uuid4()
        r = self.append(self.c, self.ws, self.owner.change(self.ws, seen_seq=2))
        self.assertEqual(r.json()["message"], "each change must come from this device")
        r = self.append(self.c, self.ws, self.owner.device_entry(self.ws))
        self.assertEqual(
            r.json()["message"], "a device can sign a certificate only for that device"
        )

    def test_too_old_rules_version_refused(self):
        with override_settings(MIN_RULES_VERSION=2):
            r = self.append(self.c, self.ws, self.owner.change(self.ws, seen_seq=2))
        self.assertEqual(r.json()["reason"], "rules_too_old")

    def test_unknown_rules_version_refused(self):
        # A version number from the future can stop all the devices for all
        # time (``UpdateApp``). Thus the server does not accept it.
        r = self.append(
            self.c, self.ws, self.owner.change(self.ws, seen_seq=2, rules=2**53 - 1)
        )
        self.assertEqual(r.json()["reason"], "rules_too_new")
        content = (
            settings.BASE_DIR.parent / "client" / "src" / "content.ts"
        ).read_text()
        self.assertIn(
            f"RULES_VERSION = {settings.MAX_RULES_VERSION};",
            content,
            "the newest version the app knows",
        )

    def test_wrapped_key_returned_untouched(self):
        keys = self.c.get(f"/api/v1/workspaces/{self.ws}/log").json()["keys"]
        self.assertEqual([k["epoch"] for k in keys], [0])


@override_settings(ALLOW_SIGNUPS_DEFAULT=True)
class HouseholdTests(TestCase):
    """Test a household: ``create``, invites, joins, roles and rotation."""

    def setUp(self):
        cache.clear()
        self.earner, self.joiner = (
            Member("household-earner"),
            Member("household-joiner", "Phone"),
        )
        self.ce, self.cj = self.client_class(), self.client_class()
        post(self.ce, "signup", self.earner.signup_payload())
        post(self.cj, "signup", self.joiner.signup_payload())
        self.ws, self.key0 = uuid.uuid4(), os.urandom(32)
        r = post(
            self.ce, "workspaces", self.earner.household_payload(self.ws, self.key0)
        )
        assert r.status_code == 200, r.content

    def append(self, client, *entries, **extra):
        """Send entries to the Log of the household.

        :param client: The test client that sends the entries.
        :param entries: The entries, in sequence.
        :param extra: More fields for the body of the request.
        :returns: The response of the server.
        """
        return post(
            client, f"workspaces/{self.ws}/log", {"entries": list(entries), **extra}
        )

    def admit(self, role="spender"):
        """Invite the joiner, let them in, and record their device.

        :param role: The role of the joiner in the household.
        """
        entries, wrapped = self.invite_and_join(role)
        r = self.append(self.ce, *entries, wrapped_keys=wrapped)
        assert r.status_code == 200, r.content
        self.joiner.keys[self.ws] = {0: self.key0}
        self.joiner.prev[self.ws] = self.earner.prev[self.ws]
        r = self.append(self.cj, self.joiner.device_entry(self.ws))
        assert r.status_code == 200, r.content
        self.earner.prev[self.ws] = self.joiner.prev[self.ws]

    def invite_and_join(self, role):
        """Make an invite, the join of the joiner, and their key for epoch 0.

        :param role: The role of the invite.
        :returns: The entries of the invite and the join, and the wrapped key
            for the joiner.
        """
        return self.earner.invite_and_join(self.ws, self.joiner, role), [
            self.earner.wrapped(self.joiner, 0, self.key0)
        ]

    def test_live_updates_go_to_members_only(self):
        self.admit("spender")
        live._publisher = None
        remove = self.earner.control(
            self.ws, "remove", member=self.joiner.user_id.bytes
        )
        with (
            mock.patch("redis.Redis.from_url") as from_url,
            override_settings(REDIS_URL="redis://valkey"),
            self.captureOnCommitCallbacks(execute=True),
        ):
            self.assertEqual(self.append(self.ce, remove).status_code, 200)
        live._publisher = None
        pipe = from_url.return_value.pipeline.return_value.__enter__.return_value
        channels = sorted(call.args[0] for call in pipe.publish.call_args_list)
        expected = sorted(
            f"tallybound:user:{m.user_id}" for m in (self.earner, self.joiner)
        )
        self.assertEqual(
            channels, expected, "each member once; the removed one hears of it too"
        )

    def test_key_handouts_must_be_complete(self):
        self.admit("spender")
        prev, key1 = self.earner.prev[self.ws], os.urandom(32)
        only_me = [self.earner.wrapped(self.earner, 1, key1)]
        r = self.append(
            self.ce, self.earner.rotate_entry(self.ws, 1, key1), wrapped_keys=only_me
        )
        self.assertEqual(
            r.json()["reason"],
            "keys_incomplete",
            "the spender would be locked out of new changes",
        )
        self.earner.prev[self.ws] = prev
        state, newcomer = projection.State(epoch=1), uuid.uuid4()
        with self.assertRaises(
            wslog.Rejected, msg="a new member gets every epoch's key (D8)"
        ):
            wslog._check_keys_complete(
                state, [(0, newcomer, b"")], {newcomer.bytes}, False, 0
            )

    def test_the_largest_expiry_is_no_crash(self):
        # 2^53-1 ms is a correct integer in an entry (``rules-v1.json``,
        # ``encoding_edges``). It is more than ``datetime`` can hold.
        invite_id, secret = uuid.uuid4(), os.urandom(16)
        pk = bytes(invite_key(secret).verify_key)
        invite = self.earner.control(
            self.ws,
            "invite",
            invite_id=invite_id.bytes,
            role="viewer",
            expires=2**53 - 1,
            invite_pk=pk,
        )
        self.assertEqual(self.append(self.ce, invite).status_code, 200)
        member = Member("household-late-expiry")
        c = self.client_class()
        post(c, "signup", member.signup_payload())
        proof = wire.b64e(member.join_proof(self.ws, invite_id, secret))
        self.assertEqual(
            post(
                c, f"workspaces/{self.ws}/invites/{invite_id}/request", {"proof": proof}
            ).json()["status"],
            "waiting",
        )

    def test_a_former_member_can_be_let_in_again(self):
        self.admit("spender")
        r = self.append(
            self.ce,
            self.earner.control(self.ws, "remove", member=self.joiner.user_id.bytes),
        )
        self.assertEqual(r.status_code, 200, r.content)
        entries, wrapped = self.invite_and_join("viewer")
        r = self.append(self.ce, *entries, wrapped_keys=wrapped)
        self.assertEqual(
            r.status_code,
            200,
            "their old copy of the key is replaced, in the batch that lets them in",
        )

    def last_seq(self):
        """Get the position of the last entry in the Log of the household.

        :returns: The ``last_seq`` of the workspace.
        """
        return Workspace.objects.get(id=self.ws).last_seq

    def test_admitted_member_can_read_and_write_within_role(self):
        self.admit("spender")
        self.assertEqual(
            self.cj.get(f"/api/v1/workspaces/{self.ws}/log").json()["keys"][0]["epoch"],
            0,
        )
        ok = self.append(self.cj, self.joiner.change(self.ws, seen_seq=self.last_seq()))
        self.assertEqual(ok.status_code, 200, ok.content)
        no = self.append(
            self.cj,
            self.joiner.change(self.ws, entity_type="income", seen_seq=self.last_seq()),
        )
        self.assertIn("role", no.json()["message"])

    def test_viewer_cannot_write(self):
        self.admit("viewer")
        r = self.append(self.cj, self.joiner.change(self.ws, seen_seq=self.last_seq()))
        self.assertIn("role", r.json()["message"])

    def test_viewer_sets_their_own_display_name_only(self):
        self.admit("viewer")
        own = self.joiner.change(
            self.ws,
            entity_type="profile",
            entity_id=self.joiner.user_id,
            seen_seq=self.last_seq(),
        )
        self.assertEqual(self.append(self.cj, own).status_code, 200)
        other = self.joiner.change(
            self.ws,
            entity_type="profile",
            entity_id=self.earner.user_id,
            seen_seq=self.last_seq(),
        )
        self.assertEqual(self.append(self.cj, other).json()["reason"], "not_allowed")

    def test_members_lists_usernames_for_members_only(self):
        self.admit("viewer")
        got = self.cj.get(f"/api/v1/workspaces/{self.ws}/members").json()["members"]
        self.assertEqual(
            [m["username"] for m in got], ["household-earner", "household-joiner"]
        )
        outsider = self.client_class()
        post(outsider, "signup", Member("household-outsider").signup_payload())
        self.assertEqual(
            outsider.get(f"/api/v1/workspaces/{self.ws}/members").status_code, 404
        )

    def test_inviting_needs_a_recent_password_check(self):
        stale_reauth(self.ce)
        invite = self.earner.control(
            self.ws,
            "invite",
            invite_id=uuid.uuid4().bytes,
            role="viewer",
            expires=1,
            invite_pk=bytes(32),
        )
        self.assertEqual(
            self.append(self.ce, invite).json()["error"], "reauth_required"
        )

    def test_non_earner_cannot_invite(self):
        self.admit("spender")
        invite = self.joiner.control(
            self.ws,
            "invite",
            invite_id=uuid.uuid4().bytes,
            role="viewer",
            expires=1,
            invite_pk=bytes(32),
        )
        r = self.append(self.cj, invite)
        self.assertIn("earner", r.json()["message"])

    def test_a_due_rotation_needs_no_fresh_password_check(self):
        self.admit("viewer")
        self.joiner.prev[self.ws] = self.earner.prev[self.ws]
        self.assertEqual(
            self.append(self.cj, self.joiner.control(self.ws, "leave")).status_code, 200
        )
        self.earner.prev[self.ws] = self.joiner.prev[self.ws]
        stale_reauth(self.ce)
        key1 = os.urandom(32)
        prev = self.earner.prev[self.ws]
        two = [
            self.earner.rotate_entry(self.ws, 1, key1),
            self.earner.rotate_entry(self.ws, 2, os.urandom(32)),
        ]
        self.assertEqual(
            self.append(self.ce, *two).json()["error"],
            "reauth_required",
            "the second one isn't due",
        )
        self.earner.prev[self.ws] = prev
        wrapped = [self.earner.wrapped(self.earner, 1, key1)]
        r = self.append(
            self.ce, self.earner.rotate_entry(self.ws, 1, key1), wrapped_keys=wrapped
        )
        self.assertEqual(
            r.status_code, 200, "someone left: the rotation is due, and only protects"
        )
        prev = self.earner.prev[self.ws]
        r = self.append(self.ce, self.earner.rotate_entry(self.ws, 2, os.urandom(32)))
        self.assertEqual(
            r.json()["error"],
            "reauth_required",
            "a rotation nobody's leaving made due is a sensitive action (D6)",
        )
        self.earner.prev[self.ws] = prev

    def test_a_type_that_isnt_text_is_refused_not_a_crash(self):
        stale_reauth(self.ce)
        r = self.append(self.ce, self.earner.control(self.ws, ["rotate"]))  # ty: ignore[invalid-argument-type]: malformed on purpose
        self.assertEqual((r.status_code, r.json()["reason"]), (409, "unknown_type"))

    def test_leaving_needs_a_fresh_password_check(self):
        self.admit("viewer")
        self.joiner.prev[self.ws] = self.earner.prev[self.ws]
        stale_reauth(self.cj)
        r = self.append(self.cj, self.joiner.control(self.ws, "leave"))
        self.assertEqual(
            r.json()["error"],
            "reauth_required",
            "a thief with an unlocked phone can't make you leave (D6)",
        )

    def test_last_earner_cannot_leave(self):
        r = self.append(self.ce, self.earner.control(self.ws, "leave"))
        self.assertIn("a minimum of one earner", r.json()["message"])

    def test_wrong_prev_rejected(self):
        self.earner.prev[self.ws] = os.urandom(32)
        r = self.append(self.ce, self.earner.rotate_entry(self.ws, 1, os.urandom(32)))
        self.assertIn("prev", r.json()["message"])

    def test_rotation_and_stale_epochs(self):
        self.admit("spender")
        seen_before_rotation = self.last_seq()
        # The joiner makes a change offline, before it sees the rotation.
        offline = self.joiner.change(self.ws, seen_seq=seen_before_rotation, epoch=0)
        key1 = os.urandom(32)
        r = self.append(
            self.ce,
            self.earner.rotate_entry(self.ws, 1, key1),
            wrapped_keys=[
                self.earner.wrapped(u, 1, key1) for u in (self.earner, self.joiner)
            ],
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.earner.keys[self.ws][1] = key1
        self.joiner.keys[self.ws][1] = key1
        # The server accepts the previous epoch, because the change is from
        # before the rotation.
        self.assertEqual(self.append(self.cj, offline).status_code, 200)
        stale = self.joiner.change(self.ws, seen_seq=self.last_seq(), epoch=0)
        # The server does not accept the previous epoch after the joiner sees
        # the rotation.
        self.assertIn("epoch", self.append(self.cj, stale).json()["message"])
        fresh = self.joiner.change(
            self.ws,
            seen_seq=self.last_seq(),
            device_seq=self.joiner.device_seq[self.ws],
        )
        self.assertEqual(
            self.append(self.cj, fresh).status_code,
            200,
            "rejected changes don't use up a device_seq",
        )

    def test_removed_member_is_cut_off(self):
        self.admit("spender")
        r = self.append(
            self.ce,
            self.earner.control(self.ws, "remove", member=self.joiner.user_id.bytes),
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(
            self.cj.get(f"/api/v1/workspaces/{self.ws}/log").status_code, 404
        )
        left = self.cj.get("/api/v1/me").json()["left"]
        self.assertEqual(
            [(x["id"], x["removed"]) for x in left],
            [(str(self.ws), True)],
            "told when, and that it was a removal",
        )
        self.assertEqual(
            self.ce.get("/api/v1/me").json()["left"], [], "nobody else is told"
        )

    def test_a_demotion_cancels_the_invites_and_waiting_requests(self):
        self.admit("earner")
        invite_id, secret = uuid.uuid4(), os.urandom(16)
        invite = self.joiner.control(
            self.ws,
            "invite",
            invite_id=invite_id.bytes,
            role="earner",
            expires=int(time.time() * 1000) + 86400000,
            invite_pk=bytes(invite_key(secret).verify_key),
        )
        self.assertEqual(self.append(self.cj, invite).status_code, 200)
        self.earner.prev[self.ws] = self.joiner.prev[self.ws]
        waiting, waiting_member = self.client_class(), Member("household-second")
        post(waiting, "signup", waiting_member.signup_payload())
        path = f"workspaces/{self.ws}/invites/{invite_id}/request"
        proof = wire.b64e(waiting_member.join_proof(self.ws, invite_id, secret))
        self.assertEqual(
            post(waiting, path, {"proof": proof}).json()["status"], "waiting"
        )
        r = self.append(
            self.ce,
            self.earner.control(
                self.ws, "role", member=self.joiner.user_id.bytes, role="viewer"
            ),
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(
            waiting.get(f"/api/v1/{path}").json()["status"],
            "void",
            "the link they saw can't bring them back",
        )

    def test_a_removal_cancels_open_invites_and_waiting_requests(self):
        self.admit("spender")
        invite_id, secret, expires = (
            uuid.uuid4(),
            os.urandom(16),
            int(time.time() * 1000) + 86400000,
        )
        invite = self.earner.control(
            self.ws,
            "invite",
            invite_id=invite_id.bytes,
            role="viewer",
            expires=expires,
            invite_pk=bytes(invite_key(secret).verify_key),
        )
        self.assertEqual(self.append(self.ce, invite).status_code, 200)
        waiting, waiting_member = self.client_class(), Member("household-waiting")
        post(waiting, "signup", waiting_member.signup_payload())
        path = f"workspaces/{self.ws}/invites/{invite_id}/request"
        proof = wire.b64e(waiting_member.join_proof(self.ws, invite_id, secret))
        self.assertEqual(
            post(waiting, path, {"proof": proof}).json()["status"], "waiting"
        )
        r = self.append(
            self.ce,
            self.earner.control(self.ws, "remove", member=self.joiner.user_id.bytes),
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(
            waiting.get(f"/api/v1/{path}").json()["status"],
            "void",
            "told the invite was cancelled",
        )
        late, late_member = self.client_class(), Member("household-late")
        post(late, "signup", late_member.signup_payload())
        proof = wire.b64e(late_member.join_proof(self.ws, invite_id, secret))
        self.assertEqual(
            post(late, path, {"proof": proof}).status_code,
            410,
            "the link stops working",
        )
        another = self.earner.control(
            self.ws,
            "invite",
            invite_id=uuid.uuid4().bytes,
            role="viewer",
            expires=expires,
            invite_pk=os.urandom(32),
        )
        self.assertEqual(
            self.append(self.ce, another).status_code,
            200,
            "a new invite works, rotation due or not",
        )

    def alerts(self, act):
        """Find the notifications that a step sends after the commit.

        :param act: The step to do, as a function without parameters.
        :returns: One pair for each notification, the user ID and the type, in
            alphabetical sequence.
        """
        with (
            mock.patch("push.send.to_user") as to_user,
            self.captureOnCommitCallbacks(execute=True),
        ):
            act()
        return sorted((str(c.args[0]), c.args[1]["t"]) for c in to_user.call_args_list)

    def waiting_request(self):
        """Make an open invite, and a person that sends a request to join.

        :returns: The user ID of the person, and the ID of the invite.
        """
        invite_id, secret = uuid.uuid4(), os.urandom(16)
        invite = self.earner.control(
            self.ws,
            "invite",
            invite_id=invite_id.bytes,
            role="viewer",
            expires=int(time.time() * 1000) + 86400000,
            invite_pk=bytes(invite_key(secret).verify_key),
        )
        self.assertEqual(self.append(self.ce, invite).status_code, 200)
        client, member = (
            self.client_class(),
            Member(f"household-asker-{invite_id.hex[:6]}"),
        )
        post(client, "signup", member.signup_payload())
        proof = wire.b64e(member.join_proof(self.ws, invite_id, secret))
        r = post(
            client,
            f"workspaces/{self.ws}/invites/{invite_id}/request",
            {"proof": proof},
        )
        self.assertEqual(r.json()["status"], "waiting")
        return str(member.user_id), invite_id

    def test_alerts_go_to_whoever_each_entry_is_about(self):
        """Test that a notification goes to the member that its entry is about.

        The text of each notification does not change, because the server
        cannot name a person (protocol.md, "Push notifications").
        """
        earner, joiner = str(self.earner.user_id), str(self.joiner.user_id)
        self.assertEqual(
            self.alerts(lambda: self.admit("spender")),
            sorted([(earner, "member-joined"), (joiner, "let-in")]),
        )
        role = self.earner.control(
            self.ws, "role", member=self.joiner.user_id.bytes, role="viewer"
        )
        self.assertEqual(
            self.alerts(lambda: self.append(self.ce, role)), [(joiner, "role-changed")]
        )
        asker, invite_id = self.waiting_request()
        cancel = self.earner.control(
            self.ws, "cancel-invite", invite_id=invite_id.bytes
        )
        self.assertEqual(
            self.alerts(lambda: self.append(self.ce, cancel)),
            [(asker, "invite-cancelled")],
        )
        asker, _ = self.waiting_request()
        remove = self.earner.control(
            self.ws, "remove", member=self.joiner.user_id.bytes
        )
        sent = self.alerts(lambda: self.append(self.ce, remove))
        self.assertEqual(
            sent, sorted([(joiner, "removed"), (asker, "invite-cancelled")])
        )

    def test_changing_someone_elses_entry_alerts_whoever_added_it(self):
        """Test the notification to the member that added a changed entry.

        The notification does not tell which entry, because the server cannot
        read the entries (build.md, Step 2). Spenders can now write transfers.
        Thus the test uses a transfer.
        """
        self.admit("spender")
        earner, entry = str(self.earner.user_id), uuid.uuid4()

        def send(client, member, action, entity_type="transfer", entity_id=entry):
            """Append one change and make sure that the server accepts it.

            :param client: The test client that sends the change.
            :param member: The member that signs the change.
            :param action: The action of the change, for example ``"update"``.
            :param entity_type: The type of the item that the change is about.
            :param entity_id: The ID of the item.
            """
            change = member.change(
                self.ws,
                entity_type=entity_type,
                action=action,
                entity_id=entity_id,
                seen_seq=self.last_seq(),
            )
            self.assertEqual(self.append(client, change).status_code, 200)

        self.assertEqual(self.alerts(lambda: send(self.ce, self.earner, "create")), [])
        self.assertEqual(
            self.alerts(lambda: send(self.cj, self.joiner, "update")),
            [(earner, "entry-changed")],
        )
        self.assertEqual(
            self.alerts(lambda: send(self.ce, self.earner, "update")),
            [],
            "their own change",
        )
        account = uuid.uuid4()
        self.assertEqual(
            self.alerts(
                lambda: send(self.ce, self.earner, "create", "account", account)
            ),
            [],
        )
        self.assertEqual(
            self.alerts(lambda: send(self.cj, self.joiner, "delete")),
            [(earner, "entry-deleted")],
        )
        self.assertEqual(
            LogEntry.objects.filter(workspace_id=self.ws, entity_id=entry).count(), 4
        )
        self.assertEqual(
            self.alerts(lambda: send(self.cj, self.joiner, "restore")),
            [(earner, "entry-restored")],
            "restored",
        )
        profile = self.earner.user_id  # A profile has the user ID of its member.
        self.assertEqual(
            self.alerts(
                lambda: send(self.ce, self.earner, "create", "profile", profile)
            ),
            [],
        )
        self.assertEqual(
            self.alerts(
                lambda: send(self.cj, self.joiner, "update", entity_id=profile)
            ),
            [],
            "not an entry of theirs",
        )

    def test_a_batch_alerts_each_owner_once(self):
        """Test that a batch sends one notification to each owner of entries.

        When a member cancels an import, many entries of a person go at the
        same time. The person gets one notification, not one for each entry.
        """
        self.admit("earner")
        earner, entries = str(self.earner.user_id), [uuid.uuid4() for _ in range(3)]
        for e in entries:
            change = self.earner.change(
                self.ws,
                entity_type="spend",
                action="create",
                entity_id=e,
                seen_seq=self.last_seq(),
            )
            self.assertEqual(self.append(self.ce, change).status_code, 200)
        seen = self.last_seq()
        deletes = [
            self.joiner.change(
                self.ws,
                entity_type="spend",
                action="delete",
                entity_id=e,
                seen_seq=seen,
            )
            for e in entries
        ]
        sent = self.alerts(
            lambda: self.assertEqual(self.append(self.cj, *deletes).status_code, 200)
        )
        self.assertEqual(sent, [(earner, "entry-deleted")])

    def test_spends_refunds_and_emis_alert_whoever_added_them_and_moves_dont(self):
        """Test which deletes send a notification to the author of the entry.

        Members add spends, refunds and EMIs manually. Moves are a part of the
        budget work of the earners, the same as a reconcile. Thus the delete of
        a move does not send a notification (build.md, Step 3).
        """
        self.admit("earner")
        earner = str(self.earner.user_id)

        def send(client, member, entity_type, action, entity_id):
            """Append one change and make sure that the server accepts it.

            :param client: The test client that sends the change.
            :param member: The member that signs the change.
            :param entity_type: The type of the item that the change is about.
            :param action: The action of the change, for example ``"delete"``.
            :param entity_id: The ID of the item.
            """
            change = member.change(
                self.ws,
                entity_type=entity_type,
                action=action,
                entity_id=entity_id,
                seen_seq=self.last_seq(),
            )
            self.assertEqual(self.append(client, change).status_code, 200)

        for entity_type in ("spend", "refund", "emi", "move"):
            entry = uuid.uuid4()
            send(self.ce, self.earner, entity_type, "create", entry)
            alerted = [] if entity_type == "move" else [(earner, "entry-deleted")]

            def delete(t=entity_type, e=entry):
                """Send a ``"delete"`` change for the entry as the joiner.

                :param t: The type of the entry.
                :param e: The ID of the entry.
                """
                send(self.cj, self.joiner, t, "delete", e)

            self.assertEqual(self.alerts(delete), alerted, entity_type)

    def test_revoked_device_cannot_write(self):
        self.admit("spender")
        r = self.append(
            self.cj,
            self.joiner.control(
                self.ws,
                "revoke-device",
                device_id=self.joiner.device_id.bytes,
                lost=False,
            ),
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.earner.prev[self.ws] = self.joiner.prev[self.ws]
        r = self.append(self.cj, self.joiner.change(self.ws, seen_seq=self.last_seq()))
        self.assertIn("device", r.json()["message"])

    def test_personal_workspace_only_takes_viewers(self):
        personal = self.earner.personal_id
        invite = self.earner.control(
            personal,
            "invite",
            invite_id=uuid.uuid4().bytes,
            role="spender",
            expires=1,
            invite_pk=bytes(32),
        )
        r = post(self.ce, f"workspaces/{personal}/log", {"entries": [invite]})
        self.assertIn("must be for a viewer", r.json()["message"])


class ConcurrentAppendTests(TransactionTestCase):
    """Test two processes that append to the Log at the same time.

    The web process and the worker append to the Log. When two processes write
    at the same time, each entry must get a different position. Also, no
    position can be empty.
    """

    WRITER = r"""
import json, os, sys, time, uuid
os.environ["DJANGO_SETTINGS_MODULE"] = "tallybound.settings"
import django
from django.conf import settings
settings.DATABASES["default"]["NAME"] = sys.argv[1]
django.setup()
from tallybound import wire
from workspaces import log
ws = uuid.UUID(sys.argv[2])
entries, start_at = json.loads(sys.argv[3]), float(sys.argv[4])
time.sleep(max(0, start_at - time.time()))  # both writers start together
for e in entries:
    incoming = log.Incoming(
        "change",
        wire.b64d(e["envelope"]),
        wire.b64d(e["signature"]),
        wire.b64d(e["nonce"]),
        wire.b64d(e["ciphertext"]),
    )
    log.append(ws, [incoming], reauthed=True)
    # Requests arrive spread out; a tight loop would hog SQLite's lock (its
    # busy handler backs off).
    time.sleep(0.01)
"""

    def test_two_processes(self):
        cache.clear()
        with override_settings(ALLOW_SIGNUPS_DEFAULT=True):
            a, b = Member("writer-one"), Member("writer-two", "Phone")
            post(self.client_class(), "signup", a.signup_payload())
        ws = a.personal_id
        # The other writer is a different device of the same user. The
        # workspace has a record of this device.
        b.user_id, b.identity, b.keys, b.prev = a.user_id, a.identity, a.keys, a.prev
        c = self.client_class()
        post(c, "signin", a.signin_payload(device=b))
        assert (
            post(
                c, f"workspaces/{ws}/log", {"entries": [b.device_entry(ws)]}
            ).status_code
            == 200
        )
        n = 40
        batches = [[x.change(ws, seen_seq=1) for _ in range(n)] for x in (a, b)]
        db, start_at = str(settings.DATABASES["default"]["NAME"]), time.time() + 3
        procs = [
            subprocess.Popen(
                [
                    sys.executable,
                    "-c",
                    self.WRITER,
                    db,
                    str(ws),
                    json.dumps(batch),
                    str(start_at),
                ]
            )
            for batch in batches
        ]
        self.assertEqual([p.wait(timeout=120) for p in procs], [0, 0])
        seqs = list(
            LogEntry.objects.filter(workspace_id=ws)
            .order_by("seq")
            .values_list("seq", flat=True)
        )
        self.assertEqual(seqs, list(range(1, 3 + 2 * n + 1)))
        writers = list(
            LogEntry.objects.filter(workspace_id=ws, kind="change")
            .order_by("seq")
            .values_list("device_id", flat=True)
        )
        switches = sum(1 for x, y in itertools.pairwise(writers) if x != y)
        self.assertGreater(switches, 2, "the two writers should have interleaved")
