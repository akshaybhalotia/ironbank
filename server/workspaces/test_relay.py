"""Test the queue, the invites and join requests, the snapshots and the stream.

The queue holds the changes that the server releases at a subsequent time,
for example the entries that occur each month. The stream tells the devices
about new entries immediately.
"""

import asyncio
import os
import uuid
from datetime import timedelta
from unittest import mock, skipUnless

from asgiref.sync import sync_to_async
from django.contrib.auth import get_user_model
from django.contrib.sessions.models import Session
from django.core.cache import cache
from django.test import AsyncClient, TestCase, TransactionTestCase, override_settings
from django.utils import timezone

from accounts.models import Device
from accounts.tasks import prune
from tallybound import live, wire
from tallybound.testing import Member, invite_key, ms, post, stale_reauth

from . import tasks
from .models import JoinRequest, LogEntry, QueuedChange, Workspace


@override_settings(ALLOW_SIGNUPS_DEFAULT=True)
class QueueTests(TestCase):
    """Test the queue of changes that the server releases when they are due."""

    def setUp(self):
        cache.clear()
        self.owner = Member("queue-owner")
        self.c = self.client_class()
        post(self.c, "signup", self.owner.signup_payload())
        self.ws = self.owner.personal_id

    def queue(self, release_at, **change):
        """Put a change of the owner in the queue of the personal workspace.

        :param release_at: The time at which the server releases the change.
        :param change: More fields for the change.
        :returns: The response of the server.
        """
        entry = self.owner.change(self.ws, seen_seq=2, queued=True, **change)
        return post(
            self.c,
            f"workspaces/{self.ws}/queue",
            {"items": [{"release_at": ms(release_at), "entry": entry}]},
        )

    def test_released_when_due_and_not_before(self):
        self.assertEqual(
            self.queue(timezone.now() + timedelta(days=3)).json(), {"queued": 1}
        )
        self.assertEqual(
            self.queue(timezone.now() - timedelta(minutes=1)).json(), {"queued": 1}
        )
        self.assertEqual(tasks.release_due(), 1)
        self.assertEqual(Workspace.objects.get(id=self.ws).last_seq, 3)
        released = LogEntry.objects.get(workspace_id=self.ws, seq=3)
        self.assertIsNone(released.device_seq, "queued changes carry no device_seq")
        self.assertEqual(QueuedChange.objects.count(), 1)

    def test_a_member_may_queue_at_most_the_cap(self):
        with mock.patch("workspaces.views.MAX_QUEUED", 2):
            self.assertEqual(
                self.queue(timezone.now() + timedelta(days=1)).json(), {"queued": 1}
            )
            self.assertEqual(
                self.queue(timezone.now() + timedelta(days=1)).json(), {"queued": 1}
            )
            r = self.queue(timezone.now() + timedelta(days=1))
            self.assertEqual(
                (r.status_code, r.json()["error"]), (429, "too_many_queued")
            )

    def test_a_damaged_workspace_waits_without_holding_up_the_others(self):
        self.assertEqual(
            self.queue(timezone.now() - timedelta(minutes=1)).json(), {"queued": 1}
        )
        with mock.patch(
            "workspaces.tasks.wslog.append", side_effect=tasks.projection.Damaged("bad")
        ):
            self.assertEqual(tasks.release_due(), 0)
        q = QueuedChange.objects.get(workspace_id=self.ws)
        self.assertGreater(
            q.release_at,
            timezone.now() + timedelta(minutes=50),
            "its items wait an hour",
        )
        self.assertEqual(tasks.release_due(), 0, "not picked again on every run")

    def test_queued_changes_must_not_carry_device_seq(self):
        entry = self.owner.change(self.ws, seen_seq=2)  # a change that is not queued
        r = post(
            self.c,
            f"workspaces/{self.ws}/queue",
            {"items": [{"release_at": ms(timezone.now()), "entry": entry}]},
        )
        self.assertIn("device_seq", r.json()["message"])

    def test_withdraw(self):
        entry = self.owner.change(self.ws, seen_seq=2, queued=True)
        post(
            self.c,
            f"workspaces/{self.ws}/queue",
            {
                "items": [
                    {
                        "release_at": ms(timezone.now() + timedelta(days=1)),
                        "entry": entry,
                    }
                ]
            },
        )
        change_id = str(
            uuid.UUID(bytes=wire.decode(wire.b64d(entry["envelope"]))["change_id"])
        )
        self.assertEqual(
            post(
                self.c,
                f"workspaces/{self.ws}/queue/withdraw",
                {"change_ids": [change_id]},
            ).json(),
            {"withdrawn": 1},
        )

    def test_revoking_the_device_drops_its_queue(self):
        self.queue(timezone.now() + timedelta(days=1))
        post(
            self.c,
            f"workspaces/{self.ws}/log",
            {"entries": [self.owner.revoke_entry(self.ws)]},
        )
        self.assertEqual(QueuedChange.objects.count(), 0)

    def test_an_invalid_item_doesnt_hold_up_the_rest_of_its_batch(self):
        self.queue(timezone.now() - timedelta(minutes=2))
        self.queue(timezone.now() - timedelta(minutes=1))
        first = QueuedChange.objects.earliest("release_at")
        # The server releases the two items together, in one append.
        QueuedChange.objects.filter(pk=first.pk).update(signature=b"\0" * 64)
        self.assertEqual(tasks.release_due(), 1)
        self.assertEqual(
            QueuedChange.objects.count(),
            0,
            "the bad one dropped, the good one released",
        )

    def test_a_damaged_workspace_doesnt_hold_up_the_others(self):
        other, c = Member("queue-other"), self.client_class()
        post(c, "signup", other.signup_payload())
        for m, client in ((self.owner, self.c), (other, c)):
            entry = m.change(m.personal_id, seen_seq=2, queued=True)
            item = {
                "release_at": ms(timezone.now() - timedelta(minutes=1)),
                "entry": entry,
            }
            self.assertEqual(
                post(
                    client, f"workspaces/{m.personal_id}/queue", {"items": [item]}
                ).json(),
                {"queued": 1},
            )
        damaged = min(self.ws, other.personal_id)  # The server releases it first.
        LogEntry.objects.filter(workspace_id=damaged, seq=1).update(body=b"not cbor")
        with self.assertLogs("workspaces.tasks", "ERROR"):
            self.assertEqual(tasks.release_due(), 1)
        self.assertEqual(
            QueuedChange.objects.filter(workspace_id=damaged).count(),
            1,
            "kept, for when it's mended",
        )

    def test_invalid_at_release_is_dropped(self):
        self.queue(timezone.now() - timedelta(minutes=1))
        # The Log revokes the device, but its queued item stays for an unknown
        # cause. The server checks the item again when it releases it.
        QueuedChange.objects.update(device_id=uuid.uuid4())
        post(
            self.c,
            f"workspaces/{self.ws}/log",
            {"entries": [self.owner.revoke_entry(self.ws)]},
        )
        self.assertEqual(tasks.release_due(), 0)
        self.assertEqual(QueuedChange.objects.count(), 0)
        self.assertFalse(
            LogEntry.objects.filter(workspace_id=self.ws, kind="change").exists()
        )


