"""The app's files' hashes: client_sha256, one hash of every file as served
(each path, a zero byte and the file's SHA-256, in path order), and sw_sha256,
the service worker's, which names every file's hash and which devices check
updates against (README, "What's running"). The release runs it in the image:
python3 -m ironbank.treehash /client/dist
"""

import hashlib
import json
import sys
from pathlib import Path


def client_sha256(root: Path) -> str | None:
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
    sw = root / "sw.js"
    return hashlib.sha256(sw.read_bytes()).hexdigest() if sw.is_file() else None


if __name__ == "__main__":
    root = Path(sys.argv[1])
    print(
        json.dumps({"client_sha256": client_sha256(root), "sw_sha256": sw_sha256(root)})
    )
