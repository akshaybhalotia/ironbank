"""VAPID keys for Web Push: from VAPID_PRIVATE_KEY if set, otherwise generated once into the data volume."""

import functools
import os

from cryptography.hazmat.primitives import serialization
from django.conf import settings
from py_vapid import Vapid02, b64urlencode


@functools.cache
def key() -> Vapid02:
    if os.environ.get("VAPID_PRIVATE_KEY"):
        return Vapid02.from_string(os.environ["VAPID_PRIVATE_KEY"])
    path = settings.DATA_DIR / "secrets" / "vapid_private.pem"
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if not path.exists():
        v = Vapid02()
        v.generate_keys()
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as f:
                f.write(v.private_pem())
        except FileExistsError:
            pass
    return Vapid02.from_file(str(path))


def public_key() -> str:
    """The applicationServerKey the browser subscribes with (uncompressed P-256 point, base64url)."""
    raw = key().public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return b64urlencode(raw)


def claims() -> dict:
    # Push services want a contact; the server's own address is the least revealing one.
    subject = settings.IRONBANK_ORIGIN if settings.IRONBANK_ORIGIN.startswith("https://") else "mailto:admin@localhost"
    return {"sub": subject}
