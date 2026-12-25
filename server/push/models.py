"""Keep the push subscriptions of devices and the reminders that wait."""

from django.conf import settings
from django.db import models

from accounts.models import Device


class PushSubscription(models.Model):
    """Keep the Web Push subscription of a device.

    The subscription is the endpoint and the keys that the browser gives.
    """

    device = models.OneToOneField(
        Device, on_delete=models.CASCADE, related_name="push_subscription"
    )
    endpoint = models.URLField(max_length=1000)
    p256dh = models.CharField(max_length=200)
    auth = models.CharField(max_length=100)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self) -> str:
        """Show the device by its ID. Do not show the endpoint or its keys."""
        return f"Push subscription of device {self.device_id}"


class Reminder(models.Model):
    """Keep a reminder that a device wrote before the time to send it.

    The text is sealed to the notification key of the recipient (protocol.md,
    D4).
    """

    # The device that writes the reminder sets the ID, thus it can remove it.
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
    # The queued occurrence that the reminder tells about. If a member
    # removes the occurrence from the queue, or the server will not release
    # it, the server removes the reminder too. The member that removes it can
    # be a different member from the author of the reminder (review A.24).
    change_id = models.UUIDField(null=True, db_index=True)

    class Meta:
        indexes = (models.Index(fields=["sent_at", "send_at"]),)

    def __str__(self) -> str:
        """Show the reminder and its workspace by ID.

        The text of the reminder is sealed, thus it does not show.
        """
        return f"Reminder {self.id} in workspace {self.workspace_id}"


def drop_alerts(change_ids) -> None:
    """Remove the notifications of queued occurrences that the server will not
    release.

    This function removes only the notifications that the server did not send.

    :param change_ids: The change IDs of the queued occurrences.
    """
    Reminder.objects.filter(
        change_id__in=list(change_ids), sent_at__isnull=True
    ).delete()
