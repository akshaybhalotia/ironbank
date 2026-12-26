# Deploying Tallybound

This guide tells you how to run Tallybound on your server. It also tells you how to update Tallybound and how to move it.
The [README](./README.md#settings) has the full list of settings. [RELEASING.md](./RELEASING.md) tells maintainers how
they make a release.

## Table of Contents

- [What you need](#what-you-need)
- [Choose where things go](#choose-where-things-go)
- [First start](#first-start)
- [Put HTTPS in front](#put-https-in-front)
- [Check that it works](#check-that-it-works)
- [Update to a new release](#update-to-a-new-release)
- [Go back to an older release](#go-back-to-an-older-release)
- [Move the data to a host folder](#move-the-data-to-a-host-folder)
- [Move to a new machine](#move-to-a-new-machine)

## What you need

- A Linux machine (amd64 or arm64) that has Docker and Compose v2. No other software is installed on the host.
- A name for the server, for example `tallybound.example.com`, and HTTPS for that name. HTTPS is necessary for passkeys,
  the offline app, push notifications and the storage of the app on each device. HTTP (not HTTPS) operates only on
  `localhost`.
- For backups: a second disk, or an S3-compatible bucket.

## Choose where things go

All the items in the table are settings in the `.env` file, which is next to `compose.yaml`. Each setting has a
default. Thus, you can omit the settings that are not necessary for you.

| What | Setting | Default |
| --- | --- | --- |
| The address that persons use | `TALLYBOUND_URL` | `http://localhost:3000` |
| The port that the reverse proxy connects to | `PORT` | `3000` |
| The host address that the port listens on | `TALLYBOUND_BIND_ADDRESS` | `127.0.0.1` |
| The database and the keys | `TALLYBOUND_DATA_PATH` | the Docker volume `tallybound_data` |
| The continuous backup copy | `TALLYBOUND_BACKUP_DIR` or `LITESTREAM_REPLICA_URL` | `./backups` |
| The release to run | `TALLYBOUND_VERSION` | `latest` |
| The contact for push services | `VAPID_SUBJECT` | the server's URL |

Some notes:

- **`TALLYBOUND_BIND_ADDRESS`:** if the reverse proxy is on the same machine, keep `127.0.0.1`. Then only that machine
  can connect to the app. Set an address of the machine only if the proxy is on a different machine. Do this only on a
  network that you trust, because the app trusts the "this was HTTPS" header of the proxy. For more information, see
  `TALLYBOUND_TRUSTED_PROXIES` in the [README](./README.md#settings).
- **`TALLYBOUND_DATA_PATH`:** to keep the data on a disk that you select, give an absolute path to a host folder, for
  example `/srv/tallybound/data`. The app runs as user 65532. Thus, that user must own the folder:
  `sudo mkdir -p /srv/tallybound/data && sudo chown 65532:65532 /srv/tallybound/data`. If the Docker volume has data,
  move the data first ([Move the data to a host folder](#move-the-data-to-a-host-folder)).
- **Backups:** put `TALLYBOUND_BACKUP_DIR` on a disk that is different from the disk of the data, or set a bucket. User
  65532 must also own the backup folder. The [README](./README.md#backups) gives more information.
- **`TALLYBOUND_VERSION`:** to stay on one release, set a version, for example `1.2.0`. If you use `latest`, each pull
  downloads the newest release.
- **`VAPID_SUBJECT`:** if the server has no public HTTPS name, set this setting. Examples are a `.local` name, or a
  name that only your home network knows. Use `mailto:` and an address at a real domain. If you do not do this, Apple's
  push service refuses the notifications for iPhones.

## First start

```sh
mkdir tallybound && cd tallybound
curl -fsSLO https://raw.githubusercontent.com/akshaybhalotia/tallybound/main/compose.yaml
cat > .env <<'END'
TALLYBOUND_URL=https://tallybound.example.com
TALLYBOUND_VERSION=1.2.0
TALLYBOUND_DATA_PATH=/srv/tallybound/data
TALLYBOUND_BACKUP_DIR=/mnt/other-disk/tallybound
END
docker compose up -d
```

- If you want `compose.yaml` to agree with your release, download it from the tag of that release, not from `main`.
  For example, replace `main` with `v1.2.0` in the address.
- At the first start, the server makes its keys (for sessions and for push). It keeps them in the `secrets` folder of
  the data. The backup does not include the keys. Thus, keep one copy of that folder in a safe place. If you lose the
  keys, all persons must sign in again and start notifications again. But they keep all their data.
- The first person who opens the app makes the first account. Open the app yourself immediately after it starts. After
  that, `TALLYBOUND_ALLOW_SIGNUPS` controls who can sign up.

## Put HTTPS in front

Put a reverse proxy in front of the app. Point the proxy at `127.0.0.1:3000` (or at the port that you set). The
[README](./README.md#serving-over-https) gives an example for Caddy and for Tailscale. In the proxy, set the maximum
request size to approximately 210 MB. With this limit, the proxy refuses an upload that is too large.

Passkeys operate only with the name in `TALLYBOUND_URL`. If you change the name, each person must add their passkeys
again.

## Check that it works

```sh
docker compose ps                      # web and worker are "healthy" or "running"
curl -fsS http://127.0.0.1:3000/api/v1/health
docker compose logs --tail 50 web      # warnings, for example about the backup folder
```

Open `/docs/` in a browser. It shows the user guide of the version that the server runs.

Sign in to the app. Then open `/api/v1/status` in the same browser. It shows the version, the commit and the versions
that the server ran ([README, "What the server runs"](./README.md#what-the-server-runs)).

To make sure that the image is the published image, see
[README, "What the server runs"](./README.md#what-the-server-runs).

## Update to a new release

1. Read the [CHANGELOG](./CHANGELOG.md) entry of the new release. A major version can have a step that you must do.
2. For a major version, first stop the app. Then keep a copy of the data:
   ```sh
   docker compose stop
   sudo cp -a /srv/tallybound/data /srv/tallybound/data-before-2.0.0
   ```
3. Set the new version in `.env` (`TALLYBOUND_VERSION=1.3.0`), or keep `latest`.
4. Download the new image. Then start it:
   ```sh
   docker compose pull
   docker compose up -d
   ```
5. Do the checks in [Check that it works](#check-that-it-works).

The server changes the database when it starts. Each device sees that a new version is available. Before the device
moves to the new version, it compares the version with the list of published releases
([README, "Checking the app's updates"](./README.md#checking-the-apps-updates)).

## Go back to an older release

Changes to the database go only forward. An older release can fail on a database that a newer release changed.

- **If the new release did not change the database:** set the older version in `TALLYBOUND_VERSION`. Then run
  `docker compose up -d`.
- **If it did:** stop the app. Put back the copy from step 2 of [Update](#update-to-a-new-release). Set the older
  version. Then start the app. The changes that persons made after the update are not in that copy.

## Move the data to a host folder

To move the data from the default Docker volume to `TALLYBOUND_DATA_PATH`, do these steps:

1. Make the folder. Then give it to user 65532 (see [Choose where things go](#choose-where-things-go)).
2. Stop the app. This prevents changes to the database during the copy:
   ```sh
   docker compose stop
   ```
3. Copy the data. The image has no shell. Thus, the copy uses Python:
   ```sh
   docker compose run --rm --no-deps -v /srv/tallybound/data:/to web \
     python3 -c "import shutil; shutil.copytree('/data', '/to', dirs_exist_ok=True)"
   ```
4. Set `TALLYBOUND_DATA_PATH=/srv/tallybound/data` in `.env`. Then start the app: `docker compose up -d`.
5. Do the checks in [Check that it works](#check-that-it-works). When all is correct, you can remove the old Docker
   volume: `docker volume rm tallybound_data`.

## Move to a new machine

1. On the old machine, stop the app: `docker compose stop`.
2. Copy `compose.yaml`, `.env` and the data folder to the new machine. Make sure that user 65532 continues to own the
   folder, for example with `sudo rsync -a`. If the data is in the Docker volume, first move it to a host folder.
3. On the new machine, start the app: `docker compose up -d`.
4. Point the name in `TALLYBOUND_URL` at the new machine. Keep the same name. If you change the name, persons cannot use
   their passkeys.

If you do not have a copy of the data folder, restore the data from the backup. The restore puts back the database, but
it does not put back the server's keys. The keys are in the `secrets` folder of the data, and the backup does not
include them. Without the keys, persons must sign in again and start notifications again. Thus, after the first start,
keep one copy of the `secrets` folder in a safe place, apart from the backup.

1. Start with an empty data folder. Put the copy of the `secrets` folder into it. Do this before the restore, because
   the restore makes a new secret key if it finds none.
2. Restore the database, then make sure that the report shows your users and workspaces:
   ```sh
   docker compose run --rm --no-deps web python3 -m tallybound.serve restore
   docker compose run --rm --no-deps web python3 manage.py server_report
   ```
3. If the report shows your data, start the app: `docker compose up -d`.

The restore refuses to write over a database that is there. If the restore finds no copy in the backup, it writes no
database, and the report shows an error. Do not start the app then: it makes an empty database, and Litestream starts
to copy that database to the backup. Examine the backup settings first. The
[developer manual](./docs/manual/operations.md#restore) gives more steps.
