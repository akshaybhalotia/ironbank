"""Get the VAPID keys for Web Push.

The key comes from ``VAPID_PRIVATE_KEY`` if it has a value. If not, the server
generates the key one time and keeps it in the data volume.
"""

import functools
import os

from cryptography.hazmat.primitives import serialization
from django.conf import settings
from py_vapid import Vapid02, b64urlencode

from ironbank import instance_secrets


def _new_pem() -> str:
    """Generate a new VAPID private key.

    :returns: The private key as PEM text.
    """
    v = Vapid02()
    v.generate_keys()
    return v.private_pem().decode()


@functools.cache
def key() -> Vapid02:
    """Get the VAPID private key of the server.

    :returns: The key from ``VAPID_PRIVATE_KEY``, or the key in the data
        volume.
    """
    if os.environ.get("VAPID_PRIVATE_KEY"):
        return Vapid02.from_string(os.environ["VAPID_PRIVATE_KEY"])
    return Vapid02.from_pem(
        instance_secrets.stored(
            settings.DATA_DIR, "vapid_private.pem", _new_pem
        ).encode()
    )


def public_key() -> str:
    """Get the ``applicationServerKey`` that the browser uses for a
    subscription.

    :returns: The public key as an uncompressed P-256 point, in base64url.
    """
    raw = key().public_key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )
    return b64urlencode(raw)


def claims() -> dict:
    """Make the VAPID claims for a push message.

    :returns: The claims. The subject is the URL of the server if
        ``IRONBANK_ORIGIN`` starts with ``https://``. If not, the subject is
        ``mailto:admin@localhost``.
    """
    # The push services must have a contact. The URL of the server gives the
    # minimum of information about the owner.
    subject = (
        settings.IRONBANK_ORIGIN
        if settings.IRONBANK_ORIGIN.startswith("https://")
        else "mailto:admin@localhost"
    )
    return {"sub": subject}
