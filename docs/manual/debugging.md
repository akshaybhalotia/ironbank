# Find the cause of a problem

This page tells how to find the cause of a problem in each part of tallybound. It tells where each part keeps its log and its data, and which tools show them. Each section names the code, so that you can read it next.

- [The server](#the-server)
- [The screens](#the-screens)
- [The engine and the worker](#the-engine-and-the-worker)
- [Sync](#sync)
- [Push and reminders](#push-and-reminders)
- [The service worker](#the-service-worker)
- [The user guide](#the-user-guide)

The procedures use two types of server:
- **The full stack** of `compose.yaml` ([The daily loop, "Run the full stack"](daily-loop.md#run-the-full-stack)). Its commands start with `docker compose`.
- **The test server** of `bin/e2e` ([The daily loop, "Run a test server without Compose"](daily-loop.md#run-a-test-server-without-compose)). Its commands use the container name `tallybound-dev-server`.

For a server in production, use the same commands in the folder of its `compose.yaml` ([Operate a server](operations.md#run-a-server)).

## The server

### The log

**Goal:** read the log messages of the web server and of the Celery worker.

**Before you start:** the full stack or the test server runs.

**Steps:**
1. If you want more messages, add `DJANGO_LOG_LEVEL=DEBUG` to `.env`.
2. If you changed `.env`, start new containers with the new settings: `docker compose up -d`.
3. Read the log of the web server: `docker compose logs -f web`.
4. Read the log of the worker: `docker compose logs -f worker`.
5. For the test server, read its log: `docker logs -f tallybound-dev-server`.

**Result:** the log shows one line for each request (from uvicorn), and the messages of Django and of the code.

**If it fails:**
- **The log shows no request lines:** the level is `WARNING` or `ERROR`. uvicorn uses the same level as `DJANGO_LOG_LEVEL` (`app` in `server/tallybound/serve.py`).

`server/tallybound/settings.py` sends all messages to the console (`LOGGING`). The values of `DJANGO_LOG_LEVEL` are `DEBUG`, `INFO`, `WARNING` and `ERROR`. The default is `INFO`.

### The health and the status

| Endpoint | Access | The response | Code |
| --- | --- | --- | --- |
| `/api/v1/health` | All persons | `{"ok": true}` if the server and its database answer | `health` in `server/tallybound/views.py` |
| `/api/v1/status` | A signed-in device | The build, the start time, the deployments, the hashes of the app files and the last migrations ([README.md, "What the server runs"](../../README.md#what-the-server-runs)) | `status` in `server/tallybound/views.py`, and `server/tallybound/about.py` |

- **To open the status,** sign in to the app. Then open `/api/v1/status` in the same browser.
- **`401` with `not_signed_in`:** the browser has no session.
- **`403` with `unknown_device`:** the session has no device, or the device is revoked.
- **`"version": "dev"`:** the image was built from a checkout, not by the release workflow. `server/tallybound/about.py` reads the version from `build.json`, which the `Dockerfile` writes.

### A request

**Goal:** find why the server refused a request, or why a request failed.

**Before you start:** the app is open in a browser that has developer tools.

**Steps:**
1. Open the developer tools, then open the Network panel.
2. Do the action in the app again.
3. Find the request to `/api/v1/…` that failed. The database worker sends these requests, not the page.
4. Read the status and the JSON body of the response.
5. Find the error code in the code of the server: `git grep -n '"<error code>"' server/`.
6. If the status is 500, find the exception in the log of the server.

**Result:** you know the error code and the line of the server that sent it.

**If it fails:**
- **The request does not show:** some browsers show the requests of a web worker only in the developer tools of that worker. Select the worker in the developer tools.
- **The response is `403` with a CSRF error:** the engine sends the CSRF token from the header `X-CSRFToken` of the last response. The token changes at sign-in.

Each error of the API has the same form: `{"error": "<code>", "message": "<text>", …}`, with more fields for some errors (`error_response` and `ApiError` in `server/tallybound/http.py`).

### The database

**Goal:** read the data of the server with Python, in the container.

**Before you start:** the full stack runs.

**Steps:**
1. Open the Django shell in the web container: `docker compose exec web python3 manage.py shell`.
2. Read the data with the models, for example: `from workspaces.models import LogEntry; LogEntry.objects.count()`.
3. To send one command with no interactive shell, use `-c`:
   ```sh
   docker compose exec web python3 manage.py shell -c "from workspaces.models import Workspace; print(Workspace.objects.count())"
   ```
4. For the counts of users, devices, workspaces and entries, run `docker compose exec web python3 manage.py server_report`.
5. For the test server, use `docker exec -it tallybound-dev-server python3 manage.py shell`.

**Result:** the shell shows the values. The server cannot read the content of entries. Thus, you see only the metadata and the encrypted bytes.

**If it fails:**
- **`sh` or `bash` is not found:** the runtime image has no shell program. Run `python3` directly, as the steps do.
- **The database is empty in `bin/run`:** `bin/run` sets `TALLYBOUND_DATA_DIR=/tmp/data` in a new container. Thus, `bin/run python3 manage.py shell` opens an empty database. Use it to try code, not to read data.
- **`bin/run python3 manage.py shell` stops immediately:** `bin/run` does not open a terminal. Give it one: `RUN_ENV="-it" bin/run python3 manage.py shell`.
- **`database is locked`:** a different process writes. The settings wait for 10 seconds (`timeout` and `busy_timeout` in `server/tallybound/settings.py`). Try again. Do not write to the database by hand while the server runs.

These are the files in the data folder (`DATA_DIR`, from `TALLYBOUND_DATA_DIR`). In the stack, the data folder is `/data`, in the volume `tallybound_data` or in the folder that `TALLYBOUND_DATA_PATH` gives.

| File | Contents |
| --- | --- |
| `tallybound.sqlite3` | The database, in WAL mode. Litestream copies it to the backup |
| `test.sqlite3` | The database of the server tests (only in a test run) |
| `secrets/` | The secrets that the server generated: the secret key of Django and the VAPID key (`server/tallybound/instance_secrets.py`) |
| `celerybeat-schedule` | The state of the Celery beat scheduler |
| `litestream.yml` | The config of Litestream that the server writes when it starts (`litestream_config` in `server/tallybound/serve.py`) |

### The Celery jobs

The service `worker` of `compose.yaml` runs Celery with its beat scheduler (`--beat`). `CELERY_BEAT_SCHEDULE` in `server/tallybound/settings.py` gives the jobs:

| Name | Job | Interval |
| --- | --- | --- |
| `release-queued-changes` | `workspaces.tasks.release_due`: add the queued changes to the logs when their time comes | 10 seconds |
| `send-due-reminders` | `push.tasks.send_due_reminders`: send the reminders that are due | 15 seconds |
| `prune` | `accounts.tasks.prune`: remove the join requests, reset links and sent reminders 90 days after they stop (`KEEP`), and the expired sessions | One time each day |

**Goal:** run a job by hand and see its result.

**Before you start:** the full stack or the test server runs.

**Steps:**
1. Run the job in the web container, for example the release of queued changes:
   ```sh
   docker compose exec web python3 manage.py shell -c "from workspaces import tasks; print(tasks.release_due())"
   ```
2. For the test server, use `docker exec tallybound-dev-server` in place of `docker compose exec web`.
3. Read the number that the job prints.
4. Read the log of the worker for the scheduled runs: `docker compose logs -f worker`.

**Result:** `release_due` and `send_due_reminders` print the number of changes or reminders that they sent. `prune` prints the number of rows that it removed from each table.

**If it fails:**
- **The scheduled jobs do not run:** the worker waits until `web` is healthy (`depends_on` in `compose.yaml`). Look at `docker compose ps`.
- **The test server does not run the jobs on a schedule:** it has no Celery beat. Run the jobs by hand.
- **The worker cannot connect to Valkey:** look at `REDIS_URL` in `.env`. Without `REDIS_URL`, the code runs each task in the process that starts it (`CELERY_TASK_ALWAYS_EAGER`).

### The live stream

`/api/v1/stream` (`stream` in `server/workspaces/views.py`) sends Server-Sent Events to a signed-in device. `server/tallybound/live.py` makes the events.

- **Each frame** is `event: seq`, with `workspace_id` and `last_seq`. It does not contain content.
- **The first frames** give the last seq of each workspace of the user.
- **A keep-alive comment** comes after each 25 seconds without a message (`HEARTBEAT_SECONDS`).
- **With Valkey,** each web process gets the messages through one channel for each user. **Without Valkey,** the stream reads the database each 2 seconds.
- **If Valkey is not available** when the server appends entries, the log shows a warning that it could not publish a live message. The devices get the changes at their next sync.

To see the stream, open the Network panel of the developer tools. Then select the request to `/api/v1/stream`. The database worker opens the stream only while a tab of the app is visible (`updateLive` in `client/src/worker.ts`).

## The screens

**Goal:** find the cause of a problem on a screen.

**Before you start:** the test server runs with the test build ([The daily loop, "Run a test server without Compose"](daily-loop.md#run-a-test-server-without-compose)). You signed up in the app.

**Steps:**
1. Open the developer tools of the browser, then open the Console panel.
2. Read the errors in the console.
3. Use the Elements panel to find the element. The app is in the custom element `ib-app`, and the components are Lit elements.
4. Send a call to the engine from the console, for example: `await tallybound.call('listWorkspaces')`.
5. Compare the data of the engine with the screen. If the data is correct, the cause is in the screen.
6. If the cause is in a component, open it in the gallery ([The daily loop, "See the components"](daily-loop.md#see-the-components)).
7. To see the layout of a phone, use the device mode of the developer tools.

**Result:** you know if the cause is in the screen (`client/src/ui/`) or in the engine.

**If it fails:**
- **`tallybound` is not defined:** the app is not the test build. Only a build with `--gallery` or `--serve` sets `TALLYBOUND_TEST` (`client/build.ts`). Then `client/src/main.ts` gives `tallybound` to the page. `bin/e2e`, `bin/device` and the test server use this build. The image of a release and the full stack do not.
- **The call fails with `unknown call <name>`:** a page can use only the methods in the set `CALLS` in `client/src/worker.ts`.
- **The screen shows an earlier version:** read [The service worker](#the-service-worker).

## The engine and the worker

### How the worker runs

- **Each tab starts one database worker** (`client/src/worker.ts`). This is a web worker. It is not the service worker.
- **One tab has the lock.** The tab that gets the Web Lock `tallybound-leader` runs the engine. Only that worker opens the databases and sends requests to the server.
- **The workers of the other tabs** send the calls of their pages to that worker, through the BroadcastChannel `tallybound`. When the tab with the lock closes, a different tab gets the lock.
- **Some calls are not safe to send two times** (all calls that are not in `SAFE_AGAIN` in `client/src/worker.ts`). Such a call fails with the code `try_again` if the tab with the lock closes before it answers.
- **A call fails with the code `interrupted`** if the page goes into the back-forward cache of the browser (`client/src/tallybound.ts`).

To see which tab has the lock, run `await navigator.locks.query()` in the console of a tab of the app. The result shows `tallybound-leader` in `held`.

### The databases on the device

`client/src/storage.ts` keeps the SQLite databases in the private file system of the browser (OPFS), through the SAH pool of SQLite with the name `tallybound`:

| Database | Contents | Schema |
| --- | --- | --- |
| `device.sqlite3` | The account and its keys, the list of workspaces, the outbox, the changes that did not count, notifications and other data of this device | `DEVICE_SCHEMA` |
| `ws-<workspace ID as hex>.sqlite3` | One workspace: its control entries, keys, changes and the current values of each record | `WORKSPACE_SCHEMA` |

- **Viewers and private windows** keep the databases in memory. A reload removes them.
- **The SAH pool gives the files names that are not the names above.** Thus, a file browser for OPFS does not show which file is which database. Read the data through the engine, with the calls below.
- **A schema is a list of steps.** `pragma user_version` counts the steps that a database has (`migrate` in `client/src/storage.ts`). If a database has more steps than the app, the app stops with `this saved copy is from a newer version of the app`.

These tables help to find the cause of a problem:

| Table | Database | Contents |
| --- | --- | --- |
| `workspaces` | device | Each workspace on the device. `status` is `ok`, `unverifiable`, `update_app` or `gone`. `reason` gives the cause of a stop |
| `outbox` | device | The changes that the device did not send. `listWorkspaces` gives their number in `pending` |
| `attention` | device | The changes of this user that did not count, with their `code` |
| `changes` | workspace | Each data change in the log. `verdict` is `accept` or the code of the rule that the change broke. `server_fault` is 1 if a correct server must refuse that change |

The values of `status`:

| Status | Cause | Code |
| --- | --- | --- |
| `ok` | The workspace syncs | |
| `unverifiable` | A check failed, and the device stopped the sync of this workspace. For example, a control entry broke a rule, or a workspace key is missing | `pull` in `client/src/engine.ts` (`MissingKey`, `StopApplying`) |
| `update_app` | A change uses a rules version that is newer than the app knows, or the server refused a change with `rules_too_old` | `UpdateApp` and the refusals in `client/src/engine.ts` |
| `gone` | The server does not list the workspace for this user. The user left or was removed, or the server lost the workspace | `refresh` in `client/src/engine.ts` |

### Read the state of a workspace

**Goal:** read the status, the server faults and the changes that did not count, from the engine.

**Before you start:** the test build is open in a browser, and you signed in.

**Steps:**
1. Open the console of the developer tools.
2. List the workspaces, with `status`, `reason` and `pending`: `await tallybound.call('listWorkspaces')`.
3. Copy the `id` of the workspace.
4. Read its problems: `await tallybound.call('workspaceProblems', '<id>')`.
5. Read the changes that did not count, for all workspaces: `await tallybound.call('attention')`.

**Result:** `workspaceProblems` gives `status`, `serverProblems` (the `seq`, `verdict` and `author` of each server fault) and `snapshots` (the notes about snapshots). `attention` gives the `code` of each change that did not count.

**If it fails:**
- **The app is not the test build:** use the screens in their place. The path `/workspace` shows the status and the problems of a workspace. The path `/changes` shows the changes that did not count (`client/src/ui/screens/status.ts`).

### Build the copy of a workspace again

`reverify` in `client/src/engine.ts` removes the copy of a workspace on the device. Then it sets the status to `ok` and syncs again from the full log, never from a snapshot. The button of a stopped workspace on the screen `/workspace` uses it.

**Goal:** build the copy of a workspace again from the full log, after the cause of a stop is gone.

**Before you start:**
- You know the cause of the stop, and the cause is corrected. If not, the workspace stops again.
- The device is online.

**Steps:**
1. Open `/workspace` in the app, for the workspace that stopped.
2. Push the button that checks the workspace again.
3. In the test build, you can use the console in its place: `await tallybound.call('reverify', '<id>')`.

**Result:** the call gives the new status. The status is `ok` if the full log passes all checks.

**If it fails:**
- **The status is `unverifiable` again:** the log has the same problem. Read `reason` in `listWorkspaces`, and read [Sync](#sync).
- **The status is `update_app`:** install a newer version of the app.

## Sync

### Find why a change did not count

**Goal:** find the rule that a change broke, or the cause of a refusal.

**Before you start:** you have the device of the author of the change, or the test build in a browser.

**Steps:**
1. On the device of the author, open `/changes`. Or, in the test build, run `await tallybound.call('attention')`.
2. Write down the `code` of the change.
3. Find the code in the content rules: `git grep -n "'<code>'" client/src/content.ts`.
4. If it is not there, find it in the list of control rule codes: the object `codes` in `spec/vectors/rules-v1.json`.
5. If it is not there, find it in the server: `git grep -n '"<code>"' server/workspaces/`.
6. Read the code around the match. It gives the condition of the rule.

**Result:** you know the rule and the condition that the change did not obey.

**If it fails:**
- **The code is `refused`:** the server refused the change with no `reason`. Look at the log of the server at the time of the send.
- **The code is `no_such_entity`:** the change edits a record that does not exist on the device. Usually, the server refused the change that made the record.

These are the sources of the codes:

| Source | Code | Where the code is |
| --- | --- | --- |
| The content rules (rule 4). Only devices examine them | `bad_field`, `missing_field`, `not_allowed`, `no_such_entity` and other codes | `contentProblem` in `client/src/content.ts` |
| The control rules and rules 1 to 3. The server and the devices examine them | `not_a_member`, `stale_epoch`, `device_seq_gap` and other codes | `client/src/rules.ts`, `server/workspaces/projection.py`, and the list `codes` in `spec/vectors/rules-v1.json` |
| The policy of the server | `rules_too_old`, `rules_too_new`, `replayed`, `duplicate_id`, `keys_incomplete` | `server/workspaces/log.py`. `MIN_RULES_VERSION` and `MAX_RULES_VERSION` are in `server/tallybound/settings.py` |

### A workspace that stopped

A workspace stops when a check finds a problem that the device cannot ignore. [protocol.md, "Validity: the same answer on every device"](../../protocol.md#validity-the-same-answer-on-every-device) gives the causes, in its list "When a check finds a problem".

1. Read the `status` and the `reason` of the workspace ([Read the state of a workspace](#read-the-state-of-a-workspace)).
2. Find the text of `reason` in `client/src/engine.ts`, `client/src/workspace.ts` and `client/src/rules.ts`. It gives the check that failed.
3. If the cause is a missing key, look at the keys that the server sends with each page of the log (`offerKeys` in `client/src/engine.ts`).
4. When the cause is corrected, build the copy again ([Build the copy of a workspace again](#build-the-copy-of-a-workspace-again)).

### Server faults

A server fault is a change in the log that a correct server must refuse. The device ignores it, but the change keeps its seq. `serverProblems` in `client/src/workspace.ts` reads the rows of `changes` that have `server_fault = 1`.

- **One server fault** is a problem in the server code or in the server data. Find the `seq` in the log of the server, and compare it with the rule of its `verdict`.
- **A server fault that a person made on purpose** is an attack. Read [Leaks, vulnerabilities and attacks](security-response.md#an-attacked-server).

### Refusals of the server

When the server refuses an entry in an append, it sends the status `409` with the error `entry_rejected` (`Rejected.api_error` in `server/workspaces/log.py`). The body has `index` (the position of the entry in the batch) and `reason` (the code).

- **`device_not_current` or `device_seq_gap`:** the device gets the log first, and then sends again (`AFTER_PULL` in `client/src/engine.ts`).
- **`rules_too_old`:** the device sets the workspace to `update_app`.
- **Each other code:** the device puts the change in `attention`. It also removes the edits of the same record that wait behind the refused change.

Other refusals of the endpoint `workspaces/<id>/log` (`workspace_log` in `server/workspaces/views.py`):
- **`400` with `entry_rejected`:** an entry is not from this user or this device.
- **`reauth_required`:** a sensitive control entry must have a check of the password or the passkey a short time before ([protocol.md, "D6"](../../protocol.md#d6-sensitive-actions-need-the-password-or-a-passkey-again)).
- **`400` with `bad_field` or `missing_field`:** the JSON of the request is not correct.

## Push and reminders

### The parts

| Part | Code | Notes |
| --- | --- | --- |
| The VAPID key | `server/push/vapid.py` | It comes from `VAPID_PRIVATE_KEY`. If that is not set, the server generates it one time into `secrets/vapid_private.pem` in the data folder. If you lose it, the devices subscribe again |
| The VAPID subject | `claims` in `server/push/vapid.py` | `VAPID_SUBJECT`, if it is set. If not, `https://` and the hostname of `TALLYBOUND_URL`. For an `http://` address, `mailto:admin@localhost`. Apple refuses a subject that is not public |
| The send | `to_user` in `server/push/send.py` | It sends to each push subscription of each device of the user that is not revoked. If the push service answers 404 or 410, it deletes the subscription. Other failures write a warning with the status |
| The notifications of events | `server/push/alerts.py` | `after_commit` starts the task `alert` after the transaction commits |
| The reminders | `send_due_reminders` in `server/push/tasks.py` | It sends up to 200 reminders that are due and not sent. It marks each reminder before it sends it. If the recipient left the workspace, it deletes the reminder |
| The subscription of the device | `savePushSubscription` in `client/src/engine.ts` | The device sends its subscription to `push/subscription` again only if the subscription changed, or after 24 hours. The table `push_sent` records the last send |

### Send the due reminders by hand

**Goal:** send the reminders that are due, and see how many the server sent.

**Before you start:**
- The full stack or the test server runs.
- A device made a reminder, and its time came.

**Steps:**
1. Run the job in the web container:
   ```sh
   docker compose exec web python3 manage.py shell -c "from push import tasks; print(tasks.send_due_reminders())"
   ```
2. For the test server, use `docker exec tallybound-dev-server` in place of `docker compose exec web`.
3. Read the number that the job prints.

**Result:** the number is the count of reminders that the job sent. The device shows the notification.

**If it fails:**
- **The job prints `0`:** no reminder is due. Or, the recipient left the workspace, and the job deleted the reminder.
- **The job prints a number, but no notification shows:** look for the warning `push to a device failed with status` in the log. If there is no warning, the push service accepted the message. Then look at the device.
- **An iPhone gets no notifications:** the app must be on the Home Screen. A Safari tab gets no notifications ([TESTING.md, "Notifications"](../../TESTING.md#notifications)). If the server has no public HTTPS name, set `VAPID_SUBJECT`.
- **The notification shows only a general text:** no tallybound window was open to decrypt it. This is the design ([TESTING.md, "What the alerts show"](../../TESTING.md#what-the-alerts-show)).
- **A device does not get notifications after a change of the VAPID key:** the device sends its subscription again only after 24 hours. On the device, turn notifications off and on in Settings.

TESTING.md, ["Sealed alerts"](../../TESTING.md#sealed-alerts), gives the same procedure for the test server of `bin/device`. The browser tests replace the push service only in Chromium.

## The service worker

### How it works

`client/src/sw.ts` is the service worker. `client/build.ts` builds it into `client/dist/sw.js`, after the other files.

- **The version** (`VERSION`) is the first 16 hex characters of a hash of all the files in `dist/assets/` and of `index.html`. A build with no change gives the same version.
- **The cache** has the name `tallybound-<VERSION>`. At install, the worker gets `/` and each file in `FILES`. When a new version activates, it deletes the caches of the other versions.
- **The hashes:** `HASHES` gives the SHA-256 of each file. If a file does not agree with its hash, the worker gives the status 502 in place of the file. At install, such a file stops the install. Thus, that version never gets control.
- **The test build** sets `STRICT` to false. Then the worker gives a file that has no hash to the app. A release refuses such a file.
- **The worker never touches `/api/`.** It also does not answer for the gallery and the user guide (`/gallery/`, `/docs/`). The files of the password word lists and of the SQL console load when the app first uses them.

### The flow of a new version

1. When the page becomes visible, the app asks the browser for a new `sw.js` (`serviceWorker` in `client/src/ui/app.ts`).
2. The browser installs the new version. It waits, and the app shows a notice.
3. `checkWorker` in `client/src/ui/updates.ts` asks the new worker for its version. Then `checkScript` in `client/src/appcheck.ts` calculates the hash of its script, and finds the hash in the list of releases.
4. The device keeps the result in `localStorage`: `tallybound.appcheck.versions` (the last 5 versions) and `tallybound.appcheck.warned`. `tallybound.appcheck.off` is `1` if the user turned the check off.
5. The Reload button sends `update` to the worker that waits. Then that worker activates. Each tab reloads when its worker changes (`controllerchange`).

[README.md, "Checking the app's updates"](../../README.md#checking-the-apps-updates) gives the design and the limits of the check.

### The list of releases

- **The build reads `TALLYBOUND_RELEASE_LIST`** (`client/build.ts`). In the image, the `Dockerfile` gives it as the build argument `TALLYBOUND_RELEASE_LIST` of the stage `client`.
- **If it is not set,** a normal build uses the official list. The test build uses `https://releases.example.test/releases.json`.
- **With `off`,** the build removes the check.
- **The build writes the address into `client/dist/release-list.txt`.** The server reads that file when it starts, and adds the origin of an `https://` address to `connect-src` in the content security policy (`release_list_origin` in `server/tallybound/settings.py`).

### Remove a service worker that does not change

**Goal:** make a browser load the current version of the app.

**Before you start:**
- Export the data of the test account, if you want to keep it. The removal of the site data deletes the databases on the device.
- Use this procedure only on a test account or on a device that you control.

**Steps:**
1. Close all the tabs of the app but one.
2. In that tab, reload the page. If the app shows the notice of a new version, push its Reload button.
3. If the app does not change, open the developer tools. In Chromium, open the Application panel.
4. Open Service workers. Then push Unregister for the worker of the app.
5. Reload the page.
6. If the problem stays, open Storage in the Application panel. Then clear the site data.
7. Reload the page, and sign in again.

**Result:** the Application panel shows one service worker. Its script is the `sw.js` of the current build. `/api/v1/status` gives the same `sw_sha256` as the server.

**If it fails:**
- **The server sends the earlier build:** the server reads `client/dist` when it starts. Restart the test server after each build.
- **The install of the new version fails:** a file did not agree with its hash, and the worker stopped the install. Look for a 502 response in the Network panel. Build the app again, then restart the server.
- **A tab of an earlier build holds the lock, and the app waits at its logo:** close all the tabs of the app. On a phone, read [TESTING.md, "How it works"](../../TESTING.md#how-it-works).

## The user guide

The server sends the user guide at `/docs/` ([Work on the docs, "How the guide is built and sent"](docs-work.md#how-the-guide-is-built-and-sent)). The guide runs in a sandbox, thus some problems occur only there.

### A page of the guide that does not work

**Goal:** find why a page of `/docs/` does not open, or why its search, its theme or its questions do not work.

**Before you start:** the full stack or the test server, with a built guide. The test server of `bin/e2e` reads `docs-site/dist/`. Build it with `DIR=docs-site bin/npm run build`.

**Steps:**
1. Read the headers: `curl -fsS -D - -o /dev/null http://localhost:<port>/docs/`.
2. Make sure that `Content-Security-Policy` starts with `sandbox allow-scripts` and that `Access-Control-Allow-Origin` is `*`.
3. Open the page in a browser. Open the developer tools, then the Console panel.
4. Read each error. In the console, `origin` shows `null`, because the page has an origin of its own.
5. Open the Network panel, and reload. Look for a response with the status 404 or a blocked request.
6. Run the browser test of the guide: `bin/e2e docs.spec.ts`. It shows each console error, script error, failed response and CSP block.

**Result:** the headers are correct, the console has no errors, and `bin/e2e docs.spec.ts` passes.

**If it fails:**
- **`/docs/` shows the page of the app:** the server did not find the guide when it started, or the service worker of the app answered. In the image, the guide is in `/docs-site/dist/`. In a checkout, it is in `docs-site/dist/`. Build it, then restart the server. If the service worker answered, read [The service worker](#the-service-worker).
- **`/docs/` gives a 404 with no page:** the folder of the guide is not there (`DOCS_DIR` in `server/tallybound/settings.py`).
- **A script or the search index does not load, with an error about CORS:** a file of the guide has no `Access-Control-Allow-Origin`. The sandbox makes each request of the page a request from a different origin. Read `docs_headers` in `settings.py`.
- **An error tells that the browser refused `localStorage` or `sessionStorage`:** a script of the guide uses the storage before the script in `docs-site/src/components/ThemeProvider.astro`. That script keeps the storage in memory. Make sure that Starlight still uses this component.
- **The search finds nothing in Safari, and the console shows a block of `connect-src`:** in a sandbox, WebKit does not match `'self'` with the origin of the server. Thus `DOCS_CSP` also names the origin of `TALLYBOUND_URL`. Make sure that `TALLYBOUND_URL` is the address that the browser opens.
- **The console tells that a worker cannot load:** in the sandbox, a worker cannot load from the server. The script in `ThemeProvider.astro` removes `Worker` in the sandbox. Then Pagefind searches on the page, with no worker.
- **The console shows a CSP block:** the guide uses an item that `DOCS_CSP` does not permit. Do not add `allow-same-origin` to the sandbox. Change the guide, or add only the item that it must have, and tell the reason in the pull request.
- **A path with no slash at the end opens a different page:** the server sends a redirect to the path with a slash. A link in a page must have the slash ([Work on the docs, "Change a page of the user guide"](docs-work.md#change-a-page-of-the-user-guide)).
