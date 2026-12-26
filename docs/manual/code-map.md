# The map of the code

This page tells which folder and which module holds each part of Tallybound. Each source file starts with a comment that tells what it holds ([STYLE.md, "Doc comments"](../../STYLE.md#doc-comments)). Read that comment first when you open a file. [How data moves](data-flow.md) tells how the parts work together.

- [The top level](#the-top-level)
- [The server](#the-server)
- [The app](#the-app)
- [The user guide](#the-user-guide)
- [The screens](#the-screens)
- [The tests](#the-tests)
- [The tools, the vectors and CI](#the-tools-the-vectors-and-ci)
- [Where to start for a task](#where-to-start-for-a-task)

## The top level

| Path | What it holds |
| --- | --- |
| `server/` | The Django server: the JSON API, the log of each workspace, push and the background jobs |
| `client/` | The app, in TypeScript: the engine, the database worker, the service worker and the screens |
| `user-docs/` | The user guide: one MDX page for each feature, `sidebar.json` (the sequence of the pages), `favicon.png` and `logo.svg` |
| `docs-site/` | The build of the user guide with Starlight ([The user guide](#the-user-guide)) |
| `docs/manual/` | This manual |
| `spec/vectors/` | The shared test vectors. They are the contract between the server and the app ([protocol.md, "Formats only devices read"](../../protocol.md#formats-only-devices-read)) |
| `bin/` | The scripts that build, test and check the code in containers ([TESTING.md, "The commands"](../../TESTING.md#the-commands)) |
| `design/mockups/` | The mock-ups of the screens, as one HTML page |
| `.github/` | The workflows, the scripts of the workflows, Dependabot and the pull request template |
| `Dockerfile` | The stages of the image: `uv`, `build`, `dev`, `client`, `docs`, `docs-out`, `litestream`, `buildinfo` and `runtime` |
| `compose.yaml` | The stack of a server owner: `web`, `worker` and `redis` (Valkey) |
| `.gitleaks.toml` | The settings of the scan for secrets in CI |
| `.editorconfig`, `.vscode/` | The settings for editors ([STYLE.md, "Editors"](../../STYLE.md#editors)) |
| The Markdown files | The docs. [This manual's contents page](README.md) lists them |

## The server

The server is one Django project with three Django apps. It never sees the content of a workspace. It keeps the log, the keys that devices sealed, and the metadata that [protocol.md, "What the server admin can still see and do"](../../protocol.md#what-the-server-admin-can-still-see-and-do) lists.

### `server/tallybound/`: the project

| Module | What it holds |
| --- | --- |
| `settings.py` | All the settings. It reads each setting of a server owner from the environment. It also holds `MIN_RULES_VERSION`, `MAX_RULES_VERSION`, the CSP, the folder and the headers of the user guide (`DOCS_DIR`, `DOCS_CSP`, `docs_headers`) and `CELERY_BEAT_SCHEDULE` |
| `settings_e2e.py` | The settings of the test server of `bin/e2e` and `bin/device`, with no rate limits |
| `urls.py` | The paths: `/api/v1/health`, `/api/v1/status`, the API of the three apps, the "not found" page of the user guide for `/docs/`, and the page of the app for all other paths |
| `views.py` | The health check, the status, the page of the app, and `docs_missing` (the "not found" page of the user guide) |
| `about.py` | The data about this build and the versions that the server ran, for `/api/v1/status` |
| `http.py` | The helpers for the JSON API: the `api` decorator, `ApiError`, `field`, `key32`, `client_ip` and the rate limits |
| `middleware.py` | `RevokedDevice`, `RenewSession`, `LeaveOutConsole`, and `SendFiles` (whitenoise, for the files of the app and of the user guide) |
| `wire.py` | The wire format: canonical CBOR, the signing inputs, hashes and MACs. `client/src/wire.ts` does the same in the app |
| `live.py` | The stream of live updates (Server-Sent Events), with Valkey between the processes |
| `serve.py` | The start of the container: the migrations, Litestream, the server, and `restore` |
| `instance_secrets.py` | The secret key of Django. It comes from the environment, or the server makes it one time in the data folder |
| `treehash.py` | The hashes of the app files (`client_sha256`, `sw_sha256`) |
| `celery.py`, `asgi.py` | The Celery app and the ASGI app (uvicorn runs it) |
| `testing.py` | The test helpers that act as a device: keys, control entries and encrypted changes |
| `tests/` | The tests of the project modules, the wire vectors and the check of the doc comments |

### `server/accounts/`: users, devices and sign-in

| Module | What it holds |
| --- | --- |
| `models.py` | `User`, `Device`, `ServerSettings`, `ServerVersion`, `SigninReset`, `Pairing` and `Passkey` |
| `views.py` | The set-up, the salt, sign-up, sign-in, sign-out, the check again for sensitive actions (reauth), the password, the recovery copy and the replacement of keys |
| `passkeys.py` | The passkeys, through `py_webauthn` |
| `devices.py` | The list of devices, revoke, and the pairing of a new device |
| `tasks.py` | `prune`, which removes rows that the server does not use after a long time |
| `management/commands/` | The commands of a server admin: `signups`, `reset_signin` and `server_report` |

### `server/workspaces/`: the logs

| Module | What it holds |
| --- | --- |
| `models.py` | `Workspace`, `LogEntry`, `Membership`, `WrappedKey`, `QueuedChange`, `JoinRequest` and `Snapshot` |
| `projection.py` | The control rules and rules 1 to 3 of [protocol.md, "Validity"](../../protocol.md#validity-the-same-answer-on-every-device). It uses only the log. `client/src/rules.ts` is a port of this file |
| `log.py` | `append`: the server examines a batch of entries, gives each one its `seq`, and writes all of them or none of them. It also holds the side effects (memberships, keys, notifications, live messages) |
| `views.py` | The log, the members, the queue of recurring entries, the invites and join requests, the snapshots and the stream |
| `tasks.py` | `release_due`, which adds the queued changes to the logs at their time |

### `server/push/`: push notifications

| Module | What it holds |
| --- | --- |
| `models.py` | `PushSubscription` and `Reminder` (the sealed messages that wait for their time) |
| `views.py` | The public VAPID key, the push subscription, and the reminders that devices write |
| `alerts.py` | The notifications about the events that the server can see, for example `join-waiting` |
| `send.py` | Web Push to all the subscriptions of a user |
| `tasks.py` | `send_due_reminders` |
| `vapid.py` | The VAPID key. It comes from the environment, or the server makes it one time in the data folder |

### `server/tools/`

The tools that make the vectors (`make_vectors.py`, `make_rule_vectors.py`), the check of the doc comments (`check_docs.py`) and the check of the text of the docs (`check_text.py`). Run them with `bin/run` and `bin/docs`.

## The app

The app is in `client/`. `client/build.ts` builds it into `client/dist/`, and the server sends the files from that folder.

### The parts that run in a page, in a worker and in the service worker

| Module | Where it runs | What it holds |
| --- | --- | --- |
| `src/main.ts` | The page | The start point. It loads the custom elements and `<ib-app>` |
| `src/tallybound.ts` | The page | The `tallybound` object. Each call goes to the database worker of the tab |
| `src/worker.ts` | The database worker | One worker for each tab. One tab has a Web Lock, and its worker does the work for all tabs. `CALLS` lists the methods of the engine that a page can use |
| `src/engine.ts` | The database worker, and Node in the tests | The engine: all the work of the app except the screens. It is one class, `Engine`, in sections. Each section starts with a comment line `// --- <topic> ---` |
| `src/sw.ts` | The service worker | The offline copy of the app files, the check of each file against its hash, the move to a new version, and the push notifications |
| `src/sqlrun.ts` | The worker of the SQL console | The read-only copy of the data for the console |

### The engine and its modules

| Module | What it holds |
| --- | --- |
| `src/api.ts` | The client of the server: JSON over fetch, uploads, downloads and the stream of events |
| `src/wire.ts` | The wire format, as `server/tallybound/wire.py` has it. libsodium comes from here |
| `src/formats.ts` | The formats that only devices read: boxes, key bundles, links and derived IDs |
| `src/rules.ts` | The control rules and rules 1 to 3, a port of `server/workspaces/projection.py` |
| `src/content.ts` | The content rules (rule 4) and `RULES_VERSION` |
| `src/workspace.ts` | The log of one workspace on this device: it verifies, decrypts and applies each entry in `seq` order. It also builds the entries that the device sends |
| `src/storage.ts` | The SQLite databases on the device, and their schemas (`DEVICE_SCHEMA`, `WORKSPACE_SCHEMA`) |
| `src/snapshot.ts` | The snapshots: make, seal, sign and examine them |
| `src/check.ts` | The checked readers for data that the compiler cannot see ([STYLE.md, "Data that the compiler cannot see"](../../STYLE.md#data-that-the-compiler-cannot-see)) |
| `src/appcheck.ts`, `src/integrity.ts` | The check of a new version against the list of releases, and SHA-256 |
| `src/limits.ts` | The constants that the rules and the screens share |

### The calculations

These modules have no side effects. The engine reads the data and gives plain values to them. Thus the unit tests run them in Node.

| Module | What it calculates |
| --- | --- |
| `src/money.ts` | The formats of amounts and currencies |
| `src/months.ts` | The months of a workspace and the month's day |
| `src/loan.ts` | The plan of a loan: the EMIs, the principal and the interest |
| `src/reconcile.ts` | The difference between the bank and Tallybound, and the likely cause |
| `src/home.ts` | The share of each member of a household |
| `src/holdings.ts` | Which accounts hold the money of a long-term budget head |
| `src/debts.ts` | The debts between members |
| `src/repeat.ts` | The dates that a recurring rule makes |
| `src/card.ts` | The statement days and the due days of a card |
| `src/models.ts` | The budget models and the drafts |
| `src/analytics.ts` | The ranges and the sums of the Analytics screens |
| `src/statement.ts` | The read of a bank statement or of the import template |
| `src/exports.ts` | The CSV export, the zip, and the tables of the console (`SCHEMA`) |
| `src/sql.ts`, `src/sqlcopy.ts`, `src/sqldocs.ts` | The text of a console query, the read-only copy, and the words for the tables |
| `src/palette.ts` | The search of the command palette |
| `src/stickers.ts` | The stickers |
| `src/alerts.ts` | The text of a notification about the account of a member |

### The shared parts of the screens

| Module | What it holds |
| --- | --- |
| `src/ui/app.ts` | `<ib-app>`: the data that all the screens use, the choice of the screen for the status and the path, and the actions |
| `src/ui/util.ts` | The call to the engine, the settings for each device, and the functions that make words |
| `src/ui/words.ts` | The words for codes and dates, and the checks that the screens do |
| `src/ui/elements.ts` | `<ib-icon>` and `<ib-illustration>` |
| `src/ui/tokens.css`, `base.css`, `layout.css`, `app.css`, `fonts.css` | The design system ([design.md, "Where the design system lives"](../../design.md#where-the-design-system-lives)) |
| `src/ui/colours.ts` | The names of the accent colors and the group colors |
| `src/ui/passkey.ts`, `pin.ts`, `push.ts` | The passkey prompts, the checks of the app lock, and the push subscription |
| `src/ui/updates.ts` | The check of a waiting version before Reload |
| `src/ui/palette.ts`, `views.ts`, `tags.ts`, `stickers.ts` | The command palette, the saved views, the tags and the stickers on the screens |
| `src/ui/lazy.ts` | The two large libraries that load only when a screen uses them |

## The user guide

The pages are in `user-docs/`. The build is in `docs-site/`. The server sends the built guide at `/docs/`, and GitHub Pages has the guide of each version.

| Path | What it holds |
| --- | --- |
| `user-docs/*/*.mdx` | The pages. Each page is MDX with the frontmatter `title` and `description` |
| `user-docs/sidebar.json` | The groups of the side bar, and the pages in each group, by file name |
| `docs-site/package.json` | The npm packages of the build (Astro and Starlight). `npm run build` runs `pages.ts`, then `astro build` |
| `docs-site/pages.ts` | Copies the pages into `src/content/docs/`, adds the base path to each link, and compares the pages with `sidebar.json` |
| `docs-site/astro.config.mjs` | The settings of Starlight, and the environment values of the build |
| `docs-site/src/components/Banner.astro` | The version line at the top of each page, with the version menu on GitHub Pages |
| `docs-site/src/components/ThemeProvider.astro` | Keeps the storage of the page in memory when the sandbox stops `localStorage` |
| `.github/scripts/build_pages.py` | Builds the site of GitHub Pages: each release tag, `next`, `versions.json` and the list of releases |
| `.github/workflows/pages.yml` | Builds and publishes the site of GitHub Pages |

## The screens

Each file in `client/src/ui/screens/` holds functions that return Lit templates. A screen keeps its small state in `app.view`.

| File | The screens |
| --- | --- |
| `auth.ts`, `unlock.ts`, `join.ts`, `lock.ts` | Signed out (landing page, sign-up, sign-in), a locked device, an invite, and the app lock |
| `shell.ts` | The frame after the unlock: the top bar, the tabs or the sidebar, the workspace switcher and the notices |
| `books.ts`, `entries.ts`, `reconcile.ts`, `loans.ts`, `emis.ts` | Books: accounts, transfers and income, reconciliation, loans and EMIs |
| `budget.ts`, `monthday.ts`, `drafts.ts`, `projection.ts` | Budget: heads, groups, spends and refunds, the month's day, drafts, the projection and what-if |
| `log.ts`, `history.ts` | The Log, and the history of a record |
| `repeat.ts`, `debts.ts`, `imports.ts` | Recurring entries, debts between members, and imports |
| `analytics.ts`, `pivot.ts`, `sqlpage.ts`, `console.ts` | Analytics, pivots and tags, and the SQL console |
| `members.ts`, `devices.ts`, `settings.ts`, `notifications.ts`, `backups.ts` | Members, devices, Settings, notifications, exports and backups |
| `status.ts`, `sheets.ts` | The screens for problems, and the sheets that more than one screen opens |

## The tests

| Path | What it holds |
| --- | --- |
| `server/*/tests.py`, `server/*/test_*.py`, `server/tallybound/tests/` | The server tests. `bin/test` runs them |
| `client/test/*.test.ts` | The unit tests of the app. `engine.test.ts`, `lying_server.test.ts` and `timing.test.ts` also must have a server, which `bin/e2e` gives |
| `client/test/helpers.ts` | The helpers that run engines in Node against a real server |
| `client/e2e/` | The browser tests (Playwright). `docs.spec.ts` tests the user guide at `/docs/` |
| `client/device/` | The tests on a real iPhone ([client/device/README.md](../../client/device/README.md)) |

[Tests and failures](tests.md) tells how to run and read each layer.

## The tools, the vectors and CI

| Path | What it holds |
| --- | --- |
| `spec/vectors/wire-v1.json` | The bytes of the wire format and of the formats that only devices read |
| `spec/vectors/rules-v1.json` | Sample logs and the verdict for each entry |
| `client/tools/check_docs.ts`, `check_names.ts` | The check of the doc comments, and the checks of names that Oxlint does not have |
| `.github/workflows/ci.yml` | The jobs on each pull request and push to `main` ([TESTING.md, "What CI runs"](../../TESTING.md#what-ci-runs)) |
| `.github/workflows/release.yml` | The release workflow ([RELEASING.md, "What the workflow does"](../../RELEASING.md#what-the-workflow-does)) |
| `.github/workflows/security.yml` | Each week: `bin/lint` (with the audits) and the scan for secrets |
| `.github/workflows/pages.yml` | The site of GitHub Pages: the user guide of each version and the list of releases ([Work on the docs, "The user guide on GitHub Pages"](docs-work.md#the-user-guide-on-github-pages)) |
| `.github/scripts/` | `add_release.py` (the list of releases), `build_pages.py` (the site of GitHub Pages) and `compare_images.py` (the differences between two images) |
| `.github/dependabot.yml` | The weekly pull requests for updates |

## Where to start for a task

| Task | Start here |
| --- | --- |
| A server response or an error code | `server/<app>/urls.py`, then the view, then `server/tallybound/http.py` |
| Why the server refused an entry | `server/workspaces/log.py` (`append`), then `server/workspaces/projection.py` |
| Why a device ignored a change | `client/src/workspace.ts`, then `client/src/rules.ts` and `client/src/content.ts` |
| What a screen does when a person taps a button | The file in `client/src/ui/screens/`, then the engine method that it calls through `client/src/ui/util.ts` |
| A new method of the engine that a page must call | `client/src/engine.ts`, then `CALLS` in `client/src/worker.ts` |
| A sum or a date on a screen | The calculation module in the table above |
| The offline app or an update | `client/src/sw.ts`, `client/src/appcheck.ts` and `client/src/ui/updates.ts` |
| The image and the start of the container | `Dockerfile`, then `server/tallybound/serve.py` |
| A page of the user guide | `user-docs/`, then `docs-site/` ([Work on the docs, "The user guide"](docs-work.md#the-user-guide)) |
