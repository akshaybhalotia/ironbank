"""Instance secrets: taken from the environment if set, otherwise generated
once into the data volume.

Losing them loses no data: everyone signs in again and push subscriptions are
renewed.
"""

import functools
import os
import secrets
from pathlib import Path


def stored(data_dir: Path, name: str, make) -> str:
    folder = data_dir / "secrets"
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = folder / name
    try:
        return path.read_text().strip()
    except FileNotFoundError:
        pass
    value = make()
    # O_EXCL: if two processes start together, exactly one writes and both read
    # the same value.
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return path.read_text().strip()
    with os.fdopen(fd, "w") as f:
        f.write(value)
    return value


def secret_key(data_dir: Path) -> str:
    return os.environ.get("DJANGO_SECRET_KEY") or stored(
        data_dir, "django_secret_key", lambda: secrets.token_urlsafe(50)
    )


@functools.cache  # read on every sign-in attempt with an unknown username
def salt_key(data_dir: Path) -> bytes:
    """Key for made-up salts, so the salt lookup never reveals which usernames
    exist (protocol.md)."""
    return bytes.fromhex(stored(data_dir, "salt_key", lambda: secrets.token_hex(32)))
