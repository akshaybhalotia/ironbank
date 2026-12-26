# Operate a server

This page is for the person who runs a Tallybound server. It tells how to keep the server in operation, how to make sure that the backup works, and how to restore it. It also tells what to do for the usual problems, and how to help a person who cannot open their data. [DEPLOYING.md](../../DEPLOYING.md) gives the first start, the update and the move to a new machine. The [README](../../README.md#settings) gives each setting. This page does not repeat them.

- [Run a server](#run-a-server)
- [Backups](#backups)
- [Restore](#restore)
- [Problems on the server](#problems-on-the-server)
- [Help a person](#help-a-person)

In the commands, `<data folder>` is the folder on the host that `TALLYBOUND_DATA_PATH` names. In the containers, the data folder is always `/data`. If you use the default Docker volume `tallybound_data`, use the commands for the volume.

## Run a server

### What runs

`compose.yaml` starts 3 services from one image:

| Service | What it runs | Its data |
| --- | --- | --- |
| `web` | `python3 -m tallybound.serve` (the `CMD` of the `Dockerfile`): the migrations, then Litestream, which runs the web server (uvicorn) as its child process | The database `/data/tallybound.sqlite3`, the folder `/data/secrets`, the file `/data/litestream.yml`, and the backup copy in `/backup` |
| `worker` | `celery -A tallybound worker --beat`: the background jobs, and the scheduler of the periodic jobs | The same database. The scheduler keeps its state in `/data/celerybeat-schedule` |
| `redis` | Valkey: the queue of the jobs, the cache and the messages of the live updates | None. `compose.yaml` turns off the save to disk (`--save ""` and `--appendonly no`) |

When the `web` service starts, the function `serve` in [`server/tallybound/serve.py`](../../server/tallybound/serve.py) does these steps:
1. It records the start and does the migrations (`migrate`). Then it records the version for `/api/v1/status`.
2. It writes a warning if `WEB_CONCURRENCY` or `CELERY_WORKER_CONCURRENCY` is more than the number of CPU cores.
3. It writes `/data/litestream.yml` (the function `litestream_config`). The replica is the bucket in `LITESTREAM_REPLICA_URL` if that setting has a value. If not, the replica is the folder `/backup/tallybound`.
4. If it wrote a config, Litestream replaces the process (`litestream replicate -exec`). Then Litestream starts `python3 -m tallybound.serve app` as its child process.
5. If it did not write a config, it writes a warning that there is no backup. Then it runs the web server with no backup.

The periodic jobs are in `CELERY_BEAT_SCHEDULE` in [`server/tallybound/settings.py`](../../server/tallybound/settings.py):
- `workspaces.tasks.release_due`, each 10 seconds: it adds the queued changes to the logs when their time comes.
- `push.tasks.send_due_reminders`, each 15 seconds: it sends the reminders that are due.
- `accounts.tasks.prune`, one time each day: it removes the join requests, reset links and sent reminders that the server does not use.

The `worker` service also runs the scheduler. Thus, run only one `worker` container. Two schedulers start each job two times.

### Start a server

**Goal:** start Tallybound on a server that you control.

**Before you start:** the items in [DEPLOYING.md, "What you need"](../../DEPLOYING.md#what-you-need). These are a Linux machine with Docker, a name with HTTPS, and a second disk or a bucket.

**Steps:**
1. Do the steps in [DEPLOYING.md, "First start"](../../DEPLOYING.md#first-start).
2. Put the reverse proxy in front of the app ([DEPLOYING.md, "Put HTTPS in front"](../../DEPLOYING.md#put-https-in-front)).
3. Open the app immediately, and make the first account.
4. Keep a copy of the `secrets` folder ([Keep a copy of the secrets folder](#keep-a-copy-of-the-secrets-folder)).
5. Do the steps in [Check the health](#check-the-health).

**Result:** the health check gives `{"ok": true}`, and you can sign in.

**If it fails:** see [A database that does not start](#a-database-that-does-not-start).

### Check the health

**Goal:** find if the server, its database, the jobs and the backup operate.

**Before you start:** a shell on the server, in the folder of `compose.yaml`.

**Steps:**
1. Show the state of the services: `docker compose ps`.
2. Get the health response: `curl -fsS http://127.0.0.1:3000/api/v1/health`. If you changed `PORT`, use that port.
3. Read the last lines of the log of the server: `docker compose logs --tail 50 web`.
4. Read the last lines of the log of the jobs: `docker compose logs --tail 50 worker`.
5. Find the line from Litestream that tells that it copies the database: `docker compose logs web | grep 'replicating to'`.
6. Sign in. Then open `/api/v1/status` in the same browser. The [README](../../README.md#what-the-server-runs) tells what it shows.
7. Open `/docs/`. The user guide of the version of the image opens.

**Result:**
- `web` is `healthy`, and `worker` and `redis` are `running`.
- The health response is `{"ok": true}`. The health view does a query on the database (`SELECT 1`). Thus, this response also tells that the database opens.
- The log has no warning about the backup, and Litestream tells that it copies the database.
- `/api/v1/status` shows the version that you set in `TALLYBOUND_VERSION`.
- The version line at the top of the user guide names the same version.

**If it fails:**
- **`web` is `unhealthy`, or it starts again and again:** the health check in `compose.yaml` failed 3 times, at intervals of 30 seconds. See [A database that does not start](#a-database-that-does-not-start).
- **`worker` does not start:** the worker starts only after `web` is healthy (`depends_on` with `service_healthy`). Correct `web` first.
- **There is no line from Litestream:** see [Make sure that the backup copy works](#make-sure-that-the-backup-copy-works).
- **`/docs/` does not open, or it opens the page of the app:** see [Find the cause of a problem, "The user guide"](debugging.md#the-user-guide).
- **There is a warning about the CPU cores:** decrease `WEB_CONCURRENCY` or `CELERY_WORKER_CONCURRENCY` in `.env`. Then run `docker compose up -d`.

### Change a setting

**Goal:** change a setting of the server.

**Before you start:** the name and the meaning of the setting ([README, "Settings"](../../README.md#settings)).

**Steps:**
1. Change the line of the setting in `.env`, in the folder of `compose.yaml`.
2. Start the services again with the new value: `docker compose up -d`.
3. Do the steps in [Check the health](#check-the-health).

**Result:** Compose makes new containers for each service that has a changed setting. `docker compose ps` shows that they started a short time before.

**If it fails:**
- **The server does not start after a change to `TALLYBOUND_URL`:** the server refuses an `http://` address that is not `localhost`. The log tells the cause. Use an `https://` address.
- **Persons cannot use their passkeys:** a passkey operates only for the hostname of `TALLYBOUND_URL`. Put back the earlier hostname, or tell each person to add their passkeys again.

## Backups

The backup is a continuous copy of the database, which Litestream makes ([README, "Backups"](../../README.md#backups)). The backup holds only the database. It does not hold these items:
- **The `secrets` folder** in the data folder. You must keep a copy of it ([Keep a copy of the secrets folder](#keep-a-copy-of-the-secrets-folder)).
- **`.env` and `compose.yaml`.** Keep a copy of them with the copy of the `secrets` folder.
- **`litestream.yml` and `celerybeat-schedule`.** The server makes them again when it starts.
- **The data in Valkey.** Valkey has no data that you must keep.

### Make sure that the backup copy works

**Goal:** make sure that Litestream copies the database to its replica.

**Before you start:** `TALLYBOUND_BACKUP_DIR` on a different disk, or `LITESTREAM_REPLICA_URL` and its credentials, in `.env`.

**Steps:**
1. Find the line from Litestream in the log: `docker compose logs web | grep 'replicating to'`.
2. Find the warnings of `serve.py` about the backup: `docker compose logs web | grep -i 'backup'`.
3. If you use a folder, list the copy: `ls -l <backup folder>/tallybound`.
4. Make a change in the app, for example a spend. Then wait for one minute.
5. List the copy again, or list the bucket with the tool of your provider.

**Result:** the log has the line from Litestream and no warning. The copy has files, and their times change after a change in the app.

**If it fails:**
- **The warning tells that the app cannot write to the backup folder:** user 65532 must own the folder. Run `sudo chown 65532:65532 <backup folder>`. Then run `docker compose restart web`. If Docker made the folder `./backups`, root owns it, and this warning occurs.
- **The warning tells that there is no backup, and there is no other warning:** the container has no backup folder, and no bucket is set. Set `TALLYBOUND_BACKUP_DIR` or `LITESTREAM_REPLICA_URL` in `.env`. Then run `docker compose up -d`.
- **Litestream writes errors about the bucket:** examine the credentials and the region. If the bucket is in a different region, add `?region=<region>` to `LITESTREAM_REPLICA_URL` ([README, "Settings"](../../README.md#settings)).

### Keep a copy of the secrets folder

**Goal:** keep a copy of the keys of the server, apart from the backup.

**Before you start:** the server started one time, thus it made the keys. You have a safe location for the copy, for example an encrypted disk that is not on the server.

The `secrets` folder holds these files ([`server/tallybound/instance_secrets.py`](../../server/tallybound/instance_secrets.py) and [`server/push/vapid.py`](../../server/push/vapid.py)):
- `django_secret_key`: it signs the sessions. If `DJANGO_SECRET_KEY` is set, the server uses that value, and it does not make this file.
- `vapid_private.pem`: the key for push notifications. If `VAPID_PRIVATE_KEY` is set, the server uses that value, and it does not make this file.
- `salt_key`: the key that makes the false salts for usernames that are not on the server ([protocol.md, "The password, split in two"](../../protocol.md#the-password-split-in-two)).

**Steps:**
1. If the data is in a host folder, copy the folder: `sudo cp -a <data folder>/secrets <copy folder>`.
2. If the data is in the Docker volume, make a folder for the copy that user 65532 owns: `sudo mkdir -p <copy folder> && sudo chown 65532:65532 <copy folder>`.
3. Then copy the folder with Python, because the image has no shell:
   ```sh
   docker compose run --rm --no-deps -v <copy folder>:/to web \
     python3 -c "import shutil; shutil.copytree('/data/secrets', '/to', dirs_exist_ok=True)"
   ```
4. Move the copy to the safe location, together with `.env` and `compose.yaml`.

**Result:** the copy has the files in the list above. If `.env` sets a key, the copy does not have the file of that key.

**If it fails:** if `copytree` gives `PermissionError`, user 65532 does not own the copy folder. Do step 2 again.

### Do a test restore

**Goal:** make sure that you can build the database again from the backup, with no change to the server.

**Before you start:**
- A second machine with Docker, or a different folder on the same machine.
- A copy of `compose.yaml` and `.env`.
- If you use a folder for the backup, a copy of the backup folder. User 65532 must own the copy, because `serve.py` uses the folder only if it can write to it.
- The output of `docker compose exec web python3 manage.py server_report` on the server, for the comparison.

Do not start the test copy with `docker compose up` if it uses the bucket of the server. A server that starts writes to its replica.

**Steps:**
1. Make an empty data folder that user 65532 owns: `sudo mkdir -p <scratch data> && sudo chown 65532:65532 <scratch data>`.
2. On the same machine, use a different project name with `-p`, because `compose.yaml` always gives the name `tallybound`.
3. Restore into the empty folder:
   ```sh
   TALLYBOUND_DATA_PATH=<scratch data> TALLYBOUND_BACKUP_DIR=<copy of the backup folder> \
     docker compose -p tallybound-restore-test run --rm --no-deps web python3 -m tallybound.serve restore
   ```
4. Get the report from the restored database:
   ```sh
   TALLYBOUND_DATA_PATH=<scratch data> TALLYBOUND_BACKUP_DIR=<copy of the backup folder> \
     docker compose -p tallybound-restore-test run --rm --no-deps web python3 manage.py server_report
   ```
5. Compare the report with the report of the server.
6. Remove the scratch folder and the copy of the backup folder: `sudo rm -rf <scratch data> <copy of the backup folder>`.

**Result:** the report shows the same users, workspaces and number of log entries as the server. The changes of the last seconds before the copy can be absent.

**If it fails:**
- **The restore stops with the message "No backup is configured to restore from.":** the restore found no bucket. It also found no backup folder that it can write to. Examine `TALLYBOUND_BACKUP_DIR` and the owner of the copy.
- **The report shows an error about a table that is not there:** the restore found no replica, and it did not write a database (`-if-replica-exists`). Remove the files `tallybound.sqlite3*` from the scratch folder. Then examine the location of the replica.
- **The restore does nothing, and the scratch folder has a database:** the restore does not replace a database (`-if-db-not-exists`). Use an empty folder.

## Restore

**Goal:** build the database of the server again from the backup, after a lost disk or a damaged database.

**Before you start:**
- The backup settings in `.env`, as on the server.
- Your copy of the `secrets` folder. Without it, persons must sign in again and turn on notifications again. They keep their data.
- An empty data folder that user 65532 owns. If the earlier folder is there, move it to a different name. Do not remove it.

**Steps:**
1. Stop the app: `docker compose stop`.
2. Make the empty data folder: `sudo mkdir -p <data folder> && sudo chown 65532:65532 <data folder>`.
3. Put back the copy of the `secrets` folder: `sudo cp -a <copy folder>/secrets <data folder>/`. Do this before the restore, because the restore makes a new `django_secret_key` if it finds none.
4. Restore the database ([README, "Backups"](../../README.md#backups)): `docker compose run --rm --no-deps web python3 -m tallybound.serve restore`.
5. Get the report before you start the app: `docker compose run --rm --no-deps web python3 manage.py server_report`.
6. If the report shows the users and the workspaces, start the app: `docker compose up -d`.
7. Do the steps in [Check the health](#check-the-health).

If the data is in the Docker volume, keep a copy of the volume first. Then remove it with `docker volume rm tallybound_data`, and do the steps with the volume. To put back the secrets, use `docker compose run` with a second volume, as in [Keep a copy of the secrets folder](#keep-a-copy-of-the-secrets-folder).

**Result:** the report shows the users and the workspaces. Persons sign in as before. Their devices send the changes that the backup did not have, because each device keeps its unsent changes in its outbox.

**If it fails:**
- **The report shows an error about a table that is not there:** the restore did not write a database. Do not start the app, because it then makes a new, empty database. Remove the files `tallybound.sqlite3*` from the data folder. Then examine the backup settings, and do step 4 again.
- **Persons must sign in again:** the `secrets` folder was not the copy from the server. See [A lost secrets folder](#a-lost-secrets-folder).
- **For the other failures,** see [Do a test restore](#do-a-test-restore).

## Problems on the server

### A lost secrets folder

**Goal:** start the server again after the loss of its keys.

**Before you start:** a database, in the data folder or in the backup.

If the server does not find its keys, it makes new keys. Then these effects occur:
- **A new `django_secret_key`:** all sessions stop. All persons are signed out. When they sign in again, each device continues with the copy that it kept.
- **A new `vapid_private.pem`:** the push services refuse the push subscriptions of the earlier key. The logs of `web` and `worker` show a warning for each push that failed, with its status. Each person must turn notifications off and then on again, on each device.
- **A new `salt_key`:** the false salts for usernames that are not on the server change. Persons see no change.

**Steps:**
1. If you have a copy of the folder, stop the app: `docker compose stop`.
2. Put back the copy: `sudo cp -a <copy folder>/secrets <data folder>/`.
3. Start the app: `docker compose up -d`.
4. If you have no copy, start the app with no `secrets` folder. Then tell the persons the effects in the list above.
5. Keep a copy of the new folder ([Keep a copy of the secrets folder](#keep-a-copy-of-the-secrets-folder)).

**Result:** with the copy, persons stay signed in. With no copy, persons sign in again and keep all their data.

**If it fails:** the server can make new keys after you put back the copy. Then the files are not in `<data folder>/secrets`, or user 65532 cannot read them. Examine the path and the owner.

### A full disk

**Goal:** start the server again when the disk of the data or of the backup is full.

**Before you start:** a shell on the server, with `sudo`.

When the disk of the data is full, SQLite gives the error `database or disk is full`. The requests that write fail, and devices keep their changes in their outbox. When the disk of the backup is full, Litestream writes errors. The app continues, but with no new backup.

**Steps:**
1. Find the full disk: `df -h <data folder> <backup folder>`.
2. Show the space that Docker uses: `docker system df`.
3. Remove the images that no container uses: `docker image prune`.
4. Move the copies that you do not use off the disk, for example the copies that you made before a new release.
5. Start the services again: `docker compose restart`.
6. Do the steps in [Check the health](#check-the-health) and [Make sure that the backup copy works](#make-sure-that-the-backup-copy-works).

**Result:** `df -h` shows free space. The health check gives `{"ok": true}`, and Litestream copies the database again.

**If it fails:** if the database does not open after it starts again, see [A database that does not start](#a-database-that-does-not-start).

### A bad release

**Goal:** go back to the earlier release after a new release that does not operate.

**Before you start:** the version of the earlier release. Find it in your `.env`, or in `deployments` in `/api/v1/status`.

**Steps:**
1. Read the log: `docker compose logs --tail 100 web`.
2. Find if the new release changed the database. Compare `migrations` in `/api/v1/status` with the values before you installed it. Or, read the entry of the release in the [CHANGELOG](../../CHANGELOG.md).
3. Do the steps in [DEPLOYING.md, "Go back to an older release"](../../DEPLOYING.md#go-back-to-an-older-release).
4. Report the problem in an issue on GitHub, with the log. Do not include data of persons.

**Result:** `/api/v1/status` shows the earlier version, and the health check gives `{"ok": true}`.

**If it fails:**
- **The new release changed the database, and you have no copy from before it:** Litestream copies each change. Thus, the backup also has the changed database. Thus, you cannot go back. Stay on the new release, and wait for a patch release.
- **The devices moved to the new version of the app:** a device sees the earlier version as a new version. It does the check of updates on it ([README, "Checking the app's updates"](../../README.md#checking-the-apps-updates)).

### A loss of Valkey

**Goal:** start Valkey again after it stopped or lost its data.

**Before you start:** nothing. Valkey holds no data that you must keep.

Valkey holds the queue of the jobs, the cache and the messages of the live updates. When it starts again, these items are empty:
- **The jobs in the queue:** the server does not send the notifications that waited in the queue. The reminders and the queued changes are in the database. Thus, the scheduler sends or releases them at its next run.
- **The counters of the rate limits:** each limit starts again from zero.
- **The live updates:** devices connect again, and they get the new entries at their next sync.

**Steps:**
1. Start the service: `docker compose up -d redis`.
2. Start the other services again, to connect them: `docker compose restart web worker`.
3. Do the steps in [Check the health](#check-the-health).

**Result:** `docker compose ps` shows `redis` as `running`. The log of the worker has no errors about the connection.

**If it fails:** if `REDIS_URL` names a server that you supply, make sure that it operates and that the containers can connect to it.

### A database that does not start

**Goal:** find the cause when the `web` service does not start, and correct the cause.

**Before you start:** a shell on the server.

**Steps:**
1. Read the log: `docker compose logs --tail 100 web`.
2. Find the cause in the table below. Then do the step in its row.
3. Start the app: `docker compose up -d`.
4. Do the steps in [Check the health](#check-the-health).

| What the log shows | Cause | What to do |
| --- | --- | --- |
| `ImproperlyConfigured` about `TALLYBOUND_URL` | The address is not `http` or `https`, or it is `http://` and not `localhost` | Correct `TALLYBOUND_URL` in `.env` |
| `PermissionError` on a path in `/data` | User 65532 does not own the data folder | Run `sudo chown -R 65532:65532 <data folder>` |
| An error in a migration | The new release cannot change this database | See [A bad release](#a-bad-release) |
| `database or disk is full` | The disk is full | See [A full disk](#a-full-disk) |
| `database is locked`, again and again | A different process holds the database, for example a `docker compose run` that did not stop | Find that container with `docker ps`. Then stop it |
| `database disk image is malformed` | The database file is damaged | Move the data folder to a different name. Then do the steps in [Restore](#restore) |

**Result:** `docker compose ps` shows `web` as `healthy`.

**If it fails:** keep the log and a copy of the data folder. Then report the problem in an issue on GitHub, with the log. Do not include data of persons.

## Help a person

The server cannot read the data of a person, and the person who runs the server also cannot open it. Thus, an admin can help a person sign in, but cannot unlock their data. [protocol.md, "Recovery"](../../protocol.md#recovery) gives each loss, and how a person gets access again. The [README, "Server admin commands"](../../README.md#server-admin-commands) gives the commands.

### A person who forgot the password

**Goal:** let a person set a new password.

**Before you start:** the username of the person. Make sure that the request comes from that person, through a channel that you trust.

**Steps:**
1. If you do not know the username, show the list of users: `docker compose exec web python3 manage.py server_report`.
2. Make a reset link: `docker compose exec web python3 manage.py reset_signin <username>`.
3. Give the link only to that person, through a channel that you trust.
4. Tell the person to open the link and set a new password.
5. Tell the person to unlock the data with a device that is signed in, or with the recovery code.

**Result:** the command shows a link that starts with your `TALLYBOUND_URL` and contains `/reset-signin#`. The link operates one time, in the next 24 hours. After the reset, the person can sign in.

**If it fails:**
- **The command tells that there is no user with the username:** find the username in the report.
- **The app gives the error code `bad_link`:** the link expired, or a person used it before. Make a new link.
- **The person has no device and no recovery code:** see [A person who lost all devices and the recovery code](#a-person-who-lost-all-devices-and-the-recovery-code).

### A person who lost a device

A lost or stolen device is a risk to the data. See [Leaks, vulnerabilities and attacks, "A lost device"](security-response.md#a-lost-device).

### A person who lost all devices

**Goal:** help a person open their data on a new device.

**Before you start:** the person has the password or the recovery code.

**Steps:**
1. Tell the person to sign in on the new device with the password.
2. If the person also forgot the password, make a reset link ([A person who forgot the password](#a-person-who-forgot-the-password)).
3. Tell the person to unlock the data with the recovery code.
4. Tell the person to report the lost devices from the Devices screen in Settings, on the new device.

**Result:** the new device shows the workspaces of the person.

**If it fails:** if the person has no password and no recovery code, see the next procedure.

### A person who lost all devices and the recovery code

**Goal:** tell the person which data they can get back.

**Before you start:** make sure that the person has no device that is signed in, and no recovery code.

**Steps:**
1. Tell the person that no person can open their personal workspace again, because the server did not have their keys at any time.
2. Make a reset link, or let the person make a new account ([Open or close sign-up](#open-or-close-sign-up)).
3. Tell the person to ask an earner of each shared workspace for a new invite.
4. If the person has an export of their personal workspace, tell them to import it into a new personal workspace.

**Result:** the person joins each shared workspace again as a new identity, and sees the full history ([protocol.md, "D8"](../../protocol.md#d8-new-members-see-the-whole-history)).

**If it fails:** if a shared workspace has no other earner, no person can invite the person to it.

### Open or close sign-up

**Goal:** let new persons sign up, or stop them.

**Before you start:** nothing.

**Steps:**
1. Show the state: `docker compose exec web python3 manage.py signups`.
2. Open sign-up: `docker compose exec web python3 manage.py signups on`.
3. When the persons have their accounts, close it: `docker compose exec web python3 manage.py signups off`.
4. To use `TALLYBOUND_ALLOW_SIGNUPS` again, run `docker compose exec web python3 manage.py signups default`.

**Result:** the command tells if sign-up is open, if the value comes from the command or from `TALLYBOUND_ALLOW_SIGNUPS`, and the default.

**If it fails:** if the command gives an error about the database, the server did not start. See [A database that does not start](#a-database-that-does-not-start).

### What an admin cannot do

- **Unlock the data of a person.** A sign-in reset does not unlock the data ([protocol.md, "Recovery"](../../protocol.md#recovery)).
- **Read the data of a person,** in the database, in the backup or in the report. The admin sees only the metadata in [protocol.md, "What the server admin can still see and do"](../../protocol.md#what-the-server-admin-can-still-see-and-do).
- **Make a new recovery code** for a person. Only an unlocked device of the person can show or replace it.
- **Revoke a device of a person** with a command. The person reports the device from a different device ([Leaks, vulnerabilities and attacks, "A lost device"](security-response.md#a-lost-device)).
- **Remove the rate limits for one person** with a command. The counters are in Valkey, and each counter stops at the end of its period. To set all counters to zero, start Valkey again ([A loss of Valkey](#a-loss-of-valkey)).
