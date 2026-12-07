# Build record

Decisions and changes made while building ironbank, step by step. The plan they build on is in:
- [`prompt_enhancement.md`](./prompt_enhancement.md): product and technical decisions;
- [`protocol.md`](./protocol.md): encryption and sync;
- [`design.md`](./design.md): look and feel.

Where this file and those differ, the later entry here wins. Changes to the protocol itself are also written into `protocol.md`, which stays the contract.

## Step 1b: the server

### Decisions

| Topic | Decision |
|---|---|
| Server admin | Console only; there's no admin screen and no account is an admin. Commands: `signups`, `reset_signin`, `server_report` |
| First account | A fresh install shows "Create the first account". After that, sign-up follows `IRONBANK_ALLOW_SIGNUPS`, or the console's `signups` switch |
| Sign-in reset | `reset_signin` prints a one-time link (works once, for 24 hours). It sets a new password but can't unlock data: the user still needs a device or their recovery code, then re-locks the master key with the new password |
| Passwords and passkeys | Every account starts with a password. After adding a passkey, a user can remove the password and become passkey-only, unlocking data with a device approval or the recovery code |
| Security reports | GitHub's private vulnerability reporting first, the security email as a fallback (`SECURITY.md`) |
| Backups | One copy: the off-site bucket if `LITESTREAM_REPLICA_URL` is set, otherwise the folder on another disk. Litestream 0.5 keeps one replica per database, so "another disk plus off-site" (decided earlier) became "one or the other" |
| Repo files and CI | Shipped with the server, as separate commits |

### Defaults chosen while building (accepted)

- **Usernames:**
  - 3 to 40 characters of lowercase letters, digits, `.`, `_` or `-`, starting with a letter or digit, and case-insensitive.
  - **Why:** usernames are shown to other people (for example "someone wants to join"). Unrestricted Unicode allows look-alike names that impersonate others, and short or exotic names are hard to type on a phone. The 40 is just a sensible cap.
- **Rate limits:**
  - sign-in: 10 tries per 15 minutes per username, and 30 per IP address;
  - salt lookups: 60 a minute per IP address;
  - sign-up: 10 an hour per IP address;
  - passkey sign-in: 30 per 15 minutes per IP address.
- **Snapshots:** the server keeps the last 3 per workspace.
- **Managing members:** only the earner preset can invite, admit, change roles, remove members and rotate keys. Custom roles grant data scopes (`entity:action`) only.
- **Sessions:**
  - **Password changes:** changing the password signs out the account's other devices. They keep their keys, so signing in again unlocks them as before.
  - **Renewal:** a device in use renews its session once a day. A device unused for about 6 months is signed out.
- **Rules version:** changes made under content rules older than `MIN_RULES_VERSION` (1 for now) are refused. It's raised in code when a release changes the content rules.

### Changes to the plan

- **Workspace keys commit:** `create` and `rotate` carry a signed commitment to the workspace key, and devices refuse key copies that don't match. Only earners store key copies for others, and nobody replaces another member's copy. This came out of a review, which found that a sealed key copy alone proved nothing (protocol.md, Keys).
- **New `define-role` control entry:** for custom roles (protocol.md, Control entries).
- **Byte layouts and rejection codes:** settled and written into protocol.md. They're pinned by `spec/vectors/wire-v1.json` and `spec/vectors/rules-v1.json`, which the 1c client must pass too.
- **The device picks the user ID at sign-up:** it signs the personal workspace's `create` entry before the account exists.
- **Refusals:** the server refuses entries that break validity rules 1 to 3, so they never enter the log. A refused change's `device_seq` is reused by the device's next change.
- **HSTS covers the app's own hostname only:** ironbank usually runs on a subdomain of someone's own domain, so it doesn't force HTTPS on, or preload, their other subdomains.

### As built

| Part | Version |
|---|---|
| Base images | Docker Hardened Images `dhi.io/python:3.14` (runtime) and `3.14-dev` (build) |
| Server | Django 6.1, uvicorn, Celery 5.7 |
| Queue | Valkey 9 |
| Backups | Litestream 0.5.19, copied from its official image |
| Checks | Ruff, pip-audit, Gitleaks 8.30.1, actionlint |

**Tooling:**
- `bin/test`, `bin/lint` and `bin/run` run everything in containers; nothing is installed on the host.
- Building locally needs a sign-in to `dhi.io`. On macOS, sign in to Docker Desktop itself first, or the credential isn't saved.

**CI needs two repository secrets,** `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`, added under both Actions and Dependabot secrets.

### Verified

- **The shared vectors:** the server passes both. Argon2id and the key derivation match independent implementations.
- **Concurrent writers:** two processes appending at once keep `seq` gap-free.
- **The whole stack:** it builds and starts from `compose.yaml`, then accepts a real sign-up, appends, a queued release by the worker, and a snapshot over HTTP.
- **Live updates:** writes from the web process and the worker both reach an open Server-Sent Events stream through Valkey.
- **Backups:** a wiped data volume restored from the disk copy matched entry for entry. With `LITESTREAM_REPLICA_URL` set, Litestream replicates there instead.
- **Not yet run:** the CI workflows themselves. They pass actionlint, but first run on the first push.
