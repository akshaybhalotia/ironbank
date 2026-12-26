"""Keep the accounts, devices, passkeys, pairings and server settings."""

import hashlib
import uuid
from datetime import timedelta

from django.conf import settings
from django.contrib.auth.base_user import AbstractBaseUser, BaseUserManager
from django.db import models
from django.utils import timezone


class UserManager(BaseUserManager):
    """Find the users for the sign-in framework of Django."""

    def get_by_natural_key(self, username):
        """Find a user by the username, in lowercase.

        :param username: The username, in uppercase or lowercase.
        :returns: The user.
        """
        return self.get(username=username.lower())


class User(AbstractBaseUser):
    """A tallybound account.

    ``password`` holds an Argon2 hash of the sign-in half of the stretched
    password (protocol.md). It does not hold the password. The server keeps
    all the keys that unlock data only as ciphertext that it cannot open.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)  # ty: ignore[incompatible-attribute-override]
    username = models.CharField(max_length=40, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)

    # These fields tell how the device stretches the password (Argon2id). The
    # values for each user can increase with time.
    kdf_salt = models.BinaryField(max_length=16)
    kdf_opslimit = models.PositiveIntegerField()
    kdf_memlimit = models.PositiveBigIntegerField()
    has_password = models.BooleanField(default=True)

    # The public keys, and locked copies of the private keys (protocol.md,
    # "Keys").
    identity_pk = models.BinaryField(max_length=32)
    exchange_pk = models.BinaryField(max_length=32)
    notify_pk = models.BinaryField(max_length=32)
    # The private keys of the user, encrypted with the master key of the user.
    private_bundle = models.BinaryField()
    # The master key, locked by the password key.
    umk_by_password = models.BinaryField(null=True)
    # The master key, locked by the recovery key.
    umk_by_recovery = models.BinaryField()

    USERNAME_FIELD = "username"
    objects = UserManager()


class Device(models.Model):
    """Keep a signed-in device.

    The certificate of the device is in the log of each workspace. This row is
    for sessions and pairing.
    """

    # The device sets its ID.
    id = models.UUIDField(primary_key=True)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="devices"
    )
    sign_pk = models.BinaryField(max_length=32)
    exchange_pk = models.BinaryField(max_length=32)
    name = models.CharField(max_length=60)
    created_at = models.DateTimeField(auto_now_add=True)
    last_seen_at = models.DateTimeField(auto_now=True)
    revoked_at = models.DateTimeField(null=True)

    def __str__(self) -> str:
        """Show the device and its user by ID. Do not show the name, because
        the user wrote it."""
        return f"Device {self.id} of user {self.user_id}"

    @classmethod
    def revoked(cls, user, device_id) -> bool:
        """Find if the user revoked a device.

        :param user: The user.
        :param device_id: The ID of the device.
        :returns: ``True`` if the user has the device and revoked it.
        """
        return cls.objects.filter(
            id=device_id, user=user, revoked_at__isnull=False
        ).exists()


class ServerSettings(models.Model):
    """Keep the settings that the server admin changes from the console.

    The table has one row.
    """

    # If the value is null, use ``TALLYBOUND_ALLOW_SIGNUPS``.
    allow_signups = models.BooleanField(null=True)

    def __str__(self) -> str:
        """Show the name of the one row of server settings."""
        return "Server settings"

    @classmethod
    def signups_open(cls) -> bool:
        """Find if the server lets new persons sign up.

        :returns: The value from the console. If the console has no value,
            the value from the settings.
        """
        row = cls.objects.first()
        if row is None or row.allow_signups is None:
            return settings.ALLOW_SIGNUPS_DEFAULT
        return row.allow_signups


class ServerVersion(models.Model):
    """Keep each version that this server used, and the first start of each.

    These rows are the deployments of the server, for ``/api/v1/status``.
    """

    version = models.CharField(max_length=64)
    commit = models.CharField(max_length=40, blank=True)
    first_started = models.DateTimeField()

    class Meta:
        constraints = (
            models.UniqueConstraint(
                fields=["version", "commit"], name="one_row_per_version"
            ),
        )

    def __str__(self) -> str:
        """Show the version and its commit."""
        return f"{self.version} ({self.commit or 'no commit'})"


class SigninReset(models.Model):
    """Keep a sign-in reset link that a user can use one time.

    The server admin makes the link from the console. The server keeps only
    the hash of the token.
    """

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    token_hash = models.BinaryField(max_length=32, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True)

    def __str__(self) -> str:
        """Show the reset and its user by ID. Do not show the token."""
        return f"Sign-in reset {self.pk} for user {self.user_id}"

    @staticmethod
    def digest(token: str) -> bytes:
        """Calculate the hash of a reset token.

        :param token: The token from the link.
        :returns: The SHA-256 of the token.
        """
        return hashlib.sha256(token.encode()).digest()


class Pairing(models.Model):
    """Keep the data that a pairing sends between two devices of a user.

    A pairing gives approval to a new device from a different device.

    The server cannot read the data of a pairing (protocol.md, "Adding a
    device").
    """

    TTL = timedelta(minutes=10)

    id = models.UUIDField(primary_key=True)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="pairings"
    )
    # The new device, which is locked at this time.
    device = models.ForeignKey(Device, on_delete=models.CASCADE)
    exchange_pk = models.BinaryField(max_length=32)
    # The MAC of ``exchange_pk``. Its key is the secret for this pairing only,
    # which the server does not see.
    mac = models.BinaryField(max_length=32)
    sealed_umk = models.BinaryField(null=True)
    sealed_mac = models.BinaryField(null=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self) -> str:
        """Show the pairing and its user by ID."""
        return f"Pairing {self.id} of user {self.user_id}"

    @classmethod
    def waiting(cls, user):
        """Find the new devices of a user that wait for approval.

        :param user: The user.
        :returns: The pairings that are not approved, not expired and not from
            a revoked device, in the sequence that they started.
        """
        return cls.objects.filter(
            user=user,
            sealed_umk__isnull=True,
            created_at__gt=timezone.now() - cls.TTL,
            device__revoked_at__isnull=True,
        ).order_by("created_at")


class Passkey(models.Model):
    """Keep a WebAuthn credential.

    The credential signs the user in to the server. It does not unlock data,
    because v1 does not use PRF.
    """

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="passkeys"
    )
    credential_id = models.BinaryField(max_length=1024, unique=True)
    public_key = models.BinaryField()
    sign_count = models.PositiveBigIntegerField(default=0)
    name = models.CharField(max_length=60)
    created_at = models.DateTimeField(auto_now_add=True)
    last_used_at = models.DateTimeField(null=True)

    def __str__(self) -> str:
        """Show the passkey and its user by ID. Do not show the name."""
        return f"Passkey {self.pk} of user {self.user_id}"
