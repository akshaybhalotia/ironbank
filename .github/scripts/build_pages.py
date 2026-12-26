"""Build the site of the user guide for GitHub Pages, with each version.

The site has one folder for each release tag (``vX.Y.Z``) and the folder
``next`` for ``main``, which is not released. ``versions.json`` lists the
folders for the version menu. The root page goes to the newest release, or
to ``next`` if there is no release. The workflow ``pages.yml`` runs this
script.

The site also has the list of releases: ``releases.json`` and
``releases/<version>.json`` (README, "Checking the app's updates"). The
release workflow adds each release to these files on the ``gh-pages``
branch. The script copies them from that branch. If the branch is not there,
the list has no releases.

Each version builds from its own commit, with the ``docs-out`` stage of its
own Dockerfile. Thus a version shows the guide as it was at its release. A
tag does not change, thus the script keeps each built tag in the cache
folder, and builds it again only if the commit of the tag changes.

Run it from the root of a checkout with all the tags::

    python3 .github/scripts/build_pages.py --repo <owner>/<name> \\
        --out site --cache .pages-cache
"""

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

TAG = re.compile(r"^v\d+\.\d+\.\d+$")
NEXT_LABEL = "next (not released)"


def git(*args: str) -> str:
    """Run git and give its output.

    :param args: The arguments of git.
    :returns: The output, without the spaces at the ends.
    """
    return git_bytes(*args).decode().strip()


def git_bytes(*args: str) -> bytes:
    """Run git and give its output as bytes.

    The arguments come from this script, and git is on the PATH of the runner.

    :param args: The arguments of git.
    :returns: The output.
    """
    command = ["git", *args]
    return subprocess.run(command, check=True, capture_output=True).stdout  # noqa: S603


def build(source: Path, out: Path, version: str, base: str, site: str) -> None:
    """Build the guide of one version into a folder.

    :param source: The checkout of the version.
    :param out: The folder for the built pages.
    :param version: The version: a tag, or "next".
    :param base: The path of the site, for example ``/tallybound/``.
    :param site: The origin of the site, for example ``https://owner.github.io``.
    """
    args = {
        "TALLYBOUND_VERSION": version,
        "DOCS_BASE": f"{base}{version}/",
        "DOCS_SITE": site,
        "DOCS_VERSIONS": f"{base}versions.json",
    }
    command = ["docker", "build", "-q", "--target", "docs-out", "--output", str(out)]
    for key, value in args.items():
        command += ["--build-arg", f"{key}={value}"]
    subprocess.run([*command, str(source)], check=True)  # noqa: S603


def copy_release_list(out: Path) -> int:
    """Copy the list of releases from the ``gh-pages`` branch into the site.

    :param out: The folder of the site.
    :returns: The number of releases in the list.
    """
    try:
        git("fetch", "-q", "origin", "gh-pages")
    except subprocess.CalledProcessError:
        (out / "releases.json").write_text(
            json.dumps({"releases": []}, indent=2) + "\n"
        )
        return 0
    for path in git("ls-tree", "-r", "--name-only", "FETCH_HEAD").split("\n"):
        if path == "releases.json" or path.startswith("releases/"):
            (out / path).parent.mkdir(parents=True, exist_ok=True)
            (out / path).write_bytes(git_bytes("show", f"FETCH_HEAD:{path}"))
    return len(json.loads((out / "releases.json").read_text())["releases"])


def main() -> None:
    """Build all the versions, then write versions.json, the root pages and
    the list of releases."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument(
        "--repo", required=True, help="the repository, as <owner>/<name>"
    )
    parser.add_argument(
        "--out", type=Path, required=True, help="the folder for the site"
    )
    parser.add_argument(
        "--cache", type=Path, required=True, help="the folder that keeps the built tags"
    )
    a = parser.parse_args()
    owner, name = a.repo.split("/")
    site = f"https://{owner.lower()}.github.io"
    base = "/" if name.lower() == f"{owner.lower()}.github.io" else f"/{name}/"

    shutil.rmtree(a.out, ignore_errors=True)
    a.out.mkdir(parents=True)
    a.cache.mkdir(parents=True, exist_ok=True)
    tags = [
        t
        for t in git("tag", "--list", "v*", "--sort=-v:refname").split("\n")
        if TAG.match(t)
    ]
    built = []
    for tag in tags:
        commit = git("rev-list", "-n", "1", tag)
        kept = a.cache / f"{tag}-{commit}"
        if not kept.is_dir():
            with tempfile.TemporaryDirectory() as tmp:
                git("worktree", "add", "--detach", tmp, tag)
                try:
                    if "AS docs-out" not in (Path(tmp) / "Dockerfile").read_text():
                        print(f"{tag}: no docs-out stage. The site leaves it out.")
                        continue
                    build(Path(tmp), kept, tag, base, site)
                finally:
                    git("worktree", "remove", "--force", tmp)
        shutil.copytree(kept, a.out / tag)
        built.append(tag)
    build(Path(), a.out / "next", "next", base, site)

    latest = built[0] if built else None
    versions = [{"name": "next", "label": NEXT_LABEL}]
    versions += [
        {"name": t, "label": f"{t} (newest)" if t == latest else t} for t in built
    ]
    (a.out / "versions.json").write_text(
        json.dumps({"latest": latest, "versions": versions}, indent=2) + "\n"
    )
    start = f"{base}{latest or 'next'}/"
    (a.out / "index.html").write_text(
        '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">\n'
        "<title>Tallybound user guide</title>\n"
        f'<meta http-equiv="refresh" content="0; url={start}">\n'
        f'<link rel="canonical" href="{site}{start}"></head>\n'
        f'<body><p><a href="{start}">The Tallybound user guide</a></p></body></html>\n'
    )
    shutil.copy(a.out / "next" / "404.html", a.out / "404.html")
    (a.out / ".nojekyll").write_text("")
    listed = copy_release_list(a.out)
    print(
        f"Versions: {', '.join(v['name'] for v in versions)}. The root goes to {start}"
    )
    print(f"The list of releases has {listed} releases.")


if __name__ == "__main__":
    sys.exit(main())
