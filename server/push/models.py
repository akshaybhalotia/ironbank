from django.conf import settings
from django.db import models

from accounts.models import Device


class PushSubscription(models.Model):
    """A device's Web Push subscription: the endpoint and keys from the
    browser."""

    device = models.OneToOneField(
        Device, on_delete=models.CASCADE, related_name="push_subscription"
    )
    endpoint = models.URLField(max_length=1000)
    p256dh = models.CharField(max_length=200)
    auth = models.CharField(max_length=100)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self) -> str:
        """The device, by ID; never the endpoint or its keys."""
        return f"Push subscription of device {self.device_id}"


class Reminder(models.Model):
    """A reminder written ahead of time: text sealed to the recipient's
    notification key (protocol.md, D4)."""

    # chosen by the writing device, so it can withdraw it
    id = models.UUIDField(primary_key=True)
    workspace = models.ForeignKey("workspaces.Workspace", on_delete=models.CASCADE)
    recipient = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="reminders"
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="+"
    )
    send_at = models.DateTimeField(db_index=True)
    sealed = models.BinaryField(max_length=2048)
    sent_at = models.DateTimeField(null=True)
    # The queued occurrence it tells someone about: withdrawn or dropped with
    # it, by whoever does that (review A.24).
    change_id = models.UUIDField(null=True, db_index=True)

    class Meta:
        indexes = (models.Index(fields=["sent_at", "send_at"]),)

    def __str__(self) -> str:
        """The reminder and its workspace, by ID; its text is sealed."""
        return f"Reminder {self.id} in workspace {self.workspace_id}"


def drop_alerts(change_ids) -> None:
    """The unsent alerts of queued occurrences that won't be released."""
    Reminder.objects.filter(
        change_id__in=list(change_ids), sent_at__isnull=True
    ).delete()
