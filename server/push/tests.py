import os
import uuid
from datetime import timedelta
from unittest import mock

from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone

from ironbank import wire
from ironbank.testing import Member, ms, post

from . import tasks
from .models import PushSubscription, Reminder

SUB = {"endpoint": "https://push.example.test/abc", "keys": {"p256dh": "BPk", "auth": "xyz"}}


@override_settings(ALLOW_SIGNUPS_DEFAULT=True)
class PushTests(TestCase):
    def setUp(self):
        cache.clear()
        self.owner, self.outsider = Member("push-owner"), Member("outsider")
        self.c, self.co = self.client_class(), self.client_class()
        post(self.c, "signup", self.owner.signup_payload())
        post(self.co, "signup", self.outsider.signup_payload())

    def test_vapid_key_is_a_p256_point(self):
        key = wire.b64d(self.c.get("/api/v1/push/key").json()["public_key"])
        self.assertEqual((len(key), key[0]), (65, 4))

    def test_subscription_must_be_https(self):
        self.assertEqual(post(self.c, "push/subscription", {**SUB, "endpoint": "http://x"}).status_code, 400)
        self.assertEqual(post(self.c, "push/subscription", SUB).json(), {"ok": True})
        self.assertEqual(PushSubscription.objects.count(), 1)

    def reminder(self, client, recipient, send_at, workspace=None):
        return post(
            client,
            "reminders",
            {
                "reminders": [
                    {
                        "id": str(uuid.uuid4()),
                        "workspace_id": str(workspace or self.owner.personal_id),
                        "recipient": str(recipient),
                        "send_at": ms(send_at),
                        "sealed": wire.b64e(os.urandom(120)),
                    }
                ]
            },
        )

    def test_at_most_thirty_an_hour_from_one_sender(self):
        other = self.outsider.user_id  # refused as not a member, but counted first
        with mock.patch("push.views.MAX_REMINDERS_AN_HOUR", 2):
            codes = [self.reminder(self.c, other, timezone.now()).status_code for _ in range(3)]
        self.assertEqual(codes, [403, 403, 429])

    def test_reminders_to_yourself_are_not_limited_by_the_hour_but_by_how_many_wait(self):
        with mock.patch("push.views.MAX_REMINDERS_AN_HOUR", 2), mock.patch("push.views.MAX_OWN_WAITING", 4):
            codes = [self.reminder(self.c, self.owner.user_id, timezone.now() + timedelta(days=1)).status_code for _ in range(5)]
        self.assertEqual(codes, [200, 200, 200, 200, 429])
        self.assertEqual(Reminder.objects.count(), 4, "the fifth isn't kept")

    def test_only_members_of_the_workspace(self):
        r = self.reminder(self.c, self.outsider.user_id, timezone.now())
        self.assertEqual(r.json()["error"], "not_a_member")

    @mock.patch("push.send.webpush")
    def test_due_reminders_are_sent_once(self, webpush):
        post(self.c, "push/subscription", SUB)
        self.reminder(self.c, self.owner.user_id, timezone.now() - timedelta(seconds=1))
        self.reminder(self.c, self.owner.user_id, timezone.now() + timedelta(hours=1))
        self.assertEqual(tasks.send_due_reminders(), 1)
        self.assertEqual(tasks.send_due_reminders(), 0)
        self.assertEqual(webpush.call_count, 1)
        sent = webpush.call_args
        self.assertEqual(sent.args[0]["endpoint"], SUB["endpoint"])
        self.assertIn('"t": "reminder"', sent.kwargs["data"])
        self.assertEqual(Reminder.objects.filter(sent_at__isnull=True).count(), 1)

    @mock.patch("push.send.webpush")
    def test_gone_subscriptions_are_removed(self, webpush):
        from pywebpush import WebPushException

        post(self.c, "push/subscription", SUB)
        webpush.side_effect = WebPushException("gone", response=mock.Mock(status_code=410))
        self.reminder(self.c, self.owner.user_id, timezone.now() - timedelta(seconds=1))
        tasks.send_due_reminders()
        self.assertEqual(PushSubscription.objects.count(), 0)
