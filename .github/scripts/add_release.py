"""Add a release to the list of releases, and write its entry to a file.

Before a device uses a new version, it finds the hash of the service worker
of that version in ``releases.json`` (README, "Checking the app's
updates"). The script also writes the entry alone to
``releases/<version>.json``. The release workflow attests that file.

Run the script in the ``gh-pages`` checkout::

    python3 add_release.py <hashes.json> <version> <commit>
"""

import json
import sys
from datetime import UTC, datetime
from pathlib import Path


def main(hashes_path: str, version: str, commit: str) -> None:
    """Add the release to ``releases.json`` and write the file of its entry.

    :param hashes_path: The path of the JSON file that holds the two hashes.
    :param version: The version of the release.
    :param commit: The commit of the release.
    :raises SystemExit: If the file has no hashes, or if the list has the
        version already.
    """
    hashes = json.loads(Path(hashes_path).read_text())
    if not (hashes.get("client_sha256") and hashes.get("sw_sha256")):
        raise SystemExit(f"{hashes_path} does not have the hashes")
    listing = Path("releases.json")
    releases = json.loads(listing.read_text())["releases"] if listing.exists() else []
    if any(r["version"] == version for r in releases):
        raise SystemExit(f"the list has {version}")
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
    Path(".nojekyll").touch()  # GitHub Pages sends the files with no changes
    print(json.dumps(entry))


if __name__ == "__main__":
    main(*sys.argv[1:4])
