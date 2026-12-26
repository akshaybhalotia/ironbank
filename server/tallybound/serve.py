"""Start the container. The runtime image has no shell.

- ``python3 -m tallybound.serve``: do the migrations. Then run the server as a
  child process of Litestream (if the config has a backup).
- ``python3 -m tallybound.serve app``: run only the server. Litestream starts
  this command.
- ``python3 -m tallybound.serve restore``: build the database again from the
  backup, if the data volume has no database.
"""

import logging
import os
import sys
from pathlib import Path

LITESTREAM = "/usr/local/bin/litestream"
BACKUP_DIR = Path("/backup")
log = logging.getLogger("tallybound.serve")


def _setup():
    """Prepare Django in this process."""
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "tallybound.settings")
    import django

    django.setup()


def _writable(path: Path) -> bool:
    """Find if the app can write to a folder.

    :param path: The folder.
    :returns: True if the app can write a test file there and remove it.
    """
    try:
        probe = path / ".tallybound-write-test"
        probe.write_text("ok")
        probe.unlink()
        return True
    except OSError:
        return False


def litestream_config(db_path: Path, data_dir: Path) -> Path | None:
    """Write the config of Litestream from the environment.

    Litestream 0.5 keeps one replica for each database. Thus the replica is
    one of these two (build.md):

    - the off-site bucket, if ``LITESTREAM_REPLICA_URL`` is set.
    - if not, the backup folder on a different disk.

    :param db_path: The path of the database file.
    :param data_dir: The folder for the config file.
    :returns: The path of the config, or None if there is no location for a
        replica.
    """
    if os.environ.get("LITESTREAM_REPLICA_URL"):
        # Litestream, not this code, reads the credentials from
        # ``LITESTREAM_ACCESS_KEY_ID`` and ``LITESTREAM_SECRET_ACCESS_KEY``.
        replica = "      - url: ${LITESTREAM_REPLICA_URL}\n"
    elif BACKUP_DIR.is_dir() and _writable(BACKUP_DIR):
        replica = f"      - type: file\n        path: {BACKUP_DIR / 'tallybound'}\n"
    else:
        if BACKUP_DIR.is_dir():
            log.warning(
                "The app (user 65532) cannot write to the backup folder. Thus, "
                "there is no backup copy. See the README, 'Backups'."
            )
        return None
    path = data_dir / "litestream.yml"
    path.write_text(f"dbs:\n  - path: {db_path}\n    replicas:\n" + replica)
    return path


def serve():
    """Prepare the database and start the server.

    This function records the start, does the migrations and records the
    version. It writes a warning if a concurrency value is more than the
    number of CPU cores. If the config has a backup, Litestream then runs the
    app. If not, this function runs the app.
    """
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
                "%s=%s is more than the %s CPU cores of this computer. A higher "
                "value does not make tallybound faster. See the README.",
                name,
                value,
                cores,
            )
    config = litestream_config(
        Path(settings.DATABASES["default"]["NAME"]), settings.DATA_DIR
    )
    if config and Path(LITESTREAM).exists():
        # Replace this process with Litestream, which runs the app as its child
        # process. The runtime image has no shell.
        args = [
            LITESTREAM,
            "replicate",
            "-config",
            str(config),
            "-exec",
            f"{sys.executable} -m tallybound.serve app",
        ]
        os.execv(LITESTREAM, args)  # noqa: S606
    log.warning(
        "There is no backup, because Litestream does not copy the database "
        "to a replica. See the README, 'Backups'."
    )
    app()


def app():
    """Run the web server (uvicorn) with the settings of tallybound."""
    _setup()
    import uvicorn
    from django.conf import settings

    uvicorn.run(
        "tallybound.asgi:application",
        # The server is in the container. Compose publishes the port on
        # 127.0.0.1 only.
        host="0.0.0.0",  # noqa: S104
        port=8000,
        workers=settings.WEB_CONCURRENCY,
        proxy_headers=True,
        # Do not use "*". The client can write an incorrect leftmost address.
        forwarded_allow_ips=settings.TRUSTED_PROXIES,
        log_level=settings.LOG_LEVEL.lower(),
    )


def restore():
    """Build the database again from the backup, if the data volume has no
    database.

    Litestream replaces this process and does the restore. It does not do the
    restore if there is a database, or if there is no replica. If there are no
    backup settings, the function stops the process with an error message.
    """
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
