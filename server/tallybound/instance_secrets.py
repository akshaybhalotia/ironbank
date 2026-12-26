"""Get the secrets of this installation.

Each secret comes from the environment, if it is set there. If not, the server
generates the secret one time and keeps it in the data volume.

If the server does not have these secrets, it generates new secrets. All the
data stays. All users sign in again, and the push subscriptions are made
again.
"""

import functools
import os
import secrets
from pathlib import Path


def stored(data_dir: Path, name: str, make) -> str:
    """Read a secret from the data volume, or generate it and write it there.

    :param data_dir: The data folder (``TALLYBOUND_DATA_DIR``).
    :param name: The name of the file that holds the secret.
    :param make: A function that generates a new value.
    :returns: The secret.
    """
    folder = data_dir / "secrets"
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = folder / name
    try:
        return path.read_text().strip()
    except FileNotFoundError:
        pass
    value = make()
    # ``O_EXCL``: if two processes start at the same time, only one process
    # writes the file. Then the two processes read the same value.
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return path.read_text().strip()
    with os.fdopen(fd, "w") as f:
        f.write(value)
    return value


def secret_key(data_dir: Path) -> str:
    """Get the secret key of Django.

    :param data_dir: The data folder (``TALLYBOUND_DATA_DIR``).
    :returns: ``DJANGO_SECRET_KEY`` if it is set, or the secret in the data
        volume.
    """
    return os.environ.get("DJANGO_SECRET_KEY") or stored(
        data_dir, "django_secret_key", lambda: secrets.token_urlsafe(50)
    )


# The server reads it each time a person tries to sign in with an unknown
# username.
@functools.cache
def salt_key(data_dir: Path) -> bytes:
    """Get the key that the server uses to make salts for unknown usernames.

    With these salts, the salt request does not show which usernames are in
    the database (protocol.md).

    :param data_dir: The data folder (``TALLYBOUND_DATA_DIR``).
    :returns: The key, 32 bytes.
    """
    return bytes.fromhex(stored(data_dir, "salt_key", lambda: secrets.token_hex(32)))
