"""Give the data about the server that runs, for /api/v1/status.

The data is:

- the build (build.json, which is written when the image is built).
- when this server started.
- the versions that this server had.
- the app files that it sends.
- the migrations of the database.
"""

import json
import os
from datetime import datetime
from functools import cache

from django.conf import settings
from django.db.migrations.recorder import MigrationRecorder
from django.utils import timezone

from . import treehash

BUILD_FILE = settings.BASE_DIR / "build.json"
# serve() sets it one time. The child process of Litestream and the web
# workers get it from the environment.
STARTED = "IRONBANK_STARTED"
_imported = timezone.now()


@cache
def build() -> dict:
    """Read the data of the build from build.json.

    :returns: ``commit``, ``built``, ``image``, ``repo`` and ``version``. The
        version is ``dev`` if the file does not give one, for example in a
        local build.
    """
    try:
        data = json.loads(BUILD_FILE.read_text())
    except OSError, ValueError:
        data = {}
    return {k: data.get(k) for k in ("commit", "built", "image", "repo")} | {
        "version": data.get("version") or "dev"
    }


def mark_started() -> None:
    """Record the time at which the server started, in the environment."""
    os.environ[STARTED] = timezone.now().isoformat()


def started() -> datetime:
    """Get the time at which the server started.

    :returns: The time that ``mark_started`` recorded. If there is no time, or
        the time is not correct, the time at which this module was imported.
    """
    value = os.environ.get(STARTED)
    try:
        return datetime.fromisoformat(value) if value else _imported
    except ValueError:
        return _imported


def record_version() -> None:
    """Record the version of this server when the server starts.

    The first start of a version is its deployment.
    """
    from accounts.models import ServerVersion

    b = build()
    ServerVersion.objects.get_or_create(
        version=b["version"],
        commit=b["commit"] or "",
        defaults={"first_started": started()},
    )


@cache
def client_sha256() -> str | None:
    """Calculate one hash for all the app files that the server sends.

    The function calculates it one time in each process.

    :returns: The SHA-256 as hex, or None if the app is not built.
    """
    return treehash.client_sha256(settings.CLIENT_DIR)


@cache
def sw_sha256() -> str | None:
    """Calculate the hash of the service worker script.

    The function calculates it one time in each process.

    :returns: The SHA-256 as hex, or None if the app is not built.
    """
    return treehash.sw_sha256(settings.CLIENT_DIR)


def migrations() -> dict[str, str]:
    """Find the last migration of each Django app of ironbank in the database.

    :returns: A dict from the name of the Django app to the name of its last
        migration.
    """
    latest = {}
    for app, name in MigrationRecorder.Migration.objects.filter(
        app__in=("accounts", "workspaces", "push")
    ).values_list("app", "name"):
        latest[app] = max(latest.get(app, ""), name)
    return latest


def image() -> dict | None:
    """Tell where to find the image of this release, its digest and its signed
    provenance.

    :returns: The name of the image, and the commands that find its digest and
        examine its provenance. None for a local build, or if ``build.json``
        does not give the image and the repository.
    """
    b = build()
    if not (b["image"] and b["repo"]) or b["version"] == "dev":
        return None
    ref = f"{b['image']}:{b['version'].removeprefix('v')}"
    return {
        "name": ref,
        "find_digest": f"docker buildx imagetools inspect {ref}",
        "verify": f"gh attestation verify oci://{ref} --repo {b['repo']}",
    }
