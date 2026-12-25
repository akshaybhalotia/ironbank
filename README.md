<!-- PROJECT LOGO -->
<div align="center">
  <h2>ironbank</h2>

  A self-hosted, end-to-end encrypted app for household money: accounts, budgets and splitting expenses.
  <br />
  <br />
  <a href="https://github.com/akshaybhalotia/ironbank/issues">Report Bug</a>
  ·
  <a href="https://github.com/akshaybhalotia/ironbank/issues">Request Feature</a>
  <br />
  <br />

![Python](https://img.shields.io/badge/Python-3776AB?logo=python&logoColor=white)
![Django](https://img.shields.io/badge/Django-092E20?logo=django&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-003B57?logo=sqlite&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white)
[![Code: AGPL-3.0-or-later](https://img.shields.io/badge/Code-AGPL--3.0--or--later-blue.svg)](./LICENSE)
[![Docs: CC BY-NC-SA 4.0](https://img.shields.io/badge/Docs-CC%20BY--NC--SA%204.0-lightgrey.svg)](./LICENSE-docs)

</div>

<!-- TABLE OF CONTENTS -->

## Table of Contents

- [About the Project](#about-the-project)
  - [Built With](#built-with)
- [Getting Started](#getting-started)
  - [Dependencies](#dependencies)
  - [Installing](#installing)
  - [Serving over HTTPS](#serving-over-https)
  - [Settings](#settings)
  - [Server admin commands](#server-admin-commands)
  - [Backups](#backups)
  - [What's running](#whats-running)
  - [Checking the app's updates](#checking-the-apps-updates)
  - [Run project locally](#run-project-locally)
  - [Run tests](#run-tests)
- [Versioning](#versioning)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [Support](#support)
- [License](#license)
- [Acknowledgments](#acknowledgments)
- [About Authors](#about-authors)

<!-- ABOUT THE PROJECT -->

## About The Project

> **Status:** in development. Step 1 is built: the server, the app's engine and its screens for accounts, devices, households and members. Step 2 is built: Books has accounts and each workspace's main currency, with transfers and income between them, reconciling against the bank with corrections, loans with their schedules and burndowns, and a member's account a household can use, and the Log lists everything with filters and search. Step 3 is under way: budget heads in groups, spends and refunds on them (which work offline), moving money between budget heads, Books' sum, months, with each budget head's ledger and what a target should do once it's reached, an income check with the month's leftover, Home and its members: each member's share, what they've handed over, and spends paid from a member's account, which accounts hold long-term budget heads' money, recording EMIs, importing bank statements, and stickers. Nothing is released.

ironbank keeps a household's money in one place:
- **Accounts,** reconciled with the bank.
- **Budgets,** with monthly, yearly and long-term heads.
- **Shared expenses,** split between members and settled up.

You run it on your own server. Each workspace is encrypted on its members' devices, so the server, and whoever runs it, stores only data it can't read. It works offline and syncs when you're back online.

**Where the details live:**
- [`prompt_enhancement.md`](./prompt_enhancement.md): every product and technical decision.
- [`protocol.md`](./protocol.md): the encryption and sync protocol, and the threat model.
- [`design.md`](./design.md): how it looks and feels, and where the design system lives: tokens, components, assets, the gallery and the mock-ups.
- [`todo.md`](./todo.md): what's deliberately left for later.
- [`build.md`](./build.md): decisions and changes made while building.

### Built With

- **Server:** Django, SQLite with Litestream, Celery with Valkey.
- **Client:** TypeScript, Lit and SQLite in WebAssembly.
- **Crypto:** libsodium on both sides.
- **Delivery:** Docker images, published to GitHub's container registry.

<!-- GETTING STARTED -->

## Getting Started

> So far you can sign up, make a household, invite people, manage your devices, and add accounts with their balances. These instructions are for trying it and for development. To run it on a server of your own, follow [DEPLOYING.md](./DEPLOYING.md).

**On each device:**
- **Passkeys** sign you in. To open your data on a new device, approve it from another of your devices, or use your recovery code.
- **The app lock** (Settings → App lock) covers the app with a PIN, or your face or fingerprint, on opening and after time away. It doesn't encrypt what's saved on the device; the device's own lock does that.
- **Notifications** are switched on per device, in Settings. On an iPhone, add ironbank to the Home Screen first: the browser offers them only there. Alerts never name anyone; the bell (phone) or Notifications (laptop) lists the details, alerts on or off.
- **Updates:** when a new version is out, the app says so; Reload moves every open tab onto it.

### Dependencies

- Docker with Compose v2. Nothing else is installed on the host; builds and tests run in containers.
- An HTTPS reverse proxy for anything beyond `localhost` (see [Serving over HTTPS](#serving-over-https)).

### Installing

```sh
mkdir ironbank && cd ironbank
curl -fsSLO https://raw.githubusercontent.com/akshaybhalotia/ironbank/main/compose.yaml
echo "IRONBANK_URL=https://ironbank.example.com" > .env   # your address; see Settings
docker compose up -d
```

- **The first account:** the first person to open the app creates it. After that, sign-up follows `IRONBANK_ALLOW_SIGNUPS`.
- **Updating:** `docker compose pull && docker compose up -d`. Database changes apply on start.

### Serving over HTTPS

Passkeys, the offline app, push notifications and the app's on-device storage all need HTTPS, or `localhost`. Plain HTTP on a home network doesn't work, by browser design.

- **The port:** `compose.yaml` publishes the app on `127.0.0.1:3000` by default, so a reverse proxy on the same machine can reach it and nothing else can. `PORT` and `IRONBANK_BIND_ADDRESS` change it.
- **[Caddy](https://caddyserver.com/)** gets a certificate automatically with this in its Caddyfile:
  ```
  ironbank.example.com {
      request_body {
          max_size 210MB
      }
      reverse_proxy 127.0.0.1:3000
  }
  ```
  The size limit makes the proxy refuse an oversized upload before it reaches the app. Snapshots are at most 200 MB, and the app only checks that after receiving the whole body.
- **[Tailscale](https://tailscale.com/kb/1312/serve):** `tailscale serve --bg 3000` serves it over HTTPS on your tailnet.
- **A proxy on another machine:** set `IRONBANK_BIND_ADDRESS` to an address of this machine that the proxy can reach. Only do this on a network you trust: the app trusts the proxy's "this was HTTPS" header. If the app sees the proxy at an address outside `IRONBANK_TRUSTED_PROXIES`' default (Docker run without its userland proxy shows the real one), add it there, or the app sees every client as the proxy, and per-address limits apply to everyone at once.

With an `https://` address in `IRONBANK_URL`, the app marks cookies secure, sends HSTS and redirects plain HTTP. It refuses to start with an `http://` address other than `localhost`.

### Settings

Put settings in `.env` next to `compose.yaml`. Every setting has a default, so most installs need only `IRONBANK_URL`.

| Setting | Default | What it does |
|---|---|---|
| `IRONBANK_URL` | `http://localhost:3000` | The address people use. Passkeys are bound to its hostname, so changing it later means registering passkeys again. Must be `https://` unless it's `localhost` |
| `PORT` | `3000` | The port that the reverse proxy connects to |
| `IRONBANK_BIND_ADDRESS` | `127.0.0.1` | The host address that the port listens on. Keep `127.0.0.1` for a proxy on the same machine; set an address of the machine only for a proxy on another machine, on a network you trust |
| `IRONBANK_DATA_PATH` | the Docker volume `ironbank_data` | A host folder for the database and the server's keys, for example `/srv/ironbank/data`. User 65532 must own it. To move existing data there, see [DEPLOYING.md](./DEPLOYING.md#move-the-data-to-a-host-folder) |
| `IRONBANK_VERSION` | `latest` | The image tag to run, e.g. `0.1.0` to stay on one release |
| `IRONBANK_ALLOW_SIGNUPS` | `false` | Whether new people can sign up after the first account. The console's `signups` command overrides it |
| `IRONBANK_LANDING_PAGE` | `true` | Whether the address shows a short page about ironbank to people who aren't signed in. `false` opens on sign-in |
| `IRONBANK_SQL_CONSOLE` | `false` | Whether earners (and custom roles given it) get the SQL console in Analytics. It runs on each device on a copy of what that person can see; the server never sees a query. `false` leaves it out: its files aren't served, and the server refuses SQL snippets. Saved queries look like any other view to the server, so it keeps them; they show nothing without the console |
| `IRONBANK_BACKUP_DIR` | `./backups` | Host folder for the continuous backup copy. Point it at another disk (see [Backups](#backups)). Not used when `LITESTREAM_REPLICA_URL` is set |
| `LITESTREAM_REPLICA_URL` | unset | An S3-compatible bucket, e.g. `s3://bucket/ironbank`. When set, the backup goes there instead of to the folder. If an AWS region is set (for example `AWS_REGION`), Litestream uses it and does not look up the bucket's region. Thus, if the bucket is in a different region, add `?region=` and the bucket's region to the URL |
| `LITESTREAM_ACCESS_KEY_ID`, `LITESTREAM_SECRET_ACCESS_KEY` | unset | Credentials for that bucket |
| `DJANGO_SECRET_KEY` | generated | Signs sessions. Generated once into the data volume if unset; losing it signs everyone out, and loses no data |
| `VAPID_PRIVATE_KEY` | generated | The push-notification key. Generated once into the data volume if unset; losing it means devices re-subscribe |
| `VAPID_SUBJECT` | the server's URL | The contact that push services see, as `mailto:you@example.com` or a public `https://` URL. Set it if the server has no public HTTPS name (for example a `.local` name): Apple's push service refuses other subjects, and then iPhones get no notifications |
| `DJANGO_TIME_ZONE` | `UTC` | For logs only. Budget periods and due dates use each workspace's own time zone |
| `DJANGO_LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING` or `ERROR` |
| `IRONBANK_TRUSTED_PROXIES` | loopback and `172.16.0.0/12` | Which proxies may say who the client is (`X-Forwarded-For`), as addresses or ranges separated by commas. The default suits a proxy on the same machine, which reaches the app through Docker's gateway, in Docker's default networks; it doesn't trust a home network. If your Docker uses other ranges, add its gateway. The proxy must replace the header, as Caddy does, or the client can make up its address and get past per-address limits |
| `WEB_CONCURRENCY` | `2` | Web server processes. No hard limit, but going past your CPU cores gains nothing; the app warns on start if you do |
| `CELERY_WORKER_CONCURRENCY` | `2` | Background-job processes. The jobs are small: 1 or 2 is plenty |
| `REDIS_URL` | the bundled queue | Set by `compose.yaml` to the `redis` service (Valkey). Override only to use a Redis-compatible server of your own |

### Server admin commands

There's no admin screen: the server admin uses the console. None of these show anyone's data, because the server can't read it.

```sh
docker compose exec web python3 manage.py signups            # is sign-up open?
docker compose exec web python3 manage.py signups on         # on | off | default (follow IRONBANK_ALLOW_SIGNUPS)
docker compose exec web python3 manage.py reset_signin NAME  # prints a one-time link to set a new password
docker compose exec web python3 manage.py server_report      # users, devices, workspaces and entry counts
```

**A sign-in reset** lets someone set a new password. It can't unlock their data: they still need one of their devices or their recovery code, because the server never had their keys.

### Backups

The database replicates continuously, with [Litestream](https://litestream.io/), to **one** place:
- **An off-site bucket,** if `LITESTREAM_REPLICA_URL` is set.
- **Otherwise, a folder on another disk:** `IRONBANK_BACKUP_DIR`.

Litestream keeps one copy per database, so setting a bucket replaces the disk copy.

Everything in the backup is encrypted except the metadata listed in [`protocol.md`](./protocol.md). So an off-site copy reveals nothing even if the bucket leaks.

- **The folder must be writable by the app's user (65532).** For example: `sudo mkdir -p /mnt/other-disk/ironbank && sudo chown 65532:65532 /mnt/other-disk/ironbank`, then set `IRONBANK_BACKUP_DIR=/mnt/other-disk/ironbank`. If it isn't writable, the app warns in its log and runs without that copy.
- **Restoring** onto an empty data volume (a new machine, or a lost disk):
  ```sh
  docker compose run --rm --no-deps web python3 -m ironbank.serve restore
  docker compose up -d
  ```
  It refuses to overwrite an existing database.
- **People keep their own keys.** Without them, a backup can't be read by anyone, including you. Each person's safety net is their recovery code and the exports the app reminds them to make.

### What's running

Signed in to the app, open `/api/v1/status` in the same browser. It says:
- **The build:** `version`, `commit` and `built`, the commit's own time. A build from a checkout says `"dev"`.
- **This server:** `started` and `uptime_s`.
- **`deployments`:** each version it has run, with when it first started on it. A restart on the same version isn't a new one.
- **`client_sha256`:** one hash of the app's files as served. It's each file's path, a zero byte and the file's SHA-256, for every file under `client/dist` in path order, all hashed together.
- **`sw_sha256`:** the service worker's hash. It names every file's hash, and devices check updates against it ([Checking the app's updates](#checking-the-apps-updates)).
- **`migrations`:** the last database change applied, for each part of the server.
- **`image`:** for a release, its image's name, with the commands to find its digest and to check its signatures.

Signed out, it answers 401. `/api/v1/health` stays open to anyone, for health checks, and says only `{"ok": true}`.

**Checking a release's image.** Each release's images are built by GitHub Actions from the tagged commit (`.github/workflows/release.yml`). Each comes with signed attestations: what built it, from which commit, and an SBOM of what's inside. To check one, with the GitHub CLI:

```sh
gh attestation verify oci://ghcr.io/akshaybhalotia/ironbank:1.4.0 --repo akshaybhalotia/ironbank
docker buildx imagetools inspect ghcr.io/akshaybhalotia/ironbank:1.4.0   # its digest
```

**Rebuilding it yourself.** The same commit builds the same image:
- base images are pinned by digest;
- timestamps are the commit's;
- bytecode carries hashes, not times.

CI checks this on every change by building twice, the second time from nothing. To rebuild a release and compare it with the published one:

```sh
git checkout v1.4.0
docker buildx create --use        # once: a builder that can write OCI images
bin/reproduce --compare           # or: bin/reproduce --compare linux/amd64
```

It builds from the committed files alone, as the release does, and prints two digests:
- **The image's manifest.**
- **Its config:** this names every layer by its uncompressed contents, so it matches even when another BuildKit version compressed the layers differently.

`--compare` fetches the release's digests for the same platform and says whether they match.

### Checking the app's updates

ironbank encrypts in JavaScript that your server sends. A changed server could send different code. So each device checks every update before moving onto it:

- **Each release's service worker names the SHA-256 of every file the app loads.** It refuses any file that doesn't match, so a changed file is refused, not run. The worker's own hash therefore stands for the whole version.
- **Each release lists that hash** in [`releases.json`](https://akshaybhalotia.github.io/ironbank/releases.json), with a signed attestation of its entry.
- **When a new version is waiting,** the version you're running looks its worker up in the list:
  - **A published release:** "ironbank 1.4.0 is ready, a published release", and Reload.
  - **Not a release:** a warning, "This update isn't a published ironbank release. It may have been changed on the server", with "Use it anyway" or "Not now".
  - **The list can't be reached:** Reload as usual, saying it couldn't check.
- **Settings › About** shows how this version was checked, has the switch, and notes the last update that wasn't a release.

**Its limits:**
- **It's a warning, not a lock.** Browsers install a new service worker whatever the old one thinks. Once every ironbank tab on a device is closed, the new version takes over at the next open, checked or not.
- **Your server's operator can't turn it off for you.** They can stop the list being reached, and then devices say they couldn't check.
- **Each device asks the list's host,** GitHub, once per new version. That reveals its IP address and the time.
- **A build of your own, or a fork, never matches the official list.** Build with `--build-arg IRONBANK_RELEASE_LIST=<your list's address>`, or `=off` to leave the check out. The server allows that address in the page's CSP.

### Run project locally

Everything runs in containers built from this checkout.

```sh
bin/test                  # the server's tests
bin/npm ci                # the app's packages, into client/node_modules (install scripts off)
bin/npm test              # the app's unit tests: the shared vectors, in TypeScript
bin/gallery               # the component gallery on http://localhost:8001/gallery/, rebuilt as you edit
bin/e2e                   # the real server, then the app's engine (Node) and the app in Chromium, Firefox and WebKit
bin/lint                  # Ruff (with its security rules), ty, uv audit, Django's deployment checks, TypeScript (the app and its tests), npm audit
bin/run python3 manage.py makemigrations   # any manage.py command, in the build image
bin/run uv add <package>                   # a server package, into server/pyproject.toml, pinned in server/uv.lock
docker compose up -d --build              # the whole stack, built from source, on http://localhost:3000
```

- **Building needs a sign-in** to Docker's hardened-image registry: `docker login dhi.io`, with a Docker Hub access token. On macOS, sign in to Docker Desktop itself first, or the credential isn't saved.
- **The app** lives in `client/`, in TypeScript: the engine (crypto, sync, accounts) runs in a worker, with SQLite in the browser's private file system. `bin/npm run build` builds it into `client/dist`, which the server serves.
- **The design system:** colours and fonts live in `client/src/ui/tokens.css`, components in `client/src/ui/base.css`, and illustrations and fonts in `client/assets/`, with the icons (Lucide's, from npm). The gallery shows them all; [`design.md`](./design.md) says how to use and extend them.
- **`bin/e2e` pulls Microsoft's Playwright image** the first time, which is large (about 2 GB).
- **The shared test vectors** in `spec/vectors/` are the contract between server and client. Regenerate them only when the protocol changes, with `bin/run python3 -m tools.make_vectors` and `bin/run python3 -m tools.make_rule_vectors`.

### Run tests

[TESTING.md](./TESTING.md) gives all the tests, what CI runs, the tests on a real iPhone and the checks that you do by hand on a phone.

- **`bin/test`** runs the server's tests, including the shared wire and rule vectors, against a real SQLite file. Pass a test label to run part of it: `bin/test workspaces`.
- **`bin/npm test`** runs the app's unit tests, including the same vectors.
- **`bin/e2e`** runs the app against a real server: its engine in Node, including a server that lies about the log, keys and invites, and then the app in three browsers. Extra arguments go to Playwright, for example `bin/e2e --project=webkit`. A failed browser test leaves its trace and page snapshot in `e2e-results/` (open a trace with `npx playwright show-trace`); CI keeps them for 7 days with the failed run, as `e2e-results`.

<!-- CHANGELOG -->

## Versioning

We use [SemVer](https://semver.org/) for versioning. For the versions available, see the [tags on this repository](https://github.com/akshaybhalotia/ironbank/tags). Changes are listed in the [CHANGELOG](./CHANGELOG.md). [RELEASING.md](./RELEASING.md) tells maintainers how a release is made.

<!-- ROADMAP -->

## Roadmap

The build order:
1. Workspaces, sign-in, members and roles, the sync engine and the app shell.
2. Accounts, transfers, income, reconciliation and loans.
3. Budget heads and budgets, spends and refunds, import, ledgers, splits and the income check.
4. Recurring entries, history, debts and reminders.
5. Budget models.
6. Views, analysis, exports and the SQL console.
7. Snapshots: a new device starts from a saved copy instead of replaying every change.

What comes after v1 is in [`todo.md`](./todo.md). See also the [open issues](https://github.com/akshaybhalotia/ironbank/issues).

<!-- CONTRIBUTING -->

## Contributing

Contributions are what make the open source community such an amazing place to learn, inspire, and create. Any contributions you make are **greatly appreciated**.

Please follow [CONTRIBUTING.md](./CONTRIBUTING.md), the [testing guide](./TESTING.md), the [release guide](./RELEASING.md), the [style guide](./STYLE.md) for comments, copy and docs, and the [code of conduct](./CODE_OF_CONDUCT.md). Report security problems privately, as described in [SECURITY.md](./SECURITY.md).

## Support

Contributions, issues, and feature requests are welcome!
Give a ⭐️ if you like this project!

<!-- LICENSE -->

## License

- **Code and design assets** (the app's icons, illustrations, textures and stylesheets, and the mock-ups in `design/`) are licensed under the [GNU Affero General Public License v3.0 or later](https://www.gnu.org/licenses/agpl-3.0.html) (AGPL-3.0-or-later); full text in [LICENSE](./LICENSE). You may use, change and host them, including commercially. If you run a modified version for others, you must publish your changes under the same license.
- **Everything else** (documentation and the logo) is licensed under [Creative Commons Attribution-NonCommercial-ShareAlike 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) (CC BY-NC-SA 4.0); full text in [LICENSE-docs](./LICENSE-docs).
- **The fonts** in `client/assets/fonts` (and Delius, from its npm package) are other people's work under the SIL Open Font License 1.1; see [their README](./client/assets/fonts/README.md).
- **The icons** are [Lucide](https://lucide.dev)'s, from the npm package `lucide-static`, under the ISC licence; see [their README](./client/assets/icons/README.md).

## Acknowledgments

- [readme-template](https://github.com/akshaybhalotia/readme-template) for the structure of this README

## About Authors

`ironbank` is created & maintained by Akshay Bhalotia. You can find me on Twitter - [@akshay_bhalotia](https://twitter.com/akshay_bhalotia) or write to me at `github [at] axy.one`.