@override_settings(ALLOW_SIGNUPS_DEFAULT=True)
class JoinFlowTests(TestCase):
    """Test the invites to a household and the requests to join it."""

    def setUp(self):
        cache.clear()
        self.earner, self.invitee = (
            Member("household-earner"),
            Member("household-invitee", "Phone"),
        )
        self.ce, self.ci = self.client_class(), self.client_class()
        post(self.ce, "signup", self.earner.signup_payload())
        post(self.ci, "signup", self.invitee.signup_payload())
        self.ws, self.key0 = uuid.uuid4(), os.urandom(32)
        post(self.ce, "workspaces", self.earner.household_payload(self.ws, self.key0))
        self.invite_id, self.secret = uuid.uuid4(), os.urandom(16)
        expires = ms(timezone.now() + timedelta(days=7))
        invite_pk = bytes(invite_key(self.secret).verify_key)
        invite = self.earner.control(
            self.ws,
            "invite",
            invite_id=self.invite_id.bytes,
            role="spender",
            expires=expires,
            invite_pk=invite_pk,
        )
        assert (
            post(
                self.ce, f"workspaces/{self.ws}/log", {"entries": [invite]}
            ).status_code
            == 200
        )

    @mock.patch("push.send.to_user")
    def test_invitee_waits_earners_are_nudged_then_admission_lets_them_in(
        self, to_user
    ):
        chain = self.ci.get(
            f"/api/v1/workspaces/{self.ws}/invites/{self.invite_id}/chain"
        ).json()["entries"]
        first = wire.b64d(chain[0]["body"])
        # The invitee compares the hash of this entry with the link.
        self.assertEqual(wire.decode(first)["type"], "create")
        proof = self.invitee.join_proof(self.ws, self.invite_id, self.secret)
        with self.captureOnCommitCallbacks(execute=True):
            r = post(
                self.ci,
                f"workspaces/{self.ws}/invites/{self.invite_id}/request",
                {"proof": wire.b64e(proof)},
            )
        self.assertEqual(r.json(), {"status": "waiting"})
        to_user.assert_called_once_with(
            str(self.earner.user_id), {"t": "join-waiting"}, except_device=None
        )

        waiting = self.ce.get(f"/api/v1/workspaces/{self.ws}/join-requests").json()[
            "requests"
        ]
        self.assertEqual(len(waiting), 1)
        req = waiting[0]
        self.assertEqual(wire.b64d(req["proof"]), proof)
        # The invitee is not a member at this time.
        self.assertEqual(
            self.ci.get(f"/api/v1/workspaces/{self.ws}/join-requests").status_code, 404
        )

        join = self.earner.control(
            self.ws,
            "join",
            invite_id=self.invite_id.bytes,
            member=self.invitee.user_id.bytes,
            identity_pk=wire.b64d(req["identity_pk"]),
            exchange_pk=wire.b64d(req["exchange_pk"]),
            proof=wire.b64d(req["proof"]),
        )
        r = post(
            self.ce,
            f"workspaces/{self.ws}/log",
            {
                "entries": [join],
                "wrapped_keys": [self.earner.wrapped(self.invitee, 0, self.key0)],
            },
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(
            self.ci.get(
                f"/api/v1/workspaces/{self.ws}/invites/{self.invite_id}/request"
            ).json()["status"],
            "admitted",
        )
        self.assertEqual(
            self.ci.get(f"/api/v1/workspaces/{self.ws}/log").json()["keys"][0]["epoch"],
            0,
        )

    @mock.patch("push.send.to_user")
    def test_cancelling_an_invite_turns_away_only_its_own_request(self, to_user):
        def ask(client, member, invite_id, secret):
            """Send a request to join the household with an invite.

            :param client: The test client of the person.
            :param member: The person that sends the request, with their keys.
            :param invite_id: The ID of the invite.
            :param secret: The secret of the invite link.
            :returns: The response of the server.
            """
            proof = member.join_proof(self.ws, invite_id, secret)
            return post(
                client,
                f"workspaces/{self.ws}/invites/{invite_id}/request",
                {"proof": wire.b64e(proof)},
            )

        def status(client, invite_id):
            """Get the status of the request to join with an invite.

            :param client: The test client of the person that sent the request.
            :param invite_id: The ID of the invite.
            :returns: The status, for example ``"waiting"``.
            """
            return client.get(
                f"/api/v1/workspaces/{self.ws}/invites/{invite_id}/request"
            ).json()["status"]

        ask(self.ci, self.invitee, self.invite_id, self.secret)
        someone, cs = Member("someone-else", "Tablet"), self.client_class()
        post(cs, "signup", someone.signup_payload())
        second_id, second_secret = uuid.uuid4(), os.urandom(16)
        second = self.earner.control(
            self.ws,
            "invite",
            invite_id=second_id.bytes,
            role="viewer",
            expires=ms(timezone.now() + timedelta(days=7)),
            invite_pk=bytes(invite_key(second_secret).verify_key),
        )
        assert (
            post(
                self.ce, f"workspaces/{self.ws}/log", {"entries": [second]}
            ).status_code
            == 200
        )
        ask(cs, someone, second_id, second_secret)

        # A cancel only removes access. Thus it does not have to have a new
        # password check.
        stale_reauth(self.ce)
        cancel = self.earner.control(
            self.ws, "cancel-invite", invite_id=self.invite_id.bytes
        )
        r = post(self.ce, f"workspaces/{self.ws}/log", {"entries": [cancel]})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(
            (status(self.ci, self.invite_id), status(cs, second_id)),
            ("void", "waiting"),
        )
        self.assertEqual(
            ask(self.ci, self.invitee, self.invite_id, self.secret).status_code,
            410,
            "its link stops working",
        )

    @mock.patch("push.send.to_user")
    def test_finished_requests_are_pruned_long_after(self, to_user):
        post(
            self.ci,
            f"workspaces/{self.ws}/invites/{self.invite_id}/request",
            {
                "proof": wire.b64e(
                    self.invitee.join_proof(self.ws, self.invite_id, self.secret)
                )
            },
        )
        prune()
        self.assertEqual(
            JoinRequest.objects.count(), 1, "kept while it can still matter"
        )
        JoinRequest.objects.update(valid_until=timezone.now() - timedelta(days=91))
        self.assertEqual(prune()["join_requests"], 1)

    @mock.patch("push.send.to_user")
    def test_one_request_per_invite(self, to_user):
        path = f"workspaces/{self.ws}/invites/{self.invite_id}/request"
        post(
            self.ci,
            path,
            {
                "proof": wire.b64e(
                    self.invitee.join_proof(self.ws, self.invite_id, self.secret)
                )
            },
        )
        someone = Member("someone-else")
        c = self.client_class()
        post(c, "signup", someone.signup_payload())
        proof = wire.b64e(someone.join_proof(self.ws, self.invite_id, self.secret))
        self.assertEqual(post(c, path, {"proof": proof}).status_code, 409)

    @mock.patch("push.send.to_user")
    def test_only_the_link_can_ask_to_join(self, to_user):
        # Without the link, no person can sign. A member that has all the
        # workspace keys also cannot sign, because the Log holds only the
        # public key.
        path = f"workspaces/{self.ws}/invites/{self.invite_id}/request"
        for forged in (
            os.urandom(64),
            os.urandom(63),
            os.urandom(65),
            self.invitee.identity.sign(b"anything").signature,
        ):
            r = post(self.ci, path, {"proof": wire.b64e(forged)})
            self.assertEqual(r.status_code, 403, r.content)
            self.assertEqual(r.json()["error"], "bad_proof")
        to_user.assert_not_called()
        proof = wire.b64e(self.invitee.join_proof(self.ws, self.invite_id, self.secret))
        self.assertEqual(
            post(self.ci, path, {"proof": proof}).json(),
            {"status": "waiting"},
            "the invite is still open",
        )

    def test_unknown_invite(self):
        r = self.ci.get(f"/api/v1/workspaces/{self.ws}/invites/{uuid.uuid4()}/chain")
        self.assertEqual(r.status_code, 404)


@override_settings(ALLOW_SIGNUPS_DEFAULT=True)
class SnapshotTests(TestCase):
    """Test the upload and the download of snapshots, and the Log filter."""

    def setUp(self):
        cache.clear()
        self.owner = Member("snapshot-owner")
        self.c = self.client_class()
        post(self.c, "signup", self.owner.signup_payload())
        self.ws = self.owner.personal_id

    def upload(self, blob, seq=2, epoch=0, sign_with=None):
        """Sign a snapshot and send it to the server.

        :param blob: The encrypted snapshot.
        :param seq: The position in the Log that the snapshot includes.
        :param epoch: The epoch of the key that encrypts the snapshot.
        :param sign_with: The signing key. None gives the key of the device of
            the owner.
        :returns: The response of the server.
        """
        sig = (
            (sign_with or self.owner.device_sign)
            .sign(
                wire.snapshot_signing_input(
                    self.ws.bytes, seq, epoch, wire.blake2b(blob)
                )
            )
            .signature
        )
        return self.c.post(
            f"/api/v1/workspaces/{self.ws}/snapshots",
            blob,
            content_type="application/octet-stream",
            headers={
                "X-Tallybound-Seq": str(seq),
                "X-Tallybound-Epoch": str(epoch),
                "X-Tallybound-Device": str(self.owner.device_id),
                "X-Tallybound-Signature": wire.b64e(sig),
            },
        )

    def test_upload_and_download(self):
        blob = os.urandom(300_000)
        self.assertEqual(self.upload(blob).json(), {"seq": 2})
        meta = self.c.get(f"/api/v1/workspaces/{self.ws}/snapshots").json()["snapshot"]
        self.assertEqual((meta["seq"], meta["size"]), (2, len(blob)))
        # This sync test client reads all the response. With ASGI, the server
        # sends it as a stream.
        with self.assertWarns(Warning):
            got = b"".join(self.c.get(f"/api/v1/workspaces/{self.ws}/snapshots/2"))
        self.assertEqual(got, blob)

    def test_latest_says_when_it_was_received(self):
        self.upload(b"x" * 100)
        meta = self.c.get(f"/api/v1/workspaces/{self.ws}/snapshots").json()["snapshot"]
        self.assertLess(abs(meta["made_at"] - ms(timezone.now())), 60_000)

    def test_control_entries_alone(self):
        post(
            self.c,
            f"workspaces/{self.ws}/log",
            {"entries": [self.owner.change(self.ws, seen_seq=2)]},
        )
        log = self.c.get(f"/api/v1/workspaces/{self.ws}/log?after=0").json()
        control = self.c.get(
            f"/api/v1/workspaces/{self.ws}/log?kind=control&after=0"
        ).json()
        self.assertIn("change", {e["kind"] for e in log["entries"]})
        self.assertEqual(
            [e for e in log["entries"] if e["kind"] == "control"], control["entries"]
        )
        self.assertEqual(
            (control["more"], len(control["keys"])), (False, len(log["keys"]))
        )
        self.assertEqual(
            self.c.get(f"/api/v1/workspaces/{self.ws}/log?kind=change").status_code, 400
        )

    def test_bad_signature_refused(self):
        from nacl import signing

        self.assertIn(
            "signature",
            self.upload(b"x" * 100, sign_with=signing.SigningKey.generate()).json()[
                "message"
            ],
        )

    def test_seq_must_exist(self):
        self.assertEqual(self.upload(b"x" * 100, seq=99).status_code, 400)


@override_settings(ALLOW_SIGNUPS_DEFAULT=True)
class StreamTests(TransactionTestCase):
    """Test the stream that tells the devices about new entries.

    The stream does not stop. Thus the tests read it with the async client,
    one frame at a time. The async client uses a different connection to the
    database. Thus the data must have a full commit, and the tests use
    ``TransactionTestCase``.
    """

    def test_first_frames_report_each_workspace(self):
        cache.clear()
        owner = Member("stream-owner")
        c = self.client_class()
        post(c, "signup", owner.signup_payload())

        async def first_frame():
            """Open the stream and read its first frame.

            :returns: The text of the first frame.
            """
            ac = AsyncClient()
            ac.cookies = c.cookies
            r = await ac.get("/api/v1/stream")
            self.assertEqual(r["Content-Type"], "text/event-stream")
            it = r.streaming_content.__aiter__()  # ty: ignore[missing-attribute]: the test client is typed without streaming responses
            frame = await asyncio.wait_for(it.__anext__(), 5)
            await it.aclose()
            return frame.decode()

        frame = asyncio.run(first_frame())
        self.assertIn("event: seq", frame)
        self.assertIn(str(owner.personal_id), frame)
        self.assertIn('"last_seq": 2', frame)

    def test_the_stream_ends_with_its_device_or_session(self):
        def revoke(owner):
            """Revoke the device of the owner in the database.

            :param owner: The member that has the device.
            """
            Device.objects.filter(id=owner.device_id).update(revoked_at=timezone.now())

        def expire(owner):
            """Make all the sessions expire.

            :param owner: The member. All the sessions expire, not only the
                sessions of this member.
            """
            Session.objects.update(expire_date=timezone.now() - timedelta(seconds=1))

        def change_password(owner):
            """Change the password of the owner, as from a different device.

            When the password changes, the other sessions stop.

            :param owner: The member that has the password.
            """
            user = get_user_model().objects.get(id=owner.user_id)
            user.set_password("changed elsewhere")
            user.save()

        for end in (revoke, expire, change_password):
            with self.subTest(end.__name__):
                cache.clear()
                owner = Member(f"stream-{end.__name__.replace('_', '-')}")
                c = self.client_class()
                post(c, "signup", owner.signup_payload())

                async def frames_after_ending(c=c, end=end, owner=owner):
                    """Open the stream, stop the access, and wait for the end.

                    :param c: The test client of the owner.
                    :param end: The function that stops the access.
                    :param owner: The member that opens the stream.
                    """
                    ac = AsyncClient()
                    ac.cookies = c.cookies
                    it = (await ac.get("/api/v1/stream")).streaming_content.__aiter__()  # ty: ignore[missing-attribute]
                    await asyncio.wait_for(it.__anext__(), 5)  # the first frame
                    await sync_to_async(end)(owner)
                    with self.assertRaises(StopAsyncIteration):
                        # The server checks the access again in each poll.
                        await asyncio.wait_for(it.__anext__(), 5)

                asyncio.run(frames_after_ending())

    @skipUnless(
        os.environ.get("TALLYBOUND_TEST_REDIS_URL"),
        "needs Valkey: set TALLYBOUND_TEST_REDIS_URL",
    )
    def test_with_valkey_an_append_reaches_the_members_stream(self):
        cache.clear()
        owner = Member("stream-valkey")
        c = self.client_class()
        post(c, "signup", owner.signup_payload())
        change = owner.change(owner.personal_id, seen_seq=2)

        async def frame_after_appending():
            """Open the stream, append a change, and read the subsequent event.

            :returns: The text of the first event after the append.
            """
            ac = AsyncClient()
            ac.cookies = c.cookies
            it = (await ac.get("/api/v1/stream")).streaming_content.__aiter__()  # ty: ignore[missing-attribute]
            await asyncio.wait_for(it.__anext__(), 5)  # the first frame
            await asyncio.sleep(0.2)  # The stream has a subscription after this.
            await sync_to_async(post)(
                c, f"workspaces/{owner.personal_id}/log", {"entries": [change]}
            )
            frame = ""
            while not frame.startswith("event:"):  # Ignore the keep-alive frames.
                frame = (await asyncio.wait_for(it.__anext__(), 5)).decode()
            await it.aclose()
            return frame

        live._publisher = live._subscriber = None
        try:
            with override_settings(REDIS_URL=os.environ["TALLYBOUND_TEST_REDIS_URL"]):
                frame = asyncio.run(frame_after_appending())
        finally:
            live._publisher = live._subscriber = None
        self.assertIn('"last_seq": 3', frame)

    def test_needs_sign_in(self):
        async def status():
            """Open the stream without a session.

            :returns: The status code of the response.
            """
            return (await AsyncClient().get("/api/v1/stream")).status_code

        self.assertEqual(asyncio.run(status()), 401)
