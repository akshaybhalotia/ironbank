from django.conf import settings
from django.db import models


class Workspace(models.Model):
    # chosen by the creating device; it's inside the signed create entry
    id = models.UUIDField(primary_key=True)
    kind = models.CharField(max_length=10)  # personal | household
    created_at = models.DateTimeField(auto_now_add=True)
    last_seq = models.PositiveBigIntegerField(default=0)

    def __str__(self) -> str:
        """The kind of workspace and its ID."""
        return f"{self.kind.capitalize()} workspace {self.id}"


class LogEntry(models.Model):
    """One entry in a workspace's log, stored exactly as received. Control
    entries and changes share `seq`."""

    CONTROL, CHANGE = "control", "change"

    workspace = models.ForeignKey(
        Workspace, on_delete=models.CASCADE, related_name="entries"
    )
    seq = models.PositiveBigIntegerField()
    kind = models.CharField(max_length=7)
    # control body, or change envelope (canonical CBOR, signed)
    body = models.BinaryField()
    nonce = models.BinaryField(null=True)
    ciphertext = models.BinaryField(null=True)
    signature = models.BinaryField()
    received_at = models.DateTimeField(auto_now_add=True)

    # Read from the signed bytes, for queries and enforcement.
    change_id = models.UUIDField(null=True, unique=True)
    author = models.UUIDField(null=True)
    device_id = models.UUIDField(null=True)
    device_seq = models.PositiveBigIntegerField(null=True)
    # a change's: its first change names who added it, for alerts
    entity_id = models.UUIDField(null=True)

    class Meta:
        constraints = (
            models.UniqueConstraint(
                fields=["workspace", "seq"], name="one_entry_per_seq"
            ),
        )
        indexes = (
            models.Index(fields=["workspace", "kind", "seq"]),
            models.Index(fields=["workspace", "device_id", "device_seq"]),
            models.Index(fields=["workspace", "entity_id", "seq"]),
        )

    def __str__(self) -> str:
        """The kind of entry, its seq and its workspace."""
        return f"{self.kind.capitalize()} {self.seq} in workspace {self.workspace_id}"


class Membership(models.Model):
    """The server's copy of who belongs where, derived from control entries.
    Devices derive their own."""

    workspace = models.ForeignKey(
        Workspace, on_delete=models.CASCADE, related_name="memberships"
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="memberships"
    )
    role = models.CharField(max_length=40)
    active = models.BooleanField(default=True)
    # When the last leave or removal landed, and which it was: told to the
    # departed member alone.
    left_at = models.DateTimeField(null=True)
    removed = models.BooleanField(default=False)

    class Meta:
        constraints = (
            models.UniqueConstraint(
                fields=["workspace", "user"], name="one_membership"
            ),
        )

    def __str__(self) -> str:
        """The member, the role and the workspace, by ID."""
        return f"User {self.user_id} as {self.role} in workspace {self.workspace_id}"


class WrappedKey(models.Model):
    """A workspace key for one epoch, sealed to one member's exchange key.
    Opaque to the server."""

    workspace = models.ForeignKey(
        Workspace, on_delete=models.CASCADE, related_name="wrapped_keys"
    )
    epoch = models.PositiveIntegerField()
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="wrapped_keys"
    )
    sealed = models.BinaryField()

    class Meta:
        constraints = (
            models.UniqueConstraint(
                fields=["workspace", "epoch", "user"], name="one_key_per_epoch_member"
            ),
        )

    def __str__(self) -> str:
        """The epoch, the member and the workspace, by ID."""
        return (
            f"Key for epoch {self.epoch}, user {self.user_id}, "
            f"workspace {self.workspace_id}"
        )


class QueuedChange(models.Model):
    """A recurring occurrence written ahead of time; the server appends it to
    the log at `release_at`."""

    workspace = models.ForeignKey(
        Workspace, on_delete=models.CASCADE, related_name="queued"
    )
    change_id = models.UUIDField(unique=True)
    author = models.UUIDField()
    device_id = models.UUIDField(db_index=True)
    envelope = models.BinaryField()
    nonce = models.BinaryField()
    ciphertext = models.BinaryField()
    signature = models.BinaryField()
    release_at = models.DateTimeField(db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self) -> str:
        """The change and its workspace, by ID."""
        return f"Queued change {self.change_id} in workspace {self.workspace_id}"


class JoinRequest(models.Model):
    """An invitee waiting to be let in. An earner's device admits them by
    posting a `join` entry (protocol.md, D9)."""

    # void: the invite was cancelled before anyone let them in
    WAITING, ADMITTED, VOID = "waiting", "admitted", "void"

    workspace = models.ForeignKey(
        Workspace, on_delete=models.CASCADE, related_name="join_requests"
    )
    invite_id = models.UUIDField()
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="join_requests"
    )
    # signed with the invite link's key (protocol.md, Inviting someone)
    proof = models.BinaryField(max_length=64)
    status = models.CharField(max_length=8, default=WAITING)
    created_at = models.DateTimeField(auto_now_add=True)
    valid_until = models.DateTimeField()

    class Meta:
        constraints = (
            models.UniqueConstraint(
                fields=["workspace", "invite_id"], name="one_request_per_invite"
            ),
        )

    def __str__(self) -> str:
        """The person who asks, the workspace and the status."""
        return (
            f"Join request of user {self.user_id} to workspace "
            f"{self.workspace_id}: {self.status}"
        )


class Snapshot(models.Model):
    """An encrypted snapshot of a workspace at `seq`. The file is in the data
    volume; the server can't read it."""

    workspace = models.ForeignKey(
        Workspace, on_delete=models.CASCADE, related_name="snapshots"
    )
    seq = models.PositiveBigIntegerField()
    epoch = models.PositiveIntegerField()
    device_id = models.UUIDField()
    size = models.PositiveBigIntegerField()
    blob_hash = models.BinaryField(max_length=32)
    signature = models.BinaryField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self) -> str:
        """The seq and the workspace."""
        return f"Snapshot at seq {self.seq} of workspace {self.workspace_id}"
