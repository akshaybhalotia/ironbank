import hashlib
import uuid
from datetime import timedelta

from django.conf import settings
from django.contrib.auth.base_user import AbstractBaseUser, BaseUserManager
from django.db import models
from django.utils import timezone


class UserManager(BaseUserManager):
    def get_by_natural_key(self, username):
        return self.get(username=username.lower())


class User(AbstractBaseUser):
    """An ironbank account.

    `password` holds an Argon2 hash of the sign-in half of the stretched
    password (protocol.md), never the password. Everything that unlocks data is
    stored only as ciphertext the server can't open.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)  # ty: ignore[incompatible-attribute-override]
    username = models.CharField(max_length=40, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)

    # How the device stretches the password (Argon2id); raised per user over
    # time.
    kdf_salt = models.BinaryField(max_length=16)
    kdf_opslimit = models.PositiveIntegerField()
    kdf_memlimit = models.PositiveBigIntegerField()
    has_password = models.BooleanField(default=True)

    # Public keys, and locked copies of the private ones (protocol.md, Keys).
    identity_pk = models.BinaryField(max_length=32)
    exchange_pk = models.BinaryField(max_length=32)
    notify_pk = models.BinaryField(max_length=32)
    # the user's private keys, encrypted with their master key
    private_bundle = models.BinaryField()
    # master key locked by the password key
    umk_by_password = models.BinaryField(null=True)
    umk_by_recovery = models.BinaryField()  # master key locked by the recovery key

    USERNAME_FIELD = "username"
    objects = UserManager()


class Device(models.Model):
    """A signed-in device. Its certificate lives in each workspace's log; this
    row is for sessions and pairing."""

    id = models.UUIDField(primary_key=True)  # chosen by the device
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
        """The device and its user, by ID; not its name, which the user
        chose."""
        return f"Device {self.id} of user {self.user_id}"

    @classmethod
    def revoked(cls, user, device_id) -> bool:
        return cls.objects.filter(
            id=device_id, user=user, revoked_at__isnull=False
        ).exists()


class ServerSettings(models.Model):
    """Settings the server admin changes from the console. One row."""

    # null: follow IRONBANK_ALLOW_SIGNUPS
    allow_signups = models.BooleanField(null=True)

    def __str__(self) -> str:
        """The one row of server settings."""
        return "Server settings"

    @classmethod
    def signups_open(cls) -> bool:
        row = cls.objects.first()
        if row is None or row.allow_signups is None:
            return settings.ALLOW_SIGNUPS_DEFAULT
        return row.allow_signups


class ServerVersion(models.Model):
    """Each version this server has run, and when it first started on it: its
    deployments, for /api/v1/status."""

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
        """The version and its commit."""
        return f"{self.version} ({self.commit or 'no commit'})"


class SigninReset(models.Model):
    """A one-time sign-in reset link, made by the server admin from the
    console. Only its hash is stored."""

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    token_hash = models.BinaryField(max_length=32, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True)

    def __str__(self) -> str:
        """The reset and its user, by ID; never the token."""
        return f"Sign-in reset {self.pk} for user {self.user_id}"

    @staticmethod
    def digest(token: str) -> bytes:
        return hashlib.sha256(token.encode()).digest()


class Pairing(models.Model):
    """Relay for approving a new device from an existing one (protocol.md,
    Adding a device). Opaque to the server."""

    TTL = timedelta(minutes=10)

    id = models.UUIDField(primary_key=True)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="pairings"
    )
    # the new, still-locked device
    device = models.ForeignKey(Device, on_delete=models.CASCADE)
    exchange_pk = models.BinaryField(max_length=32)
    # over exchange_pk, keyed by the one-time secret the server never sees
    mac = models.BinaryField(max_length=32)
    sealed_umk = models.BinaryField(null=True)
    sealed_mac = models.BinaryField(null=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self) -> str:
        """The pairing and its user, by ID."""
        return f"Pairing {self.id} of user {self.user_id}"

    @classmethod
    def waiting(cls, user):
        """The user's new devices waiting for approval, oldest first."""
        return cls.objects.filter(
            user=user,
            sealed_umk__isnull=True,
            created_at__gt=timezone.now() - cls.TTL,
            device__revoked_at__isnull=True,
        ).order_by("created_at")


class Passkey(models.Model):
    """A WebAuthn credential. It signs the user in to the server; it doesn't
    unlock data (no PRF in v1)."""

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
        """The passkey and its user, by ID; not its name."""
        return f"Passkey {self.pk} of user {self.user_id}"
