"""Adds a release to releases.json, the list devices check updates against (README, "Checking the app's updates"),
and writes its entry alone to releases/<version>.json, which the release attests.
    python3 add_release.py <hashes.json> <version> <commit>      (run in the gh-pages checkout)
"""

import json
import sys
from datetime import UTC, datetime
from pathlib import Path


def main(hashes_path: str, version: str, commit: str) -> None:
    hashes = json.loads(Path(hashes_path).read_text())
    if not (hashes.get("client_sha256") and hashes.get("sw_sha256")):
        raise SystemExit(f"no hashes in {hashes_path}")
    listing = Path("releases.json")
    releases = json.loads(listing.read_text())["releases"] if listing.exists() else []
    if any(r["version"] == version for r in releases):
        raise SystemExit(f"{version} is already listed")
    entry = {
        "version": version,
        "commit": commit,
        "published": datetime.now(UTC).isoformat(timespec="seconds"),
        "client_sha256": hashes["client_sha256"],
        "sw_sha256": hashes["sw_sha256"],
    }
    listing.write_text(json.dumps({"releases": [entry, *releases]}, indent=1) + "\n")
    Path("releases").mkdir(exist_ok=True)
    Path(f"releases/{version}.json").write_text(json.dumps(entry, indent=1) + "\n")
    Path(".nojekyll").touch()  # served as files, as they are
    print(json.dumps(entry))


if __name__ == "__main__":
    main(*sys.argv[1:4])
