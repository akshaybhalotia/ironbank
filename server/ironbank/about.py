"""What's running, for /api/v1/status: the build (build.json, written when the image is built), when this server
started, the versions it has run, the app's files it serves, and the database's migrations."""

import hashlib
import json
import os
from datetime import datetime
from functools import cache

from django.conf import settings
from django.db.migrations.recorder import MigrationRecorder
from django.utils import timezone

BUILD_FILE = settings.BASE_DIR / "build.json"
STARTED = "IRONBANK_STARTED"  # set once by serve(); Litestream's child and the web workers inherit it
_imported = timezone.now()


@cache
def build() -> dict:
    try:
        data = json.loads(BUILD_FILE.read_text())
    except OSError, ValueError:
        data = {}
    return {k: data.get(k) for k in ("commit", "built", "image", "repo")} | {"version": data.get("version") or "dev"}


def mark_started() -> None:
    os.environ[STARTED] = timezone.now().isoformat()


def started() -> datetime:
    value = os.environ.get(STARTED)
    try:
        return datetime.fromisoformat(value) if value else _imported
    except ValueError:
        return _imported


def record_version() -> None:
    """Called as the server starts: the first start on a version is its deployment."""
    from accounts.models import ServerVersion

    b = build()
    ServerVersion.objects.get_or_create(version=b["version"], commit=b["commit"] or "", defaults={"first_started": started()})


@cache
def client_sha256() -> str | None:
    """One hash of the app's files as served: each file's path and SHA-256, in path order (README, 'What's running')."""
    root = settings.CLIENT_DIR
    if not root.is_dir():
        return None
    total = hashlib.sha256()
    for f in sorted((p for p in root.rglob("*") if p.is_file()), key=lambda p: p.relative_to(root).as_posix()):
        total.update(f.relative_to(root).as_posix().encode() + b"\0" + hashlib.sha256(f.read_bytes()).digest())
    return total.hexdigest()


def migrations() -> dict[str, str]:
    latest = {}
    for app, name in MigrationRecorder.Migration.objects.filter(app__in=("accounts", "workspaces", "push")).values_list(
        "app", "name"
    ):
        latest[app] = max(latest.get(app, ""), name)
    return latest


def image() -> dict | None:
    """Where to find this release's image, its digest and its signed provenance; a local build has none."""
    b = build()
    if not (b["image"] and b["repo"]) or b["version"] == "dev":
        return None
    ref = f"{b['image']}:{b['version'].removeprefix('v')}"
    return {
        "name": ref,
        "find_digest": f"docker buildx imagetools inspect {ref}",
        "verify": f"gh attestation verify oci://{ref} --repo {b['repo']}",
    }
