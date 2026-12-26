"""Calculate the hashes of the app files.

- ``client_sha256`` is one hash for all the files, as the server sends them.
  For each file, in the sequence of the paths, it includes the path, a zero
  byte and the SHA-256 of the file.
- ``sw_sha256`` is the hash of the service worker. The service worker contains
  the hash of each file. Devices use this hash to find new releases
  (README, "What the server runs").

The release runs this module in the image:
``python3 -m tallybound.treehash /client/dist``
"""

import hashlib
import json
import sys
from pathlib import Path


def client_sha256(root: Path) -> str | None:
    """Calculate one hash for all the app files that the server sends.

    For each file, in the sequence of the paths, the hash includes the path, a
    zero byte and the SHA-256 of the file.

    :param root: The folder that holds the built app (client/dist).
    :returns: The SHA-256 as hex, or None if the folder is not there.
    """
    if not root.is_dir():
        return None
    total = hashlib.sha256()
    for f in sorted(
        (p for p in root.rglob("*") if p.is_file()),
        key=lambda p: p.relative_to(root).as_posix(),
    ):
        total.update(
            f.relative_to(root).as_posix().encode()
            + b"\0"
            + hashlib.sha256(f.read_bytes()).digest()
        )
    return total.hexdigest()


def sw_sha256(root: Path) -> str | None:
    """Calculate the hash of the service worker script.

    :param root: The folder that holds the built app (client/dist).
    :returns: The SHA-256 of ``sw.js`` as hex, or None if the file is not
        there.
    """
    sw = root / "sw.js"
    return hashlib.sha256(sw.read_bytes()).hexdigest() if sw.is_file() else None


if __name__ == "__main__":
    root = Path(sys.argv[1])
    print(
        json.dumps({"client_sha256": client_sha256(root), "sw_sha256": sw_sha256(root)})
    )
