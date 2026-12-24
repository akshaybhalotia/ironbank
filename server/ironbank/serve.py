"""Container entry point (the runtime image has no shell).

python3 -m ironbank.serve          migrate, then run the server under
Litestream (if a backup is configured) python3 -m ironbank.serve app      run
the server only (what Litestream starts) python3 -m ironbank.serve restore
rebuild the database from the backup, if the data volume has none
"""

import logging
import os
import sys
from pathlib import Path

LITESTREAM = "/usr/local/bin/litestream"
BACKUP_DIR = Path("/backup")
log = logging.getLogger("ironbank.serve")


def _setup():
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "ironbank.settings")
    import django

    django.setup()


def _writable(path: Path) -> bool:
    try:
        probe = path / ".ironbank-write-test"
        probe.write_text("ok")
        probe.unlink()
        return True
    except OSError:
        return False


def litestream_config(db_path: Path, data_dir: Path) -> Path | None:
    """Write Litestream's config from the environment. Returns its path, or
    None if there's nowhere to replicate.

    Litestream 0.5 keeps one replica per database, so it's one or the other
    (build.md): the off-site bucket when LITESTREAM_REPLICA_URL is set,
    otherwise the backup folder on another disk.
    """
    if os.environ.get("LITESTREAM_REPLICA_URL"):
        # Credentials come from LITESTREAM_ACCESS_KEY_ID /
        # LITESTREAM_SECRET_ACCESS_KEY, which Litestream reads itself.
        replica = "      - url: ${LITESTREAM_REPLICA_URL}\n"
    elif BACKUP_DIR.is_dir() and _writable(BACKUP_DIR):
        replica = f"      - type: file\n        path: {BACKUP_DIR / 'ironbank'}\n"
    else:
        if BACKUP_DIR.is_dir():
            log.warning(
                "The backup folder isn't writable by the app (user 65532), "
                "so there's no backup copy. See the README, 'Backups'."
            )
        return None
    path = data_dir / "litestream.yml"
    path.write_text(f"dbs:\n  - path: {db_path}\n    replicas:\n" + replica)
    return path


def serve():
    _setup()
    from django.conf import settings
    from django.core.management import call_command

    from . import about

    about.mark_started()
    call_command("migrate", interactive=False, verbosity=1)
    about.record_version()
    cores = os.cpu_count() or 1
    for name, value in (
        ("WEB_CONCURRENCY", settings.WEB_CONCURRENCY),
        ("CELERY_WORKER_CONCURRENCY", settings.CELERY_WORKER_CONCURRENCY),
    ):
        if value > cores:
            log.warning(
                "%s=%s is above this machine's %s CPU cores; "
                "it won't make ironbank faster. See the README.",
                name,
                value,
                cores,
            )
    config = litestream_config(
        Path(settings.DATABASES["default"]["NAME"]), settings.DATA_DIR
    )
    if config and Path(LITESTREAM).exists():
        # Hand over to Litestream, which runs the app as its child (no shell in
        # the runtime image).
        args = [
            LITESTREAM,
            "replicate",
            "-config",
            str(config),
            "-exec",
            f"{sys.executable} -m ironbank.serve app",
        ]
        os.execv(LITESTREAM, args)  # noqa: S606
    log.warning(
        "No backup configured: the database is not being replicated. "
        "See the README, 'Backups'."
    )
    app()


def app():
    _setup()
    import uvicorn
    from django.conf import settings

    uvicorn.run(
        "ironbank.asgi:application",
        host="0.0.0.0",  # noqa: S104 - inside the container; compose publishes it on 127.0.0.1 only
        port=8000,
        workers=settings.WEB_CONCURRENCY,
        proxy_headers=True,
        # never "*": the leftmost address is the client's to make up
        forwarded_allow_ips=settings.TRUSTED_PROXIES,
        log_level=settings.LOG_LEVEL.lower(),
    )


def restore():
    _setup()
    from django.conf import settings

    db = Path(settings.DATABASES["default"]["NAME"])
    config = litestream_config(db, settings.DATA_DIR)
    if not config:
        sys.exit("No backup is configured to restore from.")
    args = [
        LITESTREAM,
        "restore",
        "-config",
        str(config),
        "-if-db-not-exists",
        "-if-replica-exists",
        str(db),
    ]
    os.execv(LITESTREAM, args)  # noqa: S606


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    {"app": app, "restore": restore}.get(
        sys.argv[1] if len(sys.argv) > 1 else "", serve
    )()
