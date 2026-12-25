"""Keep the logs of the workspaces, the members, the keys, the queue, the join
requests and the snapshots."""

from django.conf import settings
from django.db import models


class Workspace(models.Model):
    """A workspace, and the ``seq`` of the last entry in its log."""

    # The device that makes the workspace selects this ID. The ID is in the
    # signed ``create`` entry.
    id = models.UUIDField(primary_key=True)
    kind = models.CharField(max_length=10)  # personal | household
    created_at = models.DateTimeField(auto_now_add=True)
    last_seq = models.PositiveBigIntegerField(default=0)

    def __str__(self) -> str:
        """Give the type of workspace and its ID."""
        return f"{self.kind.capitalize()} workspace {self.id}"


class LogEntry(models.Model):
    """Keep one entry of the log of a workspace, as the server received it.

    Control entries and changes use one sequence of ``seq`` numbers.
    """

    CONTROL, CHANGE = "control", "change"

    workspace = models.ForeignKey(
        Workspace, on_delete=models.CASCADE, related_name="entries"
    )
    seq = models.PositiveBigIntegerField()
    kind = models.CharField(max_length=7)
    # The body of a control entry, or the envelope of a change (signed
    # canonical CBOR).
    body = models.BinaryField()
    nonce = models.BinaryField(null=True)
    ciphertext = models.BinaryField(null=True)
    signature = models.BinaryField()
    received_at = models.DateTimeField(auto_now_add=True)

    # The server reads these fields from the signed bytes. It uses them for
    # queries and to apply the rules.
    change_id = models.UUIDField(null=True, unique=True)
    author = models.UUIDField(null=True)
    device_id = models.UUIDField(null=True)
    device_seq = models.PositiveBigIntegerField(null=True)
    # Only for a change. The first change of an entity tells which member
    # added the entity. The server uses this for notifications.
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
        """Give the type of entry, its ``seq`` and its workspace."""
        return f"{self.kind.capitalize()} {self.seq} in workspace {self.workspace_id}"


class Membership(models.Model):
    """Keep the server's copy of which users are members of which workspaces.

    The server makes this copy from the control entries. Each device makes
    its copy.
    """

    workspace = models.ForeignKey(
        Workspace, on_delete=models.CASCADE, related_name="memberships"
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="memberships"
    )
    role = models.CharField(max_length=40)
    active = models.BooleanField(default=True)
    # The time of the last ``leave`` or ``remove`` entry, and which of the two
    # it was. The server tells this only to the member that went out.
    left_at = models.DateTimeField(null=True)
    removed = models.BooleanField(default=False)

    class Meta:
        constraints = (
            models.UniqueConstraint(
                fields=["workspace", "user"], name="one_membership"
            ),
        )

    def __str__(self) -> str:
        """Give the member, the role and the workspace, by ID."""
        return f"User {self.user_id} as {self.role} in workspace {self.workspace_id}"


class WrappedKey(models.Model):
    """Keep the workspace key of one epoch, sealed with the exchange key of one
    member.

    The server cannot read the key.
    """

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
        """Give the epoch, the member and the workspace, by ID."""
        return (
            f"Key for epoch {self.epoch}, user {self.user_id}, "
            f"workspace {self.workspace_id}"
        )


class QueuedChange(models.Model):
    """Keep an occurrence of a recurring rule that a device wrote before it.

    An occurrence is an entry that the rule makes. The device writes it before
    its day.

    The server adds the change to the end of the log at ``release_at``.
    """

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
        """Give the change and its workspace, by ID."""
        return f"Queued change {self.change_id} in workspace {self.workspace_id}"


class JoinRequest(models.Model):
    """Keep the request of a person with an invite, who waits for an earner.

    The device of an earner lets the person in with a ``join`` entry
    (protocol.md, D9).
    """

    # ``void``: the invite was canceled before an earner let the person in.
    WAITING, ADMITTED, VOID = "waiting", "admitted", "void"

    workspace = models.ForeignKey(
        Workspace, on_delete=models.CASCADE, related_name="join_requests"
    )
    invite_id = models.UUIDField()
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="join_requests"
    )
    # Signed with the key of the invite link (protocol.md, "Inviting
    # someone").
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
        """Give the user of the request, the workspace and the status."""
        return (
            f"Join request of user {self.user_id} to workspace "
            f"{self.workspace_id}: {self.status}"
        )


class Snapshot(models.Model):
    """Keep the data of an encrypted snapshot of a workspace at ``seq``.

    The file is in the data volume. The server cannot read the file.
    """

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
        """Give the ``seq`` and the workspace."""
        return f"Snapshot at seq {self.seq} of workspace {self.workspace_id}"
