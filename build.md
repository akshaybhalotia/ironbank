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

**CI needs two repository secrets,** `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`, added under both Actions and Dependabot secrets. Dependabot uses them through `registries:` in `.github/dependabot.yml`, to sign in to `dhi.io`. Without that, its updates for the hardened images failed from 2026-12-07.

### Verified

- **The shared vectors:** the server passes both. Argon2id and the key derivation match independent implementations.
- **Concurrent writers:** two processes appending at once keep `seq` gap-free.
- **The whole stack:** it builds and starts from `compose.yaml`, then accepts a real sign-up, appends, a queued release by the worker, and a snapshot over HTTP.
- **Live updates:** writes from the web process and the worker both reach an open Server-Sent Events stream through Valkey.
- **Backups:** a wiped data volume restored from the disk copy matched entry for entry. With `LITESTREAM_REPLICA_URL` set, Litestream replicates there instead.
- **Not yet run:** the CI workflows themselves. They pass actionlint, but first run on the first push.

## Step 1c-1: the app's engine

Everything the app does except drawing screens: crypto, the validity rules, the local copy, sync, accounts, devices and membership. The screens are step 1c-2.

### Decisions

| Topic | Decision |
|---|---|
| Splitting step 1c | 1c-1 is the engine, with no screens; 1c-2 is the screens |
| Canonical CBOR | A standard library (cborg), not a hand-written encoder |
| Screens never mocked up | Added to the mock-up page for a yes before 1c-2 |
| Real phones | In 1c-2: a test build served from a Mac over Tailscale HTTPS, for phones on the tailnet |
| Member names | Each member sets a display name in each workspace, as content they sign. The server's username is only a fallback, labelled as such |
| Landing page | Built in 1c-2 |
| Password strength | zxcvbn-ts, loaded only on the password screens (1c-2) |
| Due rotations (a change to D6) | A rotation that's due needs no fresh password check: one after a member leaves or is removed, a device is reported lost, or keys are replaced. Earners' devices make it automatically, and it only protects. Choosing "rotate now" still needs the password |
| Workspaces the server lists | Documented as a limit for now (protocol.md, limit 9): the server could add the account to a workspace it built itself. Pinning workspaces to the ones this account created or joined is left for later |
| Accepted as proposed | The workspace name is encrypted content that earners edit. The recovery code lives in the key bundle. Formats only devices read go into `protocol.md` before any real data exists. A revoked device wipes its copy, an expired session doesn't. npm audit and a Dependabot npm entry join CI. The end-to-end tests run with rate limits off |

### Defaults chosen while building

- **Storage:**
  - one database for the device (account, keys, unsent changes);
  - one per workspace, so a viewer's workspace can live in memory while the rest are saved;
  - a change of role moves the copy. The role comes from the verified log, not from the server's list;
  - a browser that refuses the private file system (Safari's private windows) keeps everything in memory.
- **Tabs:** one tab per device leads, picked by a Web Lock, and the others send it their calls over a BroadcastChannel. When the leading tab closes, the next one takes over. This is the "leader tab" of the decision record.
- **Live updates:** read from a `fetch` stream rather than `EventSource`, so the same code runs in the worker and in Node's tests.
- **A workspace the server stops listing** stays on the device, marked "gone", and stops syncing. Removing it from the device is the user's choice. The server could be wrong (say, restored from an old backup), and departed members keep what they had anyway.
- **Content rules, version 1:** the workspace name and display names, 1 to 60 characters.
- **Tests:**
  - Node's built-in test runner, on the TypeScript as written;
  - TypeScript type-checks the source;
  - Playwright drives Chromium, Firefox and WebKit.
- **The app's files are cached for 60 seconds** (whitenoise's default). Long-lived caching needs hashed file names, which come with the service worker in 1c-2.

### Changes to the plan

These are protocol changes, so they're also written into `protocol.md`.

- **Where Python and JavaScript could disagree,** the format now says:
  - integers stay within ±(2⁵³ − 1);
  - `v` is the integer 1, never `true`;
  - text lengths count characters;
  - names and scopes match their pattern exactly. The server's checks allowed a trailing newline; they now match exactly.

  New rule-vector scenarios pin each of these (`encoding_edges`).
- **Display names** are a `profile` entity that only its own member writes, viewers included and earners excluded. This is an exception in rule 2, on the server and in the vectors (`profiles`).
- **A due rotation** needs no fresh password check. That's one after a member leaves or is removed, a device is reported lost, or keys are replaced. Every earner's device makes it automatically as soon as it syncs, so it can't wait for a password. Choosing "rotate now" is still a sensitive action. Both sides track this as `rotation_due` in the rules' state.
- **Formats only devices read** are specified in `protocol.md`, with vectors generated independently in Python (`wire-v1.json` → `client_formats`):
  - the locked master key;
  - the key bundle;
  - the invite and role-name boxes;
  - the pairing hand-over;
  - invite and pairing links;
  - change payloads.

  Snapshot files and reminder texts are written down too, for when those features are built.
- **Invite links name the workspace:** `/join/<workspace-id>/<invite-id>#…`. The join endpoints need its ID.
- **Server additions the engine needed:**
  - **The recovery copy of the master key** is returned to the user's signed-in sessions. Without it, a user with no device couldn't unlock.
  - **Replacing the recovery code** also replaces the key bundle that holds it.
  - **Every API response carries `X-CSRFToken`.** Workers can't read cookies, and the token changes at sign-in.
  - **A revoked device's session ends on its next request with `device_revoked`,** which the app can tell apart from an expired session. So does signing in again with its ID, on every sign-in path.
  - **A members list** (usernames), for the labelled fallback.
  - **The server serves the built app** through whitenoise, under a Content Security Policy (Django's own).
- **An unsent change keeps its `change_id`.** If a send's answer is lost, the log already holds the change and it isn't sent twice.

### As built

| Part | Version |
|---|---|
| Build image for the app | Docker Hardened Image `dhi.io/node:24-dev` (Node 24) |
| Crypto | libsodium-wrappers-sumo 0.8.4 |
| Local database | @sqlite.org/sqlite-wasm 3.54.1-build1, through its private-file-system pool |
| Canonical CBOR | cborg 7.0.0 |
| Build and types | esbuild 0.28.2, TypeScript 7.0.2 |
| Browser tests | Playwright 1.65.1, in Microsoft's image of the same version |
| Serving the app | whitenoise 6.12.0 |

**Not installed yet:** Lit, the fonts and zxcvbn-ts come with the screens in 1c-2. Every version was published at least two weeks before it was pinned; packages install with their install scripts off.

**Tooling:**
- `bin/npm` runs npm or Node in the Node image.
- `bin/e2e` starts the real server with the freshly built app, then runs the engine's Node tests and the browser tests against it.
- `bin/lint` also type-checks the app and runs `npm audit`.
- **CI:** the tests job runs the app's unit tests, a new e2e job runs `bin/e2e`, and the boot job checks that the image serves the app under its CSP. Dependabot watches `client/`.

### Verified

- **The shared vectors:** the client passes both files, and the formats only devices read.
- **The engine against the real server,** in Node: 24 scenarios.
  - **Normal use:**
    - sign-up, and sign-in on a second device;
    - inviting, joining and admitting automatically;
    - display names;
    - custom roles, removal, leaving and rotation;
    - offline changes, and a refused change going to "needs attention" while the next one lands;
    - approving a device by typed code and by scanned link;
    - unlocking with the recovery code, and replacing it;
    - changing the password;
    - revoking a device, both just signing out and lost or stolen;
    - the account's surviving device, open at the time, locks and unlocks again rather than calling the rotated key planted;
    - a lost-device key replacement that fails halfway finishes when tried again, with the same new keys;
    - live updates.
  - **A server that lies,** by rewriting the real server's answers. There's one test for each case the protocol says devices detect:
    - an altered change;
    - a made-up device;
    - an inserted member;
    - a join without the invite's secret;
    - a replay;
    - a dropped change, with and without the numbers closed up.

    There are also tests for a planted key, a made-up invite workspace, a forged join request and a swapped pairing key. A late key is fetched again rather than called tampering, and "verify again" recovers a stopped workspace.
- **The app in Chromium, Firefox and WebKit** (Playwright's builds):
  - it loads under the CSP;
  - a signed-up device stays signed in and unlocked across reloads;
  - a second tab works through the first and takes over when it closes;
  - a private window falls back to memory;
  - live updates reach another device.

  A spike also confirmed that libsodium's WebAssembly and IndexedDB both work in a service worker, under the same CSP, in all three.
- **The server:** 98 tests, including:
  - due rotations with a stale password check (allowed), and a rotation that isn't due (refused);
  - `device_revoked`;
  - the CSRF header;
  - the members list;
  - display names.
- **Not yet verified:**
  - **CI** (since verified): the new e2e job and the boot job's CSP check passed on the pull request.
  - **Signing in with a reset link:** the server side is tested, but the app's side needs a link the admin console prints.
  - **Real Safari and iPhones, and Argon2's speed on phones:** these come with the real-phone tests in 1c-2.

### Left for later steps

- **Snapshots:** the format is written down, and uploading and downloading come later. Until then a new device replays the whole log. (Built in step 7.)
- **In 1c-2:**
  - the service worker (push, app updates, long-lived caching);
  - the screens behind `/join`, `/pair` and `/reset-signin`.
- **In step 4:** queueing recurring entries.
- **Later (decided in 1c-1):** pinning workspaces. Devices would accept only the ones this account created or joined, recorded as signed content in the personal workspace. This closes limit 9 in protocol.md.

## Step 1c-2: the screens

The screens, in two pull requests: first the design system the screens are built from, then the screens.

### Decisions

| Topic | Decision |
|---|---|
| Mock-ups of the new screens | Approved as drawn; they're in `design/mockups/` |
| New design pieces | Approved: text fields, password strength, code cards, tick boxes and choices, the QR tile, sheets and dialogs, red for one action only, list rows and tags, the "Can't verify" stamp, Settings at the foot of the laptop sidebar, and the `I` key |
| Font for codes | Monaspace Radon, as for amounts |
| Font files | The projects' own web font files, unmodified, kept in the repo with their licences: Mona Sans v2.0.27 and Monaspace v1.400. Delius comes from its npm package. The npm subsets were dropped: Radon's had no ₹, and both fonts reserve their names |
| QR code | `uqr`, added with the screens and loaded only on the unlock screen. A light-on-dark code will be tried on real phones, and kept only if both iPhone and Android cameras read it |
| Approving a device | One step, as the engine does it now. The approval screen shows the new device's name as a cue, not a check (changed by the security review, below) |
| Signing out with changes not yet sent | Send what's waiting first. If something can't be sent, ask before erasing it. This fixes 1c-1's engine, in the screens PR |
| App lock | Built in 1c-2, as a screen lock, documented as such: it doesn't encrypt what's saved on the device. It unlocks with a 6-digit PIN, or face or fingerprint through a passkey on that device. It locks on opening and after time away, which each device sets (5 minutes by default). After 5 wrong PINs the account password unlocks it and a new PIN is chosen; nothing is erased. Its screens are approved, in the mock-ups |
| Licence of design assets | AGPL-3.0-or-later, with the code: the icons, illustrations, textures and stylesheets ship inside the app. Documentation and the logo stay CC BY-NC-SA 4.0. This changes the licence decision in `prompt_enhancement.md` |
| The design system in the repo | Guidelines in `design.md`, values in `tokens.css`, components as CSS, assets as files, a gallery page, and the mock-ups. In examples and mock-ups, people are roles and amounts are placeholders |
| Screens since the security review | Approved as drawn, in `design/mockups/`: open invites on Members with Cancel, and Leave; the remove and leave confirmations; an invite that doesn't work any more; a cancelled request with Dismiss; a sign-out that didn't finish, with Finish; changes that didn't count; Make a role; and notices for a failed sync and an expired session |
| The device's name when approving | Shown before you tap Approve, still in one tap. The typed-code dialog names the device once the code is complete |
| "Changes that didn't count" | Only changes that were fairly refused: sends the server refused, and changes devices can't apply. A change the server should have refused shows only as a server problem, through a notice that opens "What didn't check out". The device records which case it is when it judges the change (one database step) |
| Cancelling one invite | Its own pull request first (see "Cancelling one invite") |

### Defaults chosen while building

- **Components are plain CSS on native elements.** Buttons, fields, tick boxes and `<dialog>` keep the browser's keyboard, form and screen-reader behaviour.
  - Only icons and illustrations are custom elements (`<ib-icon>`, `<ib-illustration>`). They inline the SVG files, so CSS colours them.
  - Lit arrives with the screens that need it.
- **Tokens use `light-dark()`:** one list of values. `data-theme` on `<html>` overrides the device's setting. This needs Safari 17.5 (May 2024) or newer; older versions show the app without its colours (accepted).
- **The CSP is unchanged.** The mock-up's `data:` textures became files, and nothing uses `style=""`.
- **The gallery** is built only with `--gallery`. `bin/e2e` builds it, so it's tested under the real CSP, and the image never ships it. `bin/gallery` serves it locally.
- **Sheets and dialogs** are one native `<dialog>`: a bottom sheet below 600px wide, a centred dialog above.
- **The mock-up page links the app's `tokens.css`,** so their colours can't drift apart. Its own component CSS is unchanged, since those screens were approved as drawn.
- **Colour values live only in `tokens.css`;** `design.md` keeps the rules. The values were generated from the approved mock-up and `design.md`'s tables, and checked against them.
- **The fonts weigh about 950 KB in all,** mostly Radon's variable font (796 KB). The service worker will cache them for good.

### Changes to the plan

- Fonts come from the projects' releases, not npm packages (above).
- `design.md`'s colour tables moved into `tokens.css`, and the old example amount was replaced with a placeholder.
- For the screens PR, the engine gains:
  - sign-out that sends what's waiting first;
  - the app lock.
- **Invites: the secret left the log, and open invites are cancelled** (protocol changes, also in `protocol.md`). Found while writing the security review brief.
  - **The gap:** an invite's secret was in the log, encrypted with the workspace key. So any member, viewers included, could read an open invite's secret and seat a second account of their own in whatever role it offered, earner included, admitted automatically with every key. So could a removed member, or whoever held a lost device.
  - **The fix:**
    - **only the link holds the secret.** The secret gives an Ed25519 invite key; the `invite` entry carries only its public half (`invite_pk`), and the invitee signs their keys with it. That proof replaces the MAC, and the server and every device check it as a validity rule (`bad_proof`);
    - **the server checks the proof when a request arrives,** so nobody without the link can take an invite's one request. Before, anyone who knew the invite's ID could fill it with junk;
    - a `remove`, `leave`, `replace-keys` or lost-device `revoke-device` cancels every open invite, since whoever left may have seen the link;
    - waiting requests for a cancelled invite are marked void, so the invitee is told.
  - **Dropped:** a first version of this fix also had a rotation cancel open invites, and refused invites while a rotation was due, because the secret was under the workspace key. With the secret out of the log, neither protects anything.
  - **Not chosen:** sealing the secret to each earner. Viewers' devices and later earners couldn't check joins, and demoting an earner would have had to cancel invites.
  - **v1 changed in place,** since no real data exists yet. In the wire format, `invite_pk` replaces `secret_box` and `proof` replaces `mac`. In the rules, `invite_unusable` now covers cancelled invites, and `bad_proof` also covers joins. The rule vectors have two new scenarios, now 16 scenarios and 157 entries. `JoinRequest.mac` becomes `proof` (migration 0002).
  - **An earner's device re-checks the invite** against its own verified log on every attempt to admit someone, not against the server's list.
  - **For the screens:**
    - a mock-up of the invitee's "this invite was cancelled" state;
    - a way to dismiss a cancelled request, since only an admission clears it from the device;
    - the remove and leave confirmations saying that open invites will be cancelled;
    - Members lists open invites with a Cancel button, which needs a `cancel-invite` control entry (built first: see "Cancelling one invite", below). There's no "copy link again": only the link holds the secret, so a lost link means a new invite.
- **Leaving catches up first.** A device that was behind couldn't leave: the server refused its entry as out of date. Tests written for the invite fix found it.

### Verified

- **Tokens:** two unit tests keep every accent and group colour complete, light and dark.
- **The mock-up page,** re-pointed at `tokens.css`, renders all 30 screens pixel-identical to before: 120 of 120 screenshots, in light and dark, in two accents. That was checked before people became roles and amounts became placeholders.
- **The gallery, under the app's real CSP, in Chromium, Firefox and WebKit:**
  - no CSP violations or console errors;
  - all three fonts load, and Radon draws ₹;
  - the paper grain and the stamps' ink texture load, and the stamps paint;
  - the dialog opens and closes with Esc.
- **Everything else still passes:** the 24 engine scenarios against the real server, all 18 browser tests, the client's 29 unit tests, and `bin/lint` (TypeScript, npm audit with 0 vulnerabilities).
- **Not yet verified:** real Safari and phones. They come with the screens, over Tailscale.
- **Invites:**
  - the invite key and join proof match byte for byte on both sides (libsodium and PyNaCl derive the same key from the same seed);
  - a join request not signed with the link's key is refused by the server, and the invite stays open for the real invitee;
  - a `join` whose proof isn't from the link is refused by the server, and a device shown one by a lying server stops as "can't verify" (`bad_proof`);
  - the server and the client reach the same verdicts on both new vector scenarios. These cover every cancelling event and a join signed by a member's own key; a rotation, refused entries and a device signed out (not lost) cancel nothing, and inviting while a rotation is due works;
  - against a server that keeps listing a request for a cancelled invite, the earner's device admits nobody and seals no keys;
  - an earner's device that saw the invite open, but not yet the removal, tries once, is refused as out of date, catches up and doesn't try again;
  - on the honest path, the waiting invitee is told it was cancelled, the link stops working, and a new invite works;
  - all 100 server tests, 31 client unit tests, 27 engine scenarios and 18 browser tests pass.

### Cancelling one invite

Its own pull request, before the screens, since it changes the protocol.

| Topic | Decision |
|---|---|
| When | Its own pull request first, as with the invite fix, then the screens |
| Who may cancel | In the user's words, "any earner + whoever sent the invite": an earner, or the member who made the invite, even once they're no longer an earner |
| A fresh password check (D6) | None: cancelling only takes access away |

- **As built:**
  - a `cancel-invite` control entry carrying the invite ID. Both rule modules check, in this order:
    1. the invite exists and is still open, or it's refused as `invite_unusable`;
    2. the signer is an earner or made the invite, or it's refused as `earners_only`.

    It then marks that one invite used;
  - invites remember who made them, in the state built from the log;
  - the server turns away a request waiting through that invite, as for the events that cancel every invite;
  - the engine's `cancelInvite`, with no password check. Listing open invites for Members comes with the screens;
  - **v1 changed in place again,** since there's no real data. The rule vectors have a new scenario, now 17 scenarios and 176 entries. The descriptions of `invite_unusable` and `earners_only` now cover cancelling.
- **Verified:**
  - **The new scenario:** the server and the client reach the same verdicts on it. It covers another earner cancelling, the maker cancelling after being made a spender, a spender cancelling someone else's invite, and cancelling an invite twice, a used one or one that doesn't exist. Other invites stay open;
  - **A server test:** a cancel sent with an old password check is accepted. It turns away only the request on that invite, and the link stops working;
  - **An engine scenario:** no password check, the invitee is told, and the other invite still lets them in;
  - **Everything else passes:** 112 server tests (1 skipped: the Valkey one), 33 unit tests, 34 engine scenarios, ruff and typecheck.

### The screens

The screens of step 1, built from the approved mock-ups: the landing page, signing up and in, unlocking, devices, members and joining, workspaces and notices, Settings, passkeys, the app lock and the service worker. Log, Budget and Books show their empty states until step 2.

| Topic | Decision |
|---|---|
| Packages | Lit 3.3.3, `uqr` 0.1.3, and zxcvbn-ts 4.3.0 with its common and English word lists, as decided. Each was published more than two weeks before it was pinned; `npm audit` finds nothing |
| Open invites on Members | Earners see every one. A member who's no longer an earner sees the ones they made, since they may still cancel them |
| App icon | A placeholder until a logo exists: "ib" in Delius on Marigold, rendered once to PNG at 180, 192 and 512 pixels, in `client/assets/app-icon` |
| Notifications | In this pull request, as a switch on each device in Settings, as decided |

- **Defaults chosen while building:**
  - **One element, `<ib-app>`, in the light DOM,** so `app.css` applies. Screens are functions returning Lit templates, grouped by area in `client/src/ui/screens`. A screen's own state lives in `app.view` and resets on navigation. Nothing uses Lit's reactive properties: actions call `requestUpdate()`. That avoids class-field and decorator settings in three toolchains (TypeScript, esbuild and Node's test runner).
  - **What screens say and check** (wording, the recovery-code check, role descriptions) is in `ui/words.ts`, and the app lock's crypto in `ui/pin.ts`, with no page or engine behind them, so unit tests run them in Node.
  - **Paths:** the History API. The server answers the app's paths (`/join/…`, `/pair`, `/reset-signin`, `/settings`…) with the app's page; files are served first, and `/api/` and paths with a dot never get it.
  - **Link secrets** stay in the `#fragment`. A link opened while signed out or locked is kept in `sessionStorage` for that tab, then opened once the app is ready, and each screen removes the secret from the address bar once it has read it.
  - **Moving on after signing in, up or unlocking** happens where the engine's status changes, before anyone can tap: to the kept link, or the log.
  - **Icons and illustrations draw their SVG once they're on the page,** not when created. Lit copies its templates with them inside, and children added mid-copy put its values in the wrong places.
  - **The heavy parts load on first use, through esbuild's code splitting:** password strength (zxcvbn-ts and its word lists, about 840 KB gzipped, on the three password screens) and the QR code (`uqr`, about 5 KB gzipped, on the unlock screen).
  - **Device names** come from the browser ("Phone", "Laptop (Firefox)"), and can be changed at sign-up.
  - **The landing page** can be switched off (`IRONBANK_LANDING_PAGE=false`), as its caption says; the address then opens on sign-in. Its "About ironbank" link goes to the source code, which the AGPL asks a running copy to offer.
  - **The empty log, budget and books** say what will appear there, and that accounts and spends come with the next version. That sentence is a placeholder of mine; step 2 replaces these screens.
  - **"Confirm it's you":** when the engine or server asks for a recent check, the sheet the action came from comes back afterwards, and the action runs again.
  - **Keyboard:** `1` to `4` switch screens and `I` invites on Members, except while typing or in a sheet.
  - **While the app starts,** the wordmark shows instead of a blank page.
- **Passkeys:** the page runs the browser's prompts, since workers can't, and the engine passes the options and results to the server. A passkey sign-in on a new device leaves it locked until it's approved or the recovery code is used, as protocol.md says. Signing in again on a device whose session expired keeps what it held.
- **The app lock**, set on each device:
  - **Kept in the browser's storage for this site:** a 6-digit PIN's PBKDF2 hash (200,000 rounds), how long away before it locks (5 minutes by default), and wrong tries;
  - **Face or fingerprint:** a passkey made only for the lock, checked on the device against the public key kept at set-up (no server involved, so it works offline);
  - **After 5 wrong PINs** the account password unlocks it (this needs a connection), then a new PIN is chosen. Nothing is erased;
  - **Turning it on or off** needs a recent password check. Settings says it doesn't encrypt anything.
- **The service worker:**
  - **It keeps 17 of the app's 21 files from the start.** The four left out are the password word lists, which are kept once they're first used;
  - **every app path opens the kept page,** so the app opens offline. It never touches `/api/`;
  - **its version is a hash of every file.** A new version waits until "A new version of ironbank is ready. Reload", which moves every tab onto it at once;
  - **push notifications show built-in text** for the types it knows (`join-waiting`) and nothing else.
- **Notifications:** a switch in Settings, under This device.
  - **Turning it on** asks the browser, then registers the device's subscription with the server;
  - **the device registers it again whenever the app starts,** since after signing in again the server knows it as a new device;
  - **signing out removes it** from the server first;
  - **on an iPhone,** the browser offers it only once ironbank is on the Home Screen.
- **Caching:** built files with a content hash in their name are served as never changing.
- **Engine additions for the screens:**
  - signing out sends what's waiting first, and returns anything it couldn't send instead of erasing it;
  - online or offline, and a failed sync per workspace (offline isn't a failure);
  - a "revoking" row for unfinished revocations, named from the server's list before revoking;
  - the device's name before approving, matched by the secret;
  - open invites, with who made them and when;
  - roles with their member counts;
  - dismissing "needs attention" entries and cancelled join requests;
  - push: the server's key, and saving or removing this device's subscription;
  - passkey calls.
- **"Needs attention" and the server's problems** are now told apart where each change is judged: rules 1 to 3 and `replayed` are the server's fault, and content problems and `unreadable` aren't. A change the server can't read can't have been made by it: the author's device signed it. This takes one database step on the device. Entries from reading the log keep what the change was, as entries from sending already did.
  - **Correction to question 3's background:** before this, only a replayed copy reached both lists. A change failing rules 1 to 3 is skipped before its envelope is read, so it never reached "needs attention".
- **Server additions:**
  - the device list says which devices wait for approval, and since when;
  - a signed `revoke-device` entry signs the device out too, in case the request to do so didn't get through;
  - the app's paths, the landing-page switch and immutable caching.
- **Changes to the plan:**
  - one root element with screens as functions, not an element per screen;
  - the approve-by-code dialog names the device once the code is complete, and approving still matches by the secret.
- **Verified:**
  - **Unit tests, in Node:** wording, usernames, the recovery-code check, roles, devices, the PIN hash, and a face-or-fingerprint passkey's answer: a real P-256 signature, refused for another challenge, a person not verified, a wrong type or changed data;
  - **Behaviour, the engine against the real server:** signing out with an unsent change, a failed sync noted and cleared, open invites as earners and makers see them, cancelling, forgetting a cancelled request, dismissing, naming a waiting device, an unfinished lost-device report listed and finished, a replayed copy kept out of "needs attention", and signing out removing the push subscription first;
  - **Functional, the server:** waiting devices, a signed revoke entry signing the device out, the app's paths, and the landing-page switch;
  - **Through the screens, in browsers under the real CSP:**
    - signing up and staying signed in;
    - signing out with an unsent change;
    - an invite, where the invitee signs up from the link, asks to join and is let in;
    - cancelling an invite;
    - a change made offline, refused once the role changed, then reviewed and dismissed;
    - passkeys, with Chromium's virtual authenticator: adding one, signing in with it on a device that then shows the unlock screen and its QR code, and another device approving it by the typed code, named first;
    - the app lock;
    - turning notifications on and off, with the browser's permission and push stubbed;
    - opening offline once the app has loaded.

    They ran in Chromium locally; CI runs all three browsers, except the passkey, offline and notifications tests, which need Chromium;
  - **Found by them, and fixed:**
    - signing out could show "You were signed out after a long time away": a request from the screen, landing between the server ending the session and the device erasing its copy, was taken for an expired session;
    - Members didn't show someone let in until the screen was opened again: screens that load their own data now load it again after each refresh;
    - the device list kept "Signing out didn't finish" after the server refused the request, with nothing to finish (found in review; an engine test covers it);
    - in the test browser's WebKit (Playwright's build), Settings and signing out never settled: asking the browser for the push subscription without notification permission reloaded the page. It's asked only once permission is granted;
  - **Caching, checked on the running server:** a hashed file is served as `immutable` for ten years; the page, `main.js` and `sw.js` for 60 seconds; app paths with `no-cache`; all with the CSP;
  - **Looked at against the mock-ups,** at phone and laptop widths, in light and dark: the landing page, sign-up's three steps, sign-in, the shell and workspace list, a new household, Members, inviting, joining and waiting, Settings, signed-in devices and approving by code, the app lock (off, choosing a PIN, on, locked), a workspace's status, and changes that didn't count.
- **Not yet verified:**
  - real phones over Tailscale, and Safari and Firefox outside CI;
  - a push alert arriving on a real phone;
  - **not looked at yet,** since they need a state the walk-through can't make (a tampered log) or weren't opened: "can't verify", reporting a device lost, removing someone, leaving, making a role, and the notices. The unlock screen is reached by the passkey test, but I haven't looked at it;
  - "Reload" moving every open tab onto a new version;
  - passkeys with real authenticators, and the app lock's face or fingerprint at all in a browser (its signature check has a unit test). Worth checking on real phones: whether the lock's own passkey shows up among the sign-in passkeys.
- **Next, in a pull request of its own:** a notifications log on each device, for anyone who leaves notifications off.

### The notifications log

A list on each device of what needs you or happened to you, for anyone who leaves notifications off. Mock-ups: "Agreed in step 1c-2: in-app notifications, built next". Built in its own pull request, after the screens.

| Topic | Decision |
|---|---|
| What's in it | Someone joined a household you're in; you were let in; the invite you used was cancelled; a new device of yours is waiting for approval; one of your devices was signed out or reported lost; your role in a household changed; you were removed from one; a change you made didn't count; the server stored a change that doesn't check out. Tapping a row marks it read and opens where it's about, with that household chosen |
| What isn't | Activity (spends, budgets and other changes) stays in the Log tab and each entry's history, not repeated here. "Someone is waiting to join" isn't a row: the push alert covers it until the first earner's device lets them in, and "joined" follows |
| Where | A bell with a dot in the phone's top bar; Notifications above Settings in the laptop's sidebar, with the number unread. Notices at the top of screens stay for what's true now. A tapped push alert opens the log |
| Read and unread | Per device, with "Mark all as read" |
| Kept | On each device only, from its first sync, for 90 days |
| Push alerts | Only for these rows, and only those the server can see: control entries are readable (protocol.md), so someone joining, being let in, a cancelled invite, a device waiting, signed out or reported lost, a role change and a removal. Like "someone is waiting to join", each carries built-in text with no names, since names and households are encrypted. A change that didn't count and a stored change that doesn't check out are found by the device once it reads the data, so they stay in the app; the second shouldn't come from the server it's about anyway. Never for activity in the Log |
| Alert texts | As listed in protocol.md (Push notifications), approved. A type the app doesn't know shows "Something changed in ironbank. Open it to see what.": an app that hasn't reloaded can meet a newer server's types, and browsers require something to be shown |
| A device waiting for approval | The account details the app already fetches (`me`) list this account's devices waiting for approval, with their names |

- **Decided for the Log, for the steps that build it:**
  - it covers everything in each household you're in, including your own changes, since it records what happened, whoever did it;
  - alerts nobody made, such as a budget going over, are rows in it;
  - it sends no push alerts.
- **Open, for when step 2's screens are drawn:**
  - the Log tab lists spends by their day; to hold edits, deletions and budget alerts it becomes a record of changes by when they happened, or gains one beside the spends;
  - whether it marks what's new since you last looked;
  - whether a budget going over, or someone else changing your entry, also makes a notification. The server can't see either, so an alert would be written by the device that made the change and sealed to each member, as reminders are (protocol.md, Push notifications).
- **As built:**
  - **On the device:** a `notifications` table in its database, one row per event, made idempotent by a key. Each workspace's log counts only above `notified_seq`, set when this device's first sync of it ends. So a new device starts empty, and a copy read again from seq 0 (a role change to viewer discards it) records nothing, even after the 90-day prune.
  - **Where each row comes from:**
    - **someone joining, your role changed by someone else, and another of your devices signed out:** the control entries a sync applies. A sign-out writes an entry into every workspace, so that row is keyed by the device. The device that did it records the row as read;
    - **you were let in, and a device waiting:** the account details. A device waiting again (its pairing expired, say) is a new row;
    - **a cancelled invite:** the join request's status;
    - **a change that didn't count:** when it lands in "needs attention", keyed by its place in the log, or by its row when the server refused it on sending;
    - **a stored change that doesn't check out:** one row per sync that finds any above the mark.
  - **"You were removed"** is "You're no longer a member of …": the server won't send a removed member the `remove` entry, so it's recorded when the household goes missing from their list. Leaving on another device, or the server losing it, would do the same, and the row says so. Leaving drops the household's row on the device that left, so it isn't recorded there.
  - **Names are filled in when the list is read:** a member's own name for the household, else their username while online (labelled, as on Members, since the server could relabel it), and role names. The list never opens a copy of a household this device doesn't hold.
  - **Tapping a row** marks it read, chooses its household and opens its place. A device waiting opens Signed-in devices, with Approve already open while that device still waits. A row whose target has gone opens the place as it is now.
  - **On the server:** each alert is sent once its change commits, through the task queue, like `join-waiting`. A device signed out alerts once, whether the request or a signed entry gets there first, and not to the device that did it.
  - **Asking for the push subscription:** callers at the same moment share one ask, and a flag in the tab's storage spans it. A flag found when the page loads means the last ask reloaded it (as the test browser's WebKit did without permission), so that tab stops asking. The worst case is one reload and the switch showing off for that tab, not a loop.
- **Verified:**
  - **Unit:** each row's wording and where it opens, and Today, Yesterday or the day;
  - **Behaviour, the engine against the real server:**
    - each kind recorded once: someone joining, let in, a role change, a device waiting and a device signed out (one row for two workspaces), removed, a change that didn't count, and a stored change that doesn't check out (the lying-server test);
    - nothing from before the first sync;
    - nothing recorded twice when a copy is read again from seq 0, even after the rows are gone: a role change, and (the lying-server test) a stored change that doesn't check out;
    - read one, read all, and read state per device;
    - kept 90 days;
  - **Functional, the server:** who gets each alert (and nobody else), a device signed out alerting once across the request and the entries and not to the device doing it, and `me` listing waiting devices;
  - **Through the screens:**
    - when someone joins, the earner's unread count shows, their row opens the member's page and the count clears. The invitee's says they were let in, and "Mark all as read" clears it. Chromium and WebKit locally; CI runs all three browsers;
    - with notifications on, the app reopened on Settings still shows them on, though registering again and the switch ask at once (Chromium, standing in for push). This test fails without the shared ask;
  - **Looked at,** at laptop and phone widths, in light and dark: the sidebar's count, the bell's dot, the list, and the list once read.
- **Not yet verified:**
  - an alert arriving on a real phone, and tapping it;
  - **on a real iPhone with notifications on:** close and reopen ironbank, then open Settings. The test browser's WebKit can't be given the permission. If asking reloads the page there too, the guard stops it after one reload, and Settings shows notifications as off for that visit.

## The security review

An external review of `main` at `e4323db` (2026-12-08), read from the code. Its top finding, members using open invites, was fixed by pull request #9, which it reviewed as a proposal. The rest are handled here, in a pull request of their own, before 1c-2's screens.

### Decisions

| Topic | Decision |
|---|---|
| Order | This pull request first, then one for efficiency, then 1c-2's screens, which build on the faster sync |
| Inviting and approving a device | Both need a recent password or passkey check (D6), as removing someone does |
| Failed sign-ins | Counted per username and address (10 per 15 minutes), with a looser limit per username (100 per hour). Locking someone out takes many addresses, and guesses spread across them are still slowed |
| Approving a device | Still one step, but the approval screen shows the new device's name |

### Fixed here

One commit each, with the reason in its message. Protocol-visible changes are also in `protocol.md`.
- **Security:**
  - password settings below the minimum are refused;
  - unknown rules versions are refused (`rules_too_new`);
  - a refused admission doesn't hold up rotations, and the engine never posts what the rules refuse;
  - D6 covers inviting and approving a device;
  - only a lone due rotation skips D6;
  - the password is checked before replacing keys;
  - malformed and misdirected logs stop as "can't verify";
  - the server stops at a stored invalid control entry;
  - trusted proxies are private addresses, configurable;
  - sign-in limits are per username and address;
  - a new leading tab doesn't repeat writes.
- **Fixes:**
  - re-admission;
  - complete key handouts (`keys_incomplete`);
  - no edits on unverifiable workspaces;
  - invite expiry checked on the admitting device;
  - one answer for refused entries;
  - "viewer" judged by scopes;
  - streamed snapshot downloads;
  - Argon2 outside the write lock;
  - 400s for malformed input;
  - the pairing secret kept on the device.
- **Documented:** device names are visible to the server; push reminders will be signed; withdrawals aren't signed yet.

### Left for later

- **With push notifications:** the reminder text is signed inside the sealed box, so the server can't forge a notification. `protocol.md` has the design.
- **With the recurring-entries client:** withdrawing a queued item becomes a signed entry the server can't skip. Today it's a plain request, and `protocol.md` says so.
- **In 1c-2's screens:** done (see "The screens", above):
  - a device revocation that fails halfway can be retried: the engine keeps a "revoking" row, as it does for replaced keys, and the server marks the device revoked when the signed entry lands;
  - a sync failure is recorded once, in `syncOnce`, for the screens to show, instead of being dropped at each caller;
  - the pairing approval shows the new device's name.
- **The efficiency pull request:** done, in the next section, except pruning the device's "needs attention" list, which waits for its screen in 1c-2.
- **The simplification pull request, after that:** done, in its section below, with what it held out and why.
- **When per-user Argon2 settings arrive:**
  - devices also refuse settings lower than the last ones they saw;
  - `protocol.md` lists, under limits, that different settings show which usernames exist.

### Efficiency (the second pull request)

One commit each, with the reason in its message.
- **Requests, measured by a new engine test:**
  - one edit takes 3 requests (read, send, read), down from 6 by reading the old code, plus a whole extra sync when the live update arrived;
  - catching up takes 1 plus one per workspace, all at once;
  - with live updates on, as in the app, the same: a live update syncs only if the device is still behind once any sync in flight is done.
- **How:**
  - the device's keys come with each page of the log, read after its entries, so the separate keys request and its retry are gone, and a missing key is withheld, not late;
  - syncs merge: at most one runs and one waits per workspace, and later callers share the waiting one, never the running one;
  - every workspace syncs at once;
  - join requests are asked for only while an invite is open;
  - sign-in, unlocking and pairing reuse the account the server just returned;
  - a new household's two first changes go in one send;
  - the outbox is cleared in one statement.
- **Server:**
  - wrapped keys are stored with two queries and one bulk insert per batch, not three queries each;
  - memberships are synced only after control entries;
  - queueing rebuilds the state once per request;
  - due recurring items go out in one append per workspace, dropping an invalid one by its index;
  - log pages fetch one extra row instead of re-reading the workspace;
  - the salt key is read once per process.
- **Live updates:**
  - they're published on a channel per member, to the members before and after the append, from one connection pool per process;
  - streams share one pool, and end when their session or device does, checked about once a heartbeat.
  - **Tested against real Valkey:** a test that runs with `IRONBANK_TEST_REDIS_URL` set passed against a `valkey/valkey:9` container. Since 25 December, `bin/test` starts the hardened Valkey image from `compose.yaml` and sets that variable, so the test runs locally and in CI. It found that streams subscribed after their opening frames, so an append in between went unannounced; they now subscribe first. CI covers the polling fallback, and what gets published, with Redis mocked.
- **Also:**
  - a daily task prunes join requests, sign-in resets and sent reminders 90 days past their use, and expired sessions;
  - a partial index serves the list of a workspace's problems;
  - follower tabs load the engine only when they lead. The download is the same, since the build doesn't split code, but they no longer start libsodium or SQLite.
- **Changed from the plan:**
  - live updates use a channel per member, not per workspace, so being let in still arrives live, with no membership query per message;
  - sign-up already took one sync for its one change;
  - the separate keys endpoint is gone, since keys come with the log;
  - pruning keeps rows 90 days past their use; the device's "needs attention" list waits for its 1c-2 screen, where people can dismiss entries.

### Simplification (the third pull request)

No behaviour changes. `protocol.md` and the shared vectors are untouched, both generators write the same vectors again (except the sealed box, which is random on every run), and the tests check what they did before. One small difference: the live stream's "not signed in" answer now has a `message`, like every other error.
- **Rules:**
  - who may write a change, with its display-name exception, is one function on the device (`mayWrite`), used by the rules and before an edit is queued;
  - which device is current is one method on the server (`current_device`), used by the rules and by snapshot uploads;
  - the server's `evaluate` returns "accept" or the code, as the device's does.
- **Device:**
  - one helper each for sealing a workspace key, setting a new password, dropping a local copy, and the account's key fields; the account's identity key is part of `Me`;
  - control entries are signed in one place, and the four reasons to stop applying the log share one base class;
  - the engine and the log check whether an entity exists the same way;
  - the API client reads error answers in one place, and the worker answers its own calls without a nested ternary;
  - new ids come from `crypto.randomUUID()`;
  - removed: unused exports, two unused storage methods, and a count of the user's own changes that nothing read.
- **Server:**
  - one helper each for the signed-in device, reading an entry from JSON and writing one to JSON, the sign-in reset token's hash, error answers, stored instance secrets (the VAPID key too, in the same file), and Crockford text;
  - sign-up sets the password the same way as the other paths;
  - `append` decodes each control body once;
  - removed: `LogEntry.control_type`, which nothing read (with a migration), and a settings log line that never printed.
- **Tests:**
  - on the server: one `post`, `stale_reauth` and `ms`, and `Member` helpers for a sign-in, a new household, an invite and join, and a key handout;
  - on the client: `opts`, `household` and a locked second device live in `helpers.ts`.
- **Already done by the earlier pull requests:**
  - the server stopping at a bad stored control entry;
  - the queue's rules-version check;
  - the join MAC and its two checks;
  - the tab takeover's repeated block;
  - the efficiency findings.
- **Held out, with the reason:**
  - `whoami()` returning hex ids: device ids are dashed everywhere the page sees them (`devices()`, `revokeDevice()`), so hex would swap one mismatch for another;
  - deriving `has_password` from Django's unusable-password mark: it's the sign-in path, plus a migration, to save one column;
  - `LogEntry.author` and `received_at`: never read, but worth keeping for looking into problems;
  - recording "server misbehaved" or "needs attention" where the verdict is made: it needs a schema step and changes what reaches "needs attention", so it goes with that screen in 1c-2;
  - one function for every check on an entry the server receives: the checks answer 400, 403 and 409 in that order, and merging them would change which answer comes first;
  - `MIN_RULES_VERSION` stays in settings, next to `MAX_RULES_VERSION`, where tests override them;
  - `requestJoin` parsing its link twice: parsing is cheap, and passing it along would add a function;
  - a `currentDevice` on the device and a `may_write` on the server: each would have one caller;
  - `syncAll` reusing `activeWorkspaces()`: that opens every copy before any sync starts, so one copy that fails to open would stop every workspace's sync, not just its own.


## Step 2: accounts

Accounts and what moves between them, in five pull requests, each merged before the next starts. Spends, refunds and import move to step 3, with heads.

### Decisions

| Topic | Decision |
|---|---|
| What step 2 covers | Accounts with opening balances, transfers, corrections and reconciling, plus income (including interest credited and investment gains). Spends, refunds and import come in step 3, with heads |
| Fees, interest charged, cashback and investment losses | Spends and refunds on a head, like any other: a fee, interest charged or a loss is a spend, and cashback a refund. An investment gain is income. They come in step 3, with spends. Transfers and card payments still aren't spend. A correction is the one exception: nobody knows what its money was for, so it comes from money not yet given to a head |
| Who records what | Spenders also record transfers, since a transfer changes no budget. Earners keep accounts, income, opening balances and reconciling. Earners add loans, as with every account; a part-payment is a transfer, so anyone who records transfers can record one, spenders included. Who records EMIs comes with them in step 3 |
| Adding | One Add button (`N` on a laptop) opens a list of every kind you may add, the account itself last; a spender sees Transfer only. From step 3, Spend and Refund join the top and the button reads "Add spend" again |
| Closing an account | Only at a zero balance: move the money out first. Every device enforces it, so a closed account never holds money. A closed account keeps its entries and history, leaves the lists you pick from, and can be reopened from Books |
| Income | Goes into an account, and records whose income it is, for step 3's income check per member |
| Account types | All of the plan's types now: savings, current, credit card, cash, wallet, deposit, provident fund, mutual fund, loans taken and given, and your own types. Credit cards and loans show what's owed. Card cycles, statement dates and due-date reminders come in step 4 |
| Loans | Taken or given, each an account with an amount and, if it's paid back in EMIs, a schedule: a rate a day, week, month or year; an EMI every so many days, weeks, months or years; a tenure in any of those, which must make a whole number of EMIs; and the first EMI's day. A schedule is optional (asked 2026-12-14). A rate becomes an EMI's in proportion (365 days a year) by default, or compounded if picked. The app works out each EMI's principal and interest to the paisa; the EMI can be typed to match the lender's, and the plan follows it. New terms apply from an EMI you pick, starting from what the plan leaves then; earlier EMIs keep the old ones. "EMI" is the word whatever the period. The chart draws what's left over time, planned against recorded: until step 3, what's left moves only with recorded entries, so nothing says "paid" or "ahead". Recording EMIs comes in step 3, since an EMI's interest is a spend on a head, and step 4 posts them by themselves. In step 2 a loan has its schedule, its chart and part-payments, which are transfers, recorded from the loan's page ("Record a part-payment", or "Record money back" on a loan given). A loan can be given to anyone, by a typed name; money lent within a household stays a debt between members (step 4). An EMI will be one entry holding both amounts, saved whole and shown as one line. A loan already running starts from what's owed on the day it's added (from the schedule, and editable); the chart's real line starts that day and the plan line covers the whole loan. A loan given sits under Held |
| A member's account a household can use | In step 2: the member grants it, and the household records transfers with it, such as topping up the joint account. Anyone in the household who records transfers may use it, spenders included; viewers record nothing. Any member may grant one, viewers included, for their own accounts only. The owner's books get a "Moved to Home" entry: money out of their account that's neither spend nor a transfer between their own accounts; how it counts toward their share comes with member shares in step 3. Paying spends from it comes in step 3 |
| A member's account: what Home sees | Its name, currency and starting day, and what Home records with it; never its balance. Home can record with it from the account's starting day. Money moves either way, but one side is always one of Home's own accounts (asked 2026-12-14) |
| A member's account: stopping, closing, renaming | Home's entries with it stay after stopping, and can't then be changed or deleted, like a closed account's; letting Home use it again allows fixes. Closing the account stops it too. A rename shows in Home (asked 2026-12-14) |
| A member's account: the owner's copy | Can't be changed or deleted in the owner's books; "Change it in Home" opens Home's entry. No alert when Home uses it: the owner's books and Home's Log show it. Any open account can be shared, cards and loans included. In more than one household, the sheet asks which (asked 2026-12-14) |
| A member removed before their device copied Home's last entries | Accepted: such an entry shows as a difference at the next reconcile, and a correction fixes it. Leaving copies everything first (asked 2026-12-14) |
| Offline | Only spends and refunds work offline, so everything new in step 2 needs a connection |
| A workspace's main currency | Asked when first needed: when a workspace without one gets its first account, and when a household is made (pre-filled from the personal workspace). The personal workspace's is pre-filled from the browser's region |
| Reconciling | Tick off entries since the account last balanced; the app points at likely causes (an entry for exactly the difference, one for half of it, a possible duplicate, one dated after the statement). A difference nobody finds can be recorded as a correction, shown as one and not counted as spend. Editing an entry from before the account last balanced is allowed, and the account shows "Changed since it balanced" |
| The Log | One list of everything that happened, newest first, with each entry's own date on its row. A dot marks what others did since you last opened it on this device. It holds everything in the household: entries, accounts, reconciling, members and roles; devices stay out, since they belong to an account. Filters by kind, account and person, and full-text search from one letter, in any script: exact matches first, then those with a word that starts with it, then those that contain it, newest first within each. Search covers notes, account names, people's names, kinds, and amounts by their digits ("590" finds ₹590.00). Case doesn't count; accents and vowel signs do. It runs on the device, so it works offline and the server never sees it |
| A correction, later | Its account's page says it includes one, with the amount and date, and the next reconcile lists it, so it can be deleted once the cause turns up |
| Entries before an account starts | Not allowed, and every device checks it: an entry can't be dated before the starting day of an account it touches, and an account's starting day can't move past its earliest entry. The starting day itself counts, since the starting balance is read from a statement or the bank's app that day. The date picker starts there (asked 2026-12-14) |
| A long Log | The newest 100 rows, with "Show older" for 100 more. Search and the filters cover everything (asked 2026-12-14) |
| An unfinished reconcile | Its ticks are kept on this device until it balances; nothing is shared before then (asked 2026-12-14) |
| Undoing a reconcile | Not in PR 3: a reconcile can't be undone, and the next one takes over from it (asked 2026-12-14) |
| Corrections and alerts | Someone else deleting your correction sends no alert: it's part of reconciling, which sends none. The Log's dot shows it (asked 2026-12-14) |
| Changing a correction | Delete only: it's the difference on the day, so changing it means reconciling again (asked 2026-12-14) |
| Someone else changes or deletes your entry | Also a notification, with a phone alert. The server sees who made an entry and who changed it, not what changed, so the alert says only that one of your entries changed: "Someone changed one of your entries. Open ironbank to see which.", or "deleted". "Your entry" is one you added; accounts and reconciling send none |
| A budget going over (step 3) | In the Log only |
| How it's stored | Content rules version 2. Accounts are their own records; one with entries is closed, not deleted, and one with none can be deleted, from the first PR. Each entry is one change whose type is its kind, so the server keeps enforcing who may write what. Both sides of an entry are worked out on the device, never stored apart. Changing an entry's kind replaces it, pointing back to the old one |
| Pull requests | 1. The rules-version fix, content rules 2, accounts and the main currency. 2. Transfers, income and corrections, the Log with its filters and search, and the alert. 3. Reconciling. 4. Loans. 5. A member's account a household can use |
| Screens | Agreed on 2026-12-13, in `design/mockups/` under "Agreed in step 2". New components join `design.md` as each pull request builds them |
| Other scripts | Characters our fonts lack come from the device's own fonts: Delius and Mona Sans are Latin only, and Delius also lacks ₹ and most accented letters. No companion fonts |

### Changes to the plan

- **Build order:** spends, refunds and import move from step 2 to step 3, so step 2 is accounts only. Loans' EMI split and burndown come in step 2 rather than step 4; recording EMIs comes in step 3.
- **Fees, interest and cashback count:** the plan said they aren't counted as spend. They're now spends and refunds on a head, recorded from step 3, so every rupee that leaves comes from a head.
- **The Log:** the agreed Log (spends under the day they happened) becomes one list of changes, newest first.
- **Filters and search:** filters on the Log, and full-text search (not in the plan before), come in step 2 rather than with step 6's views. Saved views stay in step 6.
- **Corrections move to PR 3,** with reconciling, the only way to make one (asked 2026-12-14). PR 2 is transfers, income, the Log and the alert.

### Defaults chosen while building

- **Amounts** are whole numbers of a currency's smallest unit (paise), never fractions. Each account saves its currency's decimal places (`minor`, from the browser) when it's made, so every device reads its amounts the same way, even if browsers' currency data differs later.
- **Balances are signed as held:** a card owing ₹12,400.00 has an opening balance of −1240000. Books shows what's owed as a positive amount under Owed.
- **Account types** are stored as keys (`savings`, `card`, `pf` and so on). Your own type is `own`, with its name in `own_type` and its side in `owed`. Cards and loans taken are owed; a loan given is held (`loan_taken`, `loan_given`).
- **Dates** without a time (the day an account starts from) are `YYYY-MM-DD` text.
- **A personal workspace's record:** a personal workspace has no `workspace` record (it has no name) until its main currency is set, which creates one. So from version 2 a workspace's `name` is optional; version 1 still requires it.
- **A change is judged by the rules version it carries,** not the app's newest. Otherwise a change stamped version 1 that holds an account would be refused by a version 1 app and accepted by a version 2 one, for good.
- **The currency and its decimal places can't change** after an account is made (`fixed_field`). For another currency, add an account.
- **Closing at a zero balance is a content rule** (`not_zero`), checked by every device (asked 2026-12-13: enforce it everywhere). A close is refused unless the balance is zero, and so is changing a closed account's balance. When two people change one account at once, the log's order decides, and every device refuses the same one. Under version 2 the balance is the opening balance; from PR 2, devices keep a running balance per account as they apply changes, so the rule stays cheap.
- **The region's currency** comes from the browser's locale: its region's own code (`IN` → `INR`), or the euro for the euro countries. Where there's no single match, nothing is pre-filled.
- **Names and symbols** of currencies come from the browser's currency data, in English: "Indian rupee", "US dollars", "₹", "A$". Rupees use Indian grouping; others use international grouping.
- **Account calls need a connection:** they're refused offline, before anything is queued. A change already sent when the connection drops stays queued and goes out with the next sync, rather than being lost or made twice.
- **Entries (PR 2):**
  - a transfer's second amount (`amount_to`) is there only when the two accounts' currencies differ. 0 means none, since a field can't be removed once set and the wire format has no null;
  - notes take up to 200 characters, counted in code points like names, and an empty note clears one;
  - income records whose it is; that's checked against the members only when it's set, so a member who later leaves keeps their income, and it can still be edited.
- **Balances are worked out, never stored:** the starting balance plus the account's live entries, each time Books, an account's page or a close needs one. A cached total could drift apart between devices for good.
- **Who added an entry** is the author of its first accepted change on devices, and of its first stored change on the server, which keeps each change's `entity_id` for this. It decides "your entry" for the alert and the notification.
- **The Log** is built on the device from every accepted change plus members joining, leaving, being removed and changing role. Rows are in the log's order, newest first, and each day heading comes from when the change was made. The dot counts from where this device last showed the Log. Names are each member's own; where someone hasn't set one, the server's username is shown with its "Username" tag, as in Members. Display-name changes stay out of the Log.
- **Not in PR 2:**
  - re-judging changes an older app marked as server problems (PR 1's note): an app from before PR 1's fix stops at the first earner's version 2 change, and every transfer comes after one, since its accounts must exist first;
  - changing an entry's kind: it isn't drawn, so delete the entry and add it again.

### To check while building

- **The rules version before the role check.** A device checks a change's role (rule 2) before its rules version, so an app that hasn't updated would skip a change a newer role allows (a spender's transfer) as the server misbehaving, instead of asking to be updated. The first PR checks the version first.
- **Every PR that adds entity types or scopes raises the content-rules version** and the rule vectors. Otherwise an app from the PR before would judge the new types `unknown_entity_type` for good.
- **A PR that makes an existing rule stricter** can't rely on the version a change carries, since a tampered app could claim an older one and be judged by looser rules. Either raise the server's `MIN_RULES_VERSION` to the new version, so older-labelled writes are refused (old apps can still read), or apply the stricter rule whatever version a change carries. The second is safe only when the rule depends on things only newer apps can make: PR 2's "no deleting an account with entries" is one, since an older app stops at the first entry it can't read. Version 2 only adds rules, so nothing needs it yet.
- **The alert for a changed entry:** done in PR 2. The server keeps each change's `entity_id` (a migration fills it in for changes already stored), and the earliest change for an entity names who added it. It can't check content rules, so it may alert for a change that devices then ignore.
- **The grant's writer:** any member may grant an account, so a grant written by a spender or viewer needs an own-only rule, like a member's display name. Test the rules-version fix against that case too.
- **Text lengths:** name and note fields check their length the way devices do (in code points). The browser's `maxlength` counts an emoji as two, so it refuses names the rule allows. Done in PR 1 for account, household and display names, and in PR 2 for notes.
- **A new action** (beyond create, update and delete) would read as `malformed` on older apps, since `checkChange` checks actions before the rules version. A PR that adds one moves that check after the version check first.
- **The burndown's colours** go through the chart palette check before PR 4 merges. Run 2026-12-14 for all 12 accents in both themes, on the sheet colour. Of its checks, three apply to a solid line against a dashed neutral: colour-blind separation, the normal-vision floor and contrast. The drawn pair (the accent's text colour, and the secondary ink for the plan) fails the normal-vision floor in 9 of the 24 and colour-blind separation in 2. With the main ink for the plan, all 24 pass all three. Two checks are for categorical fills and are set aside: the chroma floor, which any neutral fails, and the lightness band, which every accent's dark-theme text colour misses (they're lighter, for contrast as text) whatever the plan's colour, and the main ink misses in light. **Chosen 2026-12-14:** the main ink, still dashed. Then replaced the same day: the plan takes the accent's partner (see "A chart's colour" under PR 4).

### PR 1: accounts and the main currency (as built)

- **The rules-version fix:** `checkChange` checks a change's `rules` right after its signature (rule 1) and before the author's role (rule 2), throwing `NewerRules`, which a workspace turns into "update the app". The shared vectors are unchanged.
- **Content rules version 2** (`client/src/content.ts`):
  - a change is judged by the version it carries;
  - fields can be optional or fixed;
  - `workspace` gains an optional `currency`;
  - `account` is new, with closing only at a zero balance (`not_zero`).
  - `MAX_RULES_VERSION` is 2 on the server.
- **Engine:** `setMainCurrency`, `accounts`, `addAccount`, `editAccount`, `closeAccount`, `reopenAccount` and `deleteAccount`. All need a connection. `listWorkspaces` gives each workspace's main currency. Money helpers are in `client/src/money.ts`.
- **Screens** (`client/src/ui/screens/books.ts`): as agreed in "Agreed in step 2, part 1" and its continuation.
  - **Books:** by currency, held and owed, with totals and closed accounts at the foot.
  - **An account's page.**
  - **Adding, editing, closing, reopening and deleting** an account.
  - **The currency picker.**
  - **The main currency,** asked before the first account and when a household is made.
  - **Add:** until PR 2, it opens "Add an account" directly. `N` does too, on Books.
- **Icons:** Lucide's, from npm `lucide-static` 1.91.0, but the marigold (`client/assets/icons/README.md`).

**Verified:**
- **Locally,** in capped containers:
  - the typecheck outside the screens;
  - unit tests: content rules, money, the rule vectors, wire and wording;
  - the server's rules-version tests and its rule vectors.
- **In CI** (PR #16):
  - lint, with the full typecheck;
  - the server's tests;
  - 42 engine and lying-server tests, including accounts across devices, a spender refused, offline refused, a personal workspace's main currency, and a newer change asking to update;
  - 42 browser tests in Chromium, Firefox and WebKit, including the accounts flow and a household asking for its main currency. The usual 6 are skipped where the browser can't run them.
- **Found by CI and fixed:**
  - a personal workspace had no record to hold its main currency;
  - the main currency's sheet relied on a refresh that could already be under way.
- **Found by CI, fixed here, and older than this pull request:** WebKit's "live updates reach another signed-in device" failed twice, once here and once on a branch from `main`, at the second device's sign-in, with an error that had no message. The likely cause: requests a new device sends together before it has a CSRF token.
  - The app asks for `setup` as it opens, and signing in asks for it too, for its first token. Sent together without a cookie, each gets its own CSRF cookie. The browser keeps one cookie, the app keeps the token from the other response, and the next POST is refused with Django's HTML 403, which the app reports as `server_error`.
  - Reproduced against the server: two first requests got different cookies, and a cookie from one with the token from the other was refused with a 403. CI's logs didn't keep the server's side, so the link to those two failures is a likely cause, not a proven one. `bin/e2e` now prints the server's errors when a run fails.
  - Fixed in the app: until a response brings a token, its requests go one at a time. A unit test holds it, and fails on the old code.

**Not yet verified:**
- **Once in CI, then passing:** Firefox's "a second tab works through the first" failed with "this workspace can't be changed right now", during the hand-over between tabs. It's untouched here and passed on the other runs: likely a race in the hand-over (a hypothesis). Watch for it. **Found in PR 3:** not the hand-over, but a refresh taking a just-made household for gone; fixed there.
- **On a real phone:** the Add button above the tabs, and the currency picker's list.


### PR 2: transfers, income, the Log and the alert (as built)

- **Content rules version 3** (`client/src/content.ts`):
  - `transfer` and `income` are new;
  - each entry is judged against the accounts as its place in the log finds them, through a context the workspace's copy provides;
  - an account's rules move into one check on the account as the change leaves it, covering delete too;
  - the account rules that depend on entries hold whatever version a change carries;
  - `MAX_RULES_VERSION` is 3 on the server.
- **Roles:** the spender preset gains transfers, on the server and on devices, so the rule vectors gained "a spender records a transfer". "Make a role" offers Transfers.
- **Engine:**
  - `addEntry`, `editEntry` and `deleteEntry`, for transfers and income, all needing a connection;
  - `accountEntries`, `log` and `markLogSeen`;
  - real balances in `accounts`;
  - `listWorkspaces` gives what this user may write (`scopes`), so Add offers only that;
  - a notification when someone else changes or deletes your entry, naming it.
- **Server:** each change's `entity_id` (migration `0004`), and the `entry-changed` and `entry-deleted` alerts.
- **Screens,** as agreed in "Agreed in step 2, part 2" and its continuation:
  - **Add:** the list, offering only what your role may add. `N` opens it on Log and Books;
  - **Transfer and Income:** one currency or two, editing and deleting;
  - **an account's page:** its entries by date, with the starting balance as the oldest row, and Add with the account filled in;
  - **the Log:** day headings, the dot, three filters, search (`/` on a laptop), and Show older;
  - **Notifications:** the new rows, opening the Log at that change.
- **Wording added while building,** agreed 2026-12-14:
  - the spender role mentions transfers, in Members and when joining;
  - Log rows for members: "Now Viewer, changed by you", "Left", "Removed by you";
  - deleting income: "Its account's balance changes back";
  - Add's Account line is "A new place money sits" until loans arrive;
  - names the server supplied show "(username)" in pickers;
  - on a phone, the forms open as sheets and the Log shows its three filters; Log rows use the shorter wording on a laptop too;
  - the notice for changes that didn't count: "One of your changes wasn't allowed any more."

**Verified (locally, in capped containers):**
- the typecheck, including the test files;
- unit tests: content rules version 3, including the stricter account rules against version 2 changes;
- the server's tests for the rules version and the vectors, the alert, and the migration on a database that already had changes;
- Ruff and ty;
- the gallery's new pieces, in light and dark.

**In CI** (PR #24):
- lint, with the typecheck of the app and its tests, Ruff, ty and `uv audit`;
- the server's tests, including the alert and the migration;
- 43 engine and lying-server tests, including entries across devices: a spender's transfer, an earner's income, two currencies, refusals (before the start, the same account, a closed account, an account with entries), edits and deletes that notify whoever added the entry, the Log's rows, and a repeated create the Log ignores;
- 45 browser tests in Chromium, Firefox and WebKit, including a transfer and income from Add, the Log's search and a filter, and an account's page. The usual 6 are skipped where the browser can't run them.
- **Found by CI and fixed:** the engine test assumed a household's maker has no display name; making a household signs one.

**Not yet verified:**
- on a real phone: the Add list, the amount field, and the Log's filters.

### PR 3: reconciling and corrections (as built)

- **Content rules version 4** (`client/src/content.ts`): `correction` (fixed fields, deleted rather than changed) and `reconcile` (fixed, never deleted; its ticked entries must be live and on its account). `MAX_RULES_VERSION` is 4. Earners already have every scope.
- **How reconciling works:**
  - a reconcile is saved only once it balances, with the statement's day, the bank's balance and the entries ticked;
  - the next one starts from the starting balance plus every entry ticked so far, as ironbank holds them now, so an edit to an old entry shows as a difference;
  - an entry left unticked (not on that statement yet) shows up next time;
  - "Changed since it balanced" means the last reconcile's numbers no longer add up, or an entry dated before its statement's day was added afterwards. It's worked out on read;
  - the next reconcile names what changed: each ticked entry edited or deleted since (by what it adds to the account, with who and when), each entry dated before the statement but added afterwards, and a changed starting balance. When those changes are exactly the difference, it says so, so a mistaken edit isn't covered with a correction (asked 2026-12-14);
  - saving drops ticks for entries no longer on the account, and re-checks that it still balances; recording a correction saves the reconcile with it;
  - the likely causes, most particular first: an entry dated after the statement for the difference, a duplicate, an entry for exactly the difference (tick or untick it), and one for half of it the other way round (`client/src/reconcile.ts`, unit-tested).
- **Engine:** `reconcileView`, `saveReconcile`, `saveReconcileDraft` (a device table, `reconcile_drafts`), and each account's `balancedOn`, `changedSince` and `corrections`. Corrections go through `addEntry` and `deleteEntry`.
- **Screens,** as agreed in "Agreed in step 2, part 3" and its continuation: Reconcile (a route under the account), Balanced, recording and deleting a correction, each account's status in Books and on its page, and reconciles and corrections in the Log.
- **Wording added while building,** agreed 2026-12-14: the likely causes the drawings didn't show (a duplicate, exactly the difference either way, half of it), corrections when the bank shows less and for a card or loan, the "Changed since it balanced" panel, "Corrections" in the Log's filter, and the small lines; and the behaviour that a correction saves its reconcile, an entry ticked stays ticked, and the bank's day and balance are typed into the summary card.

**Verified (locally, in capped containers):**
- the typecheck, including the test files;
- unit tests: content rules version 4, and the reconcile maths and likely causes;
- the server's tests for the rules version;
- the gallery's reconcile pieces, in light and dark.

**Found by CI, fixed here, and older than this pull request:** Chromium's "a second tab works through the first" failed with "this workspace can't be changed right now", as Firefox's had once in PR 1. The cause, read in the code and reproduced by an engine test that fails on the old code: a refresh of the workspace list that asked just before a household was made, and heard back just after, took the new household for gone, so its name and the maker's display name were refused. A refresh now skips workspaces this device added after it asked for its list.

**In CI** (PR #26):
- lint, with the typecheck of the app and its tests, Ruff, ty and `uv audit`;
- the server's tests;
- 45 engine and lying-server tests, including reconciling (a first reconcile, the next one's starting point, "Changed since it balanced" and the changes it names, corrections, stale ticks dropped, a spender refused) and the refresh race;
- 48 browser tests in Chromium, Firefox and WebKit, including reconciling to balanced and a correction recorded and deleted. The usual 6 are skipped where the browser can't run them.
- **Found by CI and fixed:** an inline style the app's CSP blocks (the gallery test caught it), and a change's kind overwritten by an income entry's own.

**Not yet verified:**
- on a real phone: ticking, and typing the bank's balance.

### PR 4: loans (as built)

- **Content rules version 5** (`client/src/content.ts`): the two loan types and their fields (see `protocol.md`). A field's rule now gets the version the change carries, so the account's type can widen at version 5. `MAX_RULES_VERSION` is 5. The rule vectors cover roles and scopes, so they're unchanged. The account check that keeps a loan a loan holds whatever version a change carries, since only version 5 apps make loans; a content test pins it for versions 2 to 4.
- **The maths** (`client/src/loan.ts`, unit-tested against exact values worked out separately):
  - amounts in paise; each EMI's interest is rounded half up, in whole numbers, so every device gets the same;
  - in proportion: the yearly, monthly, weekly or daily rate scaled by the two periods, with a month as 365/12 days; compounded: the rate per EMI, worked out once and stored with the terms;
  - the EMI is worked out once and stored; the last EMI of the last terms clears what's left;
  - months that are too short for the first EMI's day fall on their last day, and go back to it after;
  - "Change the terms" keeps the last EMI's day unless an EMI is typed, then counts the EMIs to clear what's left.
  - terms the rules allow but no form makes (an EMI every 1,000 years, 36,500 of them) end the plan at year 9999 rather than break Books; dates use `setUTCFullYear`, since `Date.UTC` reads years 0–99 as 1900–1999.
- **What's left, against the plan:** the plan starts one period before the first EMI, from the amount borrowed; the recorded line starts on the loan's starting day, from what was owed then. A projection takes the plan from that day with what was owed then, less every recorded entry, which gives the next EMI's split and "brings the last EMI to …".
- **EMIs worked out on what was left** (question 12, answered 2026-12-14: both ways, the user picks). Such a loan stores `emi_base` and `emi_base_on`: what was left on the day its EMIs were added. The plan starts from that amount, and the projection starts on that day from what the entries say was left then, counting only later entries. So an entry dated on or before that day, recorded later, moves the plan's end, not the EMIs. Unit-tested with a loan given of ₹40,000.00, ₹15,000.00 back, then 10 EMIs on the ₹25,000.00 left. The plan line starts on that day. The page's "brings the last EMI to …" counts a late entry too, as a total, since the day it was recorded isn't kept. The sheets load the loan's entries themselves, so what's left never comes from a stale list.
- **Engine:** a loan taken is owed. No new calls: a loan is an account, and the plan is worked out on the device from its fields and entries.
- **Screens,** as agreed in "Agreed in step 2, part 4" and its continuation (`client/src/ui/screens/loans.ts`):
  - **Books:** a loan's line says how many EMIs are due so far, "No schedule", or "Paid off" / "Paid back";
  - **a loan's page:** what's left, "Record a part-payment" or "Record money back" (Transfer with the loan filled in), the EMIs due so far and what part-payments did, the burndown with its tooltip (pointer or arrow keys), "Show the numbers", the chart's colour from twelve dots, and the next EMI's split;
  - **adding a loan:** "Lent to" for a loan given, the amount, "Paid back in EMIs", the rate, how often, the tenure and the first EMI, the in-proportion or compounded choice when the periods differ, the EMI with "Change", and what was owed on the starting day, filled in from the schedule until it's typed;
  - **editing a loan:** its own fields, with no type to pick, and "Change the terms" (or "Add EMIs" on a loan with none). A new amount works every EMI out again, each set of terms still ending where it did, and drops a lender's EMI that was typed (asked 2026-12-14); the form says so. "Owed on the day you start" follows a new amount while it's still what the old terms gave (asked 2026-12-14, question 15). On EMIs worked out on what was left, a new starting balance works them out again on what was left that day, and the form says so; "That day" can't move past the day the EMIs were added, nor the first EMI to it or before;
  - **adding EMIs to a loan with none:** "Work the EMIs out on": what's left today (the default) or the amount, shown while the first EMI is still to come and what's left differs from the amount (asked 2026-12-14, question 15);
  - **Reconcile:** "The lender says you owe, on" and "Friend owes you, on"; **the Log:** "Loan's terms changed by …".
  - **Add:** the Account line reads "A new place money sits, or a loan", as drawn in part 1.
- **Wording and behaviour added while building,** agreed 2026-12-14: as listed in the build checklist's question 11 (refused type changes, projections from the starting day's balance, the defaults, editing a loan, the chart's keys, Books keeping a loan's reconcile status, and the new lines and errors), except that a new amount works the EMIs out again.

**Verified (locally, in capped containers):**
- the typecheck outside the screens' lit types;
- unit tests: content rules version 5 (including the loan rule against versions 2 to 4), and the loan maths against exact values, month ends, other periods, a change of terms, and the rules' limits;
- the server's workspace tests, including the rules version;
- the gallery's loan pieces from the source CSS, in light and dark, at phone and laptop widths, including the table's kept columns when scrolled. Found and fixed: the tooltip was too narrow for long amounts;
- the palette check (see "To check while building").

**In CI** (PR #27, run on 9816772):
- lint, with the typecheck of the app and its tests;
- 121 server tests and 90 unit tests;
- 46 engine and lying-server tests, including loans taken and given, a part-payment and money back, changed terms another member sees, and loans refused (no amount, "Lent to" on a loan taken, loan fields on cash, a type change, terms not starting at EMI 1);
- 51 browser tests in Chromium, Firefox and WebKit, including adding a loan with EMIs, a part-payment from its page, the chart's tooltip by keyboard, "Show the numbers", changing the terms, the Log's line, a new amount with the starting balance following it, and a loan given with money back, then EMIs on what's left, then Edit on them. The usual 6 are skipped where the browser can't run them.
- **Found by CI and fixed:** the browser test looked for the Log at `/log`; it's at `/`.

**Not yet verified:**
- on a real phone: the loan form, the chart's tooltip by touch, and the table's kept columns.

**A chart's colour** (checklist question 16, answered 2026-12-14). Three fixed palettes were turned down, then a partner from the 12 accents and a plan in the main ink. Agreed: twelve plain dots under the chart pick one of the accents for that loan's chart, kept on the device. The plan is dashed in that accent's partner (`--acc-pair` in `tokens.css`), from any colours, with the accents preferred for the pick. Each partner keeps one hue in both themes, at OKLCH lightness 0.45 to 0.85, as far from the accent's text shade as the checks allow. Searched in 5° steps, then run through the palette tool against the light sheet (#FFFDF9) and the dark one (#26221C). Held to the three checks that apply to lines, as the default always was: separation for normal vision and all three kinds of colour blindness, and contrast. Every pair passes all three in both themes. The lowest separation per pair (full reports in the design folder):

| Accent | Partner, light / dark | Lowest, light | Lowest, dark |
|---|---|---|---|
| Chilli | #8D80FF / #6B55DF | 30.3 (tritan) | 27.8 (protan) |
| Saffron | #6483FF / #4761E4 | 31.3 (tritan) | 31.4 (tritan) |
| Marigold | #0395FE / #0271C2 | 28.8 (tritan) | 31.7 (tritan) |
| Turmeric | #0395FE / #0271C2 | 24.9 (tritan) | 35.4 (tritan) |
| Lime | #DD64D5 / #B139AB | 24.4 (deutan) | 35.8 (tritan) |
| Parrot | #C56AEB / #9F43C3 | 23.8 (deutan) | 33.0 (deutan) |
| Mint | #BE6DF2 / #9847CA | 20.1 (deutan) | 30.2 (deutan) |
| Peacock | #A69306 / #7B6C01 | 19.3 (tritan) | 29.8 (deutan) |
| Indigo | #EB7007 / #B15204 | 32.2 (protan) | 30.1 (deutan) |
| Jamun | #FA5D36 / #CE3401 | 30.1 (protan) | 27.7 (tritan) |
| Bougainvillea | #57A606 / #3E7B00 | 27.0 (deutan) | 29.8 (protan) |
| Rani pink | #C56AEB / #9F43C3 | 19.3 (tritan) | 18.0 (protan) |

The partners were agreed as listed (2026-12-14, question 17).

The three error lines on EMIs worked out on what was left were agreed as written (2026-12-14).


### PR 5: a member's account a household can use (as built)

- **Content rules version 6** (`client/src/content.ts`): a member's `profile` lists the accounts they let the household use (`accounts`), and the personal workspace takes `moved`, the owner's copy. `MAX_RULES_VERSION` is 6 on the server.
- **Why the profile:** the server already lets only a member write their own profile, whatever their role, so viewers can share their accounts and nobody can share someone else's. No server change. Each entry's ID is the member's personal account's; it's inside the encrypted payload, so the server never sees it.
- **Rules:** a member's account is found like an account. It's closed once stopped or once its owner isn't a member, so new entries and changes to old ones are refused (4a). Dates start from its own starting day (3b). It takes transfers only, with one of Home's own accounts on the other side (`member_account`). A listed account is never removed, and its currency stays; its starting day can't move past Home's first entry with it.
- **Copies (protocol.md, D2):** after each sync of a household, the owner's device works out a copy of every transfer with their accounts and writes, changes or deletes copies in their personal workspace to match. A copy's ID is keyed with the UMK and the seq from which the entry named the account. A copy that can't be written (its account closed since) waits for the next sync. A refused copy, such as a second device's delete, goes to nobody's attention. Leaving a household makes every copy first; stopping does too.
- **Following the account:** renaming it or moving its starting day changes the household's entry first (Home may refuse the day). Closing it checks the balance, stops every household using it, copies what came before, checks again, then closes.
- **Engine:** `memberAccounts`, `sharing` and `shareAccount`; `accountEntries` and the Log name a member's account as Home does ("Partner's Savings", "Your Savings"). The Log gives sharing, stopping and renaming rows of their own (`shared`), and a copy reads "Copied from Home. Recorded by Partner".
- **Screens,** as agreed in "Agreed in step 2, part 5" and its continuation: Books and a member's account page in the household; the transfer form's two groups; an old entry opened read-only; your account's page with who can use it, the links to let a household use it or stop, "Waiting to sync Home" when that household's last sync failed, and the copies, each opening to "Change it in Home" or "See it in Home".
- **Wording added while building** (not drawn): a refused change's reason, "A member's account can only take transfers with the household's own accounts"; for an entry whose member has left, "Partner isn't in Home any more, so this transfer can't change." (and the same line on Books for their account); a copy's Log rows when Home changes or deletes the entry, "Changed in Home" and "Deleted in Home". The sharing sheet says "like topping up a joint account" where the drawing named Joint savings, and a copy's "Recorded" line has no date, since the copy doesn't know when Home recorded it. Agreed as written (2026-12-14).

**Verified (locally, in capped containers):**
- the typecheck of the app (the test files' typecheck didn't run here: the container lacks Node's types, so CI is its first run);
- 94 unit tests in 12 files, all passing: content rules version 6 and a copy's ID among them. The engine and lying-server tests need the server and run in CI;
- the gallery's new pieces, in light.

**In CI** (PR #28, run on 5ac1393):
- lint, with the typecheck of the app and its tests;
- 121 server tests and 94 unit tests;
- 47 engine and lying-server tests, including a viewer letting Home use their Savings, transfers either way copied on two devices, an edit moving a copy off and back, a rename followed into Home, a starting day refused past Home's first entry, and stopping, with new and changed entries refused after;
- 54 browser tests in Chromium, Firefox and WebKit, including letting Home use your Savings, topping up Joint savings with it in Home, the copy on your account's page, and stopping. 6 skipped, as before: passkeys, offline and notifications in Firefox and WebKit.

**Not yet verified:**
- on a real phone: the sharing sheet and the grouped account picker.

## The second security review

An external review of `main` at `f4386f7` (2026-12-14), read from the code. Its fixes are in one pull request; then one for efficiency, then one for simplification, then step 3.

### Decisions

| Topic | Decision |
|---|---|
| Order | The fixes first, then efficiency, then simplification, then step 3 |
| Moving someone off earner | Cancels every open invite, as a removal does, so a demoted earner can't use a link they saw |
| Cancelling an invite | Earners only. Whoever made the invite can no longer cancel it as a non-earner (step 1's rule): with every open invite cancelled when someone leaves earner, the rule only mattered for that moment. Chosen 2026-12-14 |
| A device's certificate and changes | The server takes a `device` entry, and a change's `device_id`, only for the session's own device, so an unlocked phone can't plant another device's key |
| Changing the PIN | Needs a recent password check, as turning the lock on or off does |
| Leaving a shared workspace | Needs a recent password check (D6) |
| Trusted proxies | Loopback and `172.16.0.0/12` (Docker's default networks), where a proxy on the same machine reaches the app through Docker's gateway. CI checks that Docker's published port shows the gateway as the client and the app believes its `X-Forwarded-For` |
| Pairings from a signed-out device | Not offered for approval |

### Fixed here

One commit each, with the reason in its message. Protocol-visible changes are also in `protocol.md`, and the join proof's in the shared vectors.
- **Security:**
  - moving an earner off earner cancels open invites;
  - a device certifies, and posts changes for, only itself;
  - the app lock closes an open sheet, counts every PIN try (one at a time, counted before the check) and asks for the password before a PIN change;
  - leaving needs a recent password check;
  - the password check for each control entry is judged under the write lock, so two requests at once can't get a rotation that isn't due past it;
  - only someone's own entry's change alerts them;
  - a live stream ends when its session does: signed out, expired or after a password change;
  - the join proof names the joiner's user ID;
  - the app refuses password settings above 10 passes or 1 GiB;
  - trusted proxies are loopback and Docker's networks;
  - a signed-out device's pairing isn't offered.
- **Fixes:**
  - a refused retry of a device sign-out stays listed to finish;
  - one damaged workspace no longer stops every other workspace's releases;
  - a former member let back in is no longer left waiting;
  - a control entry whose type isn't text is refused, not a 500;
  - an ignored create no longer brings a deleted entry back when reconciling reads history.
- **v1 changed in place again,** since there's no real data. The join proof's signed input gains the joiner's user ID, and the rule vectors gain a `bad_proof` case for a proof made for another account (17 scenarios, 180 entries). A log written before this, with a join in it, no longer verifies; nor does one where a non-earner cancelled an invite they made, or someone joined through an invite left open when its maker moved off earner.
- **Documented in `protocol.md`:** the reminder format is unsigned until push is built; sign-in limits can keep one username out of password sign-in for an hour; sign-up says whether a username is taken.

### Wording

- Changing the PIN: "Changing the PIN needs your password."
- Leaving: "Leaving {name} needs your password."
- Password settings above the ceiling: "the server asked for password settings ironbank doesn't allow; it may have been tampered with"

### Efficiency (the second review's second pull request)

One commit each, with the reason in its message.
- **Requests, measured by engine tests:**
  - catching up with nothing new emits no event, so the open screen doesn't load again;
  - signing in, with a pass queued as the worker queues it, makes no `GET me`;
  - signing up makes 3 requests after the sign-up itself, down from 5;
  - listing a household where everyone has a name makes none;
  - a push subscription the server already has isn't sent again.
- **Opening the app:** the page and the worker share one pass (`catchUp`). `needsPassword` reads the account the last sync fetched. `GET setup` runs only while signed out. The push subscription is sent only when the browser's has changed, or daily, since the server drops one the push service calls gone. The signed-out screens wait for `GET setup`.
- **On the device:**
  - an index on changes by entity, so an entity's history isn't a scan of the whole workspace;
  - the open screen loads again only for an event about its own workspace (or the list, or notifications), except a personal account's list of households using it, which loads after any refresh; the engine announces the list only when it changed; a refresh asked for during one waits for a single rerun after it;
  - copying a household's transfers is skipped while neither log has moved since a pass that changed nothing;
  - a type's entities in one query, and live entries once per content check;
  - number and date formatters made once, the currency list once, and the Log's row words once per load;
  - usernames fetched only for a member without a display name;
  - replacing keys after a lost device doesn't read each log again.
- **Held out, with the reason:**
  - correct-and-balance keeps two syncs: the reconcile can only tick the correction once it's applied (`bad_tick`);
  - sharing an account still reads the household before writing, since the whole list is written back;
  - a new household still reads its log before its first writes, which the role check needs;
  - each refresh still asks the server about each request to join that's waiting: there are rarely any;
  - the device's "needs attention" list isn't pruned: an item stays until it's dismissed (chosen 2026-12-15);
  - the review's low-value items (C.1.10).

### Simplification (the second review's third pull request)

One commit each, with the reason in its message. Nothing anyone sees changes, apart from the fixes below. Tests change only where the commit says so.
- **Rules written once (C.2):**
  - which accounts are owed (`owes()`), and the sign their balance shows with (`owedSign()`);
  - the entry kinds sit beside `effects()`; the kinds whose author is alerted are in the rule vectors, and a test checks the app's list against the server's (the vectors are otherwise unchanged);
  - when a member's account is closed to the household;
  - `check_change` and `checkChange` look up a device's last seq themselves, so no caller decodes the envelope for it;
  - `ApiError.endsSession`, and one `Device.revoked()` query;
  - the screens' length limits come from `content.ts`.
- **The engine (C.3):** notifications name people through `nameMap`, once per workspace; one `recordAttention()`; `Workspace.profileAccounts()`; `lastChangeAfter` and `fieldChange` in place of hand-written queries; `copyId` through `wire.ts`; the page calls `requireReauth` itself; membership through `rules.isMember`.
- **The screens (C.4):** `typedAmount()`, `loadOnce()`, `leftAt()`, `termsFrom()`, one table of the main screens, `isPreset()`, `showToggle()`, `marked()`, `copyText()`, `offline()` and `isEarner()`; and the helpers some screens had bypassed.
- **The server (C.5):** the join-waiting alert goes through `alerts.after_commit`.
- **Tests (C.6):** `Member.reauth()` and `MIN_KDF` on the server; a shared `join()`, and one persistent-profile fixture for the browser tests.
- **Fixed on the way:**
  - an account sheet's example amounts had two decimals whatever the currency;
  - a reconcile could credit a change to an account's starting balance to a duplicate create of the account, which every device ignores;
  - a new leading tab now resends five calls that are safe to repeat, rather than asking to try again.
- **Done since it was held out:** recording a server's misbehaviour where the verdict is made, which the first review's simplification left for 1c-2, was built then (`changes.server_fault`, 8b7af75).
- **Evaluated one by one (chosen 2026-12-15),** since each could change behaviour:
  - done in the next pull request:
    - write permission by scopes, not role name, for Books' account buttons and the household's name (C.2.9). It's the same for every role this app makes, since the role sheet offers only spends, refunds and transfers, and the Add list already asks by scope;
    - the offline line on the three sheets that turned their button off without saying why: Record correction, Add EMIs and Change terms (from C.3.8);
    - `syncAll`'s second outbox pass goes (C.3.10): `copyMoves` already sends the copies it writes, so all it added was a second try for a workspace whose sync failed with changes unsent, which the minute's retry still sends;
    - the invite lifetime comes from `content.ts`, for both the engine and the invite sheet (C.2.12);
    - the join proof's length check goes (C.5.3): `wire.verify` already refuses a proof of the wrong length, so the answer is still 403 `bad_proof`;
  - left out:
    - a connection check inside `write()` (C.3.8): renaming the household and setting a display name are step 1 changes, which queue offline, and only step 2's calls need a connection (its Offline decision). The account reads need their own check anyway;
    - sync retries in the engine (C.3.9): the engine also runs only while a tab is open, so the gain is one retry a minute in place of one per tab, against a timer that must stop on signing out and locking;
    - `whoami()` returning plain hex: device ids are dashed wherever the page sees them, so it would mix forms; `meHex` is the one conversion.
- **Held out: each would change what someone sees or does:**
  - one new-password field for sign-up and Settings (C.4.5): the one in Settings has no Show/Hide;
  - the screens leaving length checks to the rules (the rest of C.2.1): a refusal already reaches the page with its `code`, but the screens check first and say it their own way;
  - `wsName` where a screen writes its own fallback (C.4.7): "a household" in lower case for the sheet's list, and "Personal" when there's no workspace, where `wsName` says "A household";
  - `initial()` on Members (C.4.7): a blank name would show "?" where it shows nothing.
- **Held out: the fix costs more than the copy, or isn't one:**
  - the stop-sharing line on closing and deleting (C.3.2), the reconcile's account lookup and the locked-account save (C.3.11);
  - the loan edit inside its click handler (C.4.1): moving it removes no copy;
  - the role fallbacks on Members and the join screen's role words (C.4.4), which differ;
  - the two own-plus-members account lists, the PIN digits, "you / their name / someone", and exports used only in their own file (C.4.7);
  - "changed by X on DATE" (C.4.7): the reconcile's two lines already share `who()` and `when()`;
  - `error()` for the app lock's two messages (C.4.7): each is built from a condition, so the helper adds a line;
  - `adds`' counter (C.3.10): `max(rowid)` repeats once the highest row is deleted, since `workspaces` has no AUTOINCREMENT, and doesn't move when a workspace is added again;
  - `copyMoves`' skip of unsent copies (C.3.10): `existing()` reads applied entities, not the outbox, so it's needed.

### The held-out simplifications (the second review's fourth pull request)

The five chosen on 2026-12-15 from the items above that could change behaviour, one commit each:
- Books' account buttons and the household's name ask `may()` for the action the engine writes: `account:create`, `account:update` (closing and reopening are edits), `account:delete` and `workspace:update`. Members keeps `isEarner`, since the rules make its changes earners-only by role. Two gaps no role this app makes can reach: the first account in a workspace with no main currency also writes the `workspace` record, and Delete sits with the edit links, so it needs `account:update` too;
- Record correction, Add EMIs and Change terms say why their button is off while offline;
- `syncAll` makes one pass;
- `INVITE_DAYS` lives in `content.ts`, for the engine and the invite sheet;
- the join proof's length is left to `wire.verify`, and the relay test sends a short and a long proof.

### Reconcile by its address (a fix after the held-out simplifications)

Loans and reconcile were then checked the same way (asked 2026-12-15). Loans need nothing: Add EMIs and Change the terms open from Edit account, which asks `account:update`, and the part-payment asks `transfer:create`. Reconcile's button asks `reconcile:create`, but its address opened the page to any role, with Save as balanced, Record a correction and Delete the correction, which the engine and the server then refused. The page now says "Your role can't reconcile accounts." instead, once the workspace is known, so an earner's page doesn't flash it while loading.

## Tooling: uv and ty

A pull request of its own, alongside step 2.

### Decisions

| Topic | Decision |
|---|---|
| The server's packages | uv, in place of pip. `server/pyproject.toml` lists them, and `server/uv.lock` pins every one with its hashes |
| The server's types | ty, run by `bin/lint` and CI. Chosen over mypy: in one trial run on this code, mypy with its Django plugin reported fields the models have, such as `Device.user_id`, and ty didn't. Why mypy did wasn't looked into |
| The app's tests | Type-checked too, with Node's types (`@types/node`) |

### Defaults chosen while building

- **uv comes from Docker's hardened image** (`dhi.io/uv`), like Python and Node, and only the build stages have it. It installs into `/venv` with the image's own Python, compiled up front as pip did, since the runtime image never writes bytecode.
- **The lock keeps the versions pip had:** the move upgraded nothing. ty 1.4.0 and django-stubs 6.1.3 are new, and pip-audit and the packages it needed are gone.
- **Audits:** `uv audit` replaces pip-audit and now covers the checks' own packages too. uv marks the command experimental; uv's version is pinned, so it only changes when we upgrade uv.
- **What ty found:** no bugs that could happen, but places where the types didn't say what the code guarantees.
  - `key32` allowed a missing key that no caller asked for. It's gone, so the function always returns 32 bytes.
  - Sign-in checks for the user next to the password result, and collecting a pairing waits for both its saved halves, so the types follow what the code already relied on.
  - A workspace's log entries are queried through `LogEntry` directly, since ty doesn't follow reverse relations yet.
  - Marked with `ty: ignore` and a reason: a field added by `.annotate()`, the user's UUID primary key, a change entry's nonce and ciphertext, and the test client's streaming responses.
- **The app's test files:** `client/tsconfig.test.json` adds Node's types for `test/` and `e2e/` only, so the app's own code still can't use Node's APIs. It also reads the app's declarations for `.svg` and `.css` imports, for tests that reach them.

### Verified

- **Locally:**
  - ty, Ruff and `uv audit` pass on the dev image built from the lock;
  - `uv audit` fails on findings: a lock pinned to an old Django exited 1, with 51 known vulnerabilities;
  - `bin/run uv add` adds a package to `pyproject.toml` and pins it in `uv.lock`;
  - 119 server tests (1 skipped: the Valkey one);
  - both typechecks: a type error in a test file is caught, and the app's own code doesn't see Node's types;
  - merged with step 2's first pull request, after one fix there: its packages install and both typechecks pass. Only this file conflicts.
- **In CI** (PR #17, before rebasing onto step 2's first pull request):
  - lint: Ruff, ty, `uv audit` (56 packages, none with known vulnerabilities) and both typechecks;
  - the server's tests;
  - the boot job: the runtime image starts with the packages uv installed;
  - 40 engine and lying-server tests, and 39 browser tests (the usual 6 skipped).

## Python 3.15 and Node 26

A pull request of its own, taking Dependabot's #20 and #23 together (asked 2026-12-14: upgrade now).

### Decisions

| Topic | Decision |
|---|---|
| Python | 3.15, in the build and runtime images. `requires-python` and Ruff's `target-version` follow. Django supports 3.15 from 6.1.3; we're on 6.1.4 |
| Node | 26 everywhere: the Dockerfile's app build, `bin/npm`, `bin/e2e` and `engines`, with `@types/node` 26, so the app is built, typed and tested on the same Node. Dependabot had moved only the Dockerfile |
| With them | Litestream 0.5.20 (bug fixes to compaction, restore in follow mode and the WAL across restarts), Delius 5.3.1 and Playwright 1.66.0 |

### Verified

- **The lock:** the same versions; only the Python 3.14 wheels left `server/uv.lock`.
- **Locally, on the new images:** `bin/lint` in full (Ruff, ty, `uv audit`, Django's deployment checks, both typechecks, npm audit), 121 server tests (1 skipped: the Valkey one), and 68 of the app's unit tests (the 43 skipped need a server, and run in CI).

## Step 3: heads and budgets

Heads in groups, spends and refunds, months, income, Home's shares, long-term money, recording EMIs and import, in seven pull requests, each merged before the next starts, then stickers in an eighth. Asked in three rounds on 2026-12-16.

### Decisions

| Topic | Decision |
|---|---|
| Pull requests | 1. Groups and heads, spends, refunds, moves between heads, and Books' sum. 2. Months, head types, deficits, and the Budget with each head's ledger. 3. Income: expected income, the check and leftovers. 4. Home and its members: the ratio, your Home head, Home's spends paid from a member's account, and "Moved to Home". 5. Where long-term money sits, and its check. 6. Recording EMIs. 7. Import, with snapshots first if a timed import is too slow. 8. Stickers |
| Budget head | What people see wherever the word is read on its own: titles, buttons, the Add list, Books, the Log, notifications, errors and empty screens. Plain "head" stays where a budget head is already named beside it, as in the spend form's "More heads". These notes and the code say head. Agreed 2026-12-17. |
| Heads | In groups. Each spend goes to one head, amounts only, and each head has one currency. Types: monthly; yearly, spread monthly; every few years, spread monthly; a target by a date, whose monthly amount is worked out again each month from what's left to save. The form has every field from PR 1 (type, amount, target and date, currency, Home's shares), stored until each is used. A head added during a month gets that month's whole amount. A target's date is picked as a month and is that month's last day; its month is what's left to save over the months left, this one included, rounded up to the minor unit. Yearly is a twelfth, and every few years a twelfth of a year's share, to the nearest minor unit (asked 2026-12-17). A target is saved by the workspace's months: "by November" ends with the month named November. Its month is the one it's added in, or later. It also says what counts toward the target: "What it holds", so what's spent from it is saved again over the months left, or "What's been put in": each month's money, plus moves in, less moves out, so spends and refunds don't change it. Its row and page then show what's been put in: "₹60,000.00 of ₹1,20,000.00 put in" (asked 2026-12-18) |
| Changing heads before step 5 | Only adding. A head can be changed or deleted while no spend, refund or move names it, so again if they're all deleted; after that, changes wait for step 5's models. A group's name and colour, and a head's group, can change at any time, since they're labels. A group can be deleted while it's empty. A used head's page has "Change group" for earners, beside "Other changes come with a later version of ironbank." (asked 2026-12-17). A target's answers, below, are the one other change a used head takes (asked 2026-12-18) |
| Months | Each workspace's month starts on a fixed day it picks once, asked with its first head from PR 1, with a confirm: any day from the 1st to the 31st, and a month without that day starts on its last (asked 2026-12-17). The rules refuse a head until its workspace's day is set, and with two or more members, until Home's ratio is, unless the head has its own shares (asked 2026-12-17; kept when asked again the same day, so with one member a household may have no ratio, and PR 4 counts that member as 100% until an earner sets the new one). A rule and starting one by hand come in step 5. A month that has ended stays open: an entry dated in it changes its ledger and what carries over. A month that starts on the 1st to the 15th is named after the month it starts in; one that starts on the 16th or later, after the month it ends in. A head's first month is the one the day it was added falls in, on the adding device, stored with it, so every device agrees; an entry dated earlier counts in that first month and keeps its own date. An entry dated after today counts at once, under its own month. Each device works out the current month from its own date (asked 2026-12-18) |
| A head's money | Worked out on every device, never written. A month's new money repays the head's deficit first, and money left stays in the head. Each month a head gets its month's money, a new or unused one too. The Budget's title names the month ("December budget" on a laptop, "December" on a phone; "Budget" until the first head), over what's left of its monthly heads that month, per currency. Yearly, every-few-years and target heads show what they've saved of their amount instead, and stay out of that line (asked 2026-12-18) |
| Moving money | Earners move money by hand, at any time, between heads or between a head and "Not yet given to a budget head". A move between two heads needs one currency; one to or from "Not yet given to a budget head" is in the head's currency. A move can't be changed, only deleted and made again (asked 2026-12-17). Each move is in the Log. Move between budget heads is third in the Add list, for earners, and on a head's page |
| Who records what | Earners keep groups, heads, moves, months, expected income and long-term holdings. Spenders and earners record spends and refunds. Anyone who records spends and transfers records EMIs, spenders included. Make a role offers EMIs (Add, Edit, Delete); the rest stays with earners, so it isn't offered |
| Adding | Spend and Refund top the Add list, and the button reads "Add spend" again. Add spend has no "Paid by" and no split until debts come in step 4: the account says who paid. A spend across two currencies asks both amounts; nothing is converted. Its line names the card for a card and the account for anything else. The budget head chips are those of your own latest spends and refunds in the workspace, on any device. Loans aren't offered as a spend's or refund's account until EMIs say how loans and spends meet (asked 2026-12-17) |
| Offline | Spends and refunds work offline. Everything else new needs a connection, EMIs included, since an EMI moves two accounts. One saved and not yet sent shows everywhere at once, its Log row reading "Not sent yet"; editing or deleting it before then is sent after it, as its own change. If the others refuse it, it goes, and "Changes that didn't count" lists it (asked 2026-12-17). A target's answer works offline too, like a spend (asked 2026-12-18) |
| Books | Reconciling says whether entries are right: "Every account matches its statement", with the Balanced stamp, when each account with a statement has balanced and none has changed since; until then, how many are left to reconcile. Cash has no statement, so it isn't counted. The sum (heads plus "Not yet given to a budget head" equals what the accounts hold, per currency, each headed by its currency's name when there are two or more) shows once there's an account, before any head too (asked 2026-12-17). It always holds, since every entry moves both sides, so it's shown plainly and turns red only when "Not yet given to a budget head" is below zero (asked 2026-12-16). Each loan counts from the day it was added: its starting balance is left out, so a loan already running doesn't push "Not yet given to a budget head" far below zero, and "Loans count from the day they were added." sits under the sum. Accounts a member lets Home use aren't in Home's sum (asked 2026-12-17) |
| Income | Expected income, set once from the month it's set in, with a confirm; changing it waits for step 5. Your own books' first; Home's, from its members' shares, comes with PR 4. The check sits under the Budget's month line: expected income, what budget heads get (their month's money, plus moves from "Not yet given to a budget head", less moves back) and the leftover, then what came in so far, of every kind, and on which days. It turns red, saying by how much, when budget heads get more than expected. A budget head, a move from "Not yet given to a budget head" and income in another currency also ask their amount in the main currency, which the check counts; a head at the rate its two amounts give. A month's leftover is what came in less what budget heads got, asked only when it's more than nothing. It stays in "Not yet given to a budget head"; once its month ends, Budget asks which account holds it each time it opens, until it's answered: one sheet for every month waiting, oldest first, and Save waits for an account for each. It offers open accounts in the main currency, other than cards and loans, and works offline. Only the account is kept, and the Log shows it. Months before expected income was set aren't asked. Moving it is a transfer recorded by hand |
| Home's ratio | One ratio, set once by an earner with Home's first head, which a head can override when it's added. Shares are rounded so they add up exactly (largest remainder). When a member joins or leaves, an earner is asked for the new ratio, which applies from the next month; until then the old one holds, and someone new has no share |
| Your Home head | One per household and currency, in your own books: what you've set aside for Home. Made for you when Home gets its first head, named after the household, in a "Households" group, and it can't be deleted while you're a member. Each month your share of all Home's heads goes in; money you move to Home, and Home's spends paid from your account, come out. Your own device writes these (protocol D2 and D3) |
| Home's income check | Each member is expected to hand over their share of what Home's heads get each month, worked out from the ratio. Handed over: money moved in from an account they let Home use, Home's spends paid from one, and income in Home marked as theirs. Money from an account Home can't use: let Home use it, even cash, and record a transfer; otherwise it's recorded in both books by hand |
| Home's spends from a member's account | Anyone in Home who records spends may pay from an account a member lets Home use. It counts as that member's, handed to Home. The owner's device copies it into their books, out of their Home head, and the copy can't be changed there |
| Long-term money | Each long-term head says which accounts hold its money, and how much; the check shows where that differs from what's saved. When a month starts, Budget lists each long-term head's new money for earners, with "Record transfer" (filled in: the amount, into the account that holds it, from the account used last time; a head held in several asks which) and "Not now". Recording it adds to what that account holds for the head. "Not now" hides the list until Budget next opens; it stays until the month ends, when the money counts as not moved yet. Long-term heads are yearly, every-few-years and target heads. What an account holds for one is worked out from entries: transfers for the head, spends and refunds on it from an account holding it, and what it had before ironbank, which earners add per account and can only delete and add again. A spend beyond what an account holds leaves the head owing it, and later months' money goes back into it. The list shows what reached a head this month, less what's moved for it since, never more than its gap. Accounts that hold a head's money are in its currency, not cards or loans, and in Home, Home's own. The check is on the head's page ("Held in"), its row, and a line in Books for everyone. An account can't close while it holds or is owed a head's money (asked 2026-12-18) |
| EMIs | Recorded from a loan's page: one entry, one amount on one budget head, as the bank shows it (asked 2026-12-19). Its principal and interest are worked out from what's actually left, stored with it, and shown small; "Change split" takes the lender's. It names the EMI it pays, the oldest not recorded filled in. On a loan given there's no head, and the interest is income. "This was an EMI" turns an earlier transfer into one, the EMI saved first. From the day after an EMI is due, the loan's page names it as not recorded yet, one notice each; nothing is assumed paid. A loan with no schedule records EMIs with the split typed. In Books' sum, an EMI on a loan taken counts as gone, as its head counts it (asked 2026-12-19) |
| Import | Into one or more accounts, from the template (with an account column for several) or any bank's CSV, its columns matched once per account. Likely duplicates (the same account and amount within 3 days) are flagged, never dropped; a transfer's two halves are joined with a yes for each; "Undo this import" removes what nobody has changed since. Imported spends may have no head: they come out of "Not yet given to a budget head" until each gets one, and Budget lists them. Only imports may lack a head |
| A head going over | A row in the Log that nobody made, and "Over" on the Budget. No notification. A row when a change leaves a month below zero that wasn't before: its own month, or a later one its carry-over reaches, with the first such month's amount. An entry dated ahead is checked as if its month's money were already in, so its row doesn't come and go (asked 2026-12-18). The row reads "Monthly. January's money repays this first" while it's over |
| A head's page | Every month since the head started, newest first: its lines ("Carried over from November", not in the first month; "Given for December"; "Moved in" and "Moved out" when there were some; "Spent"; "Refunded" when there was some), then its own entries by day. Move money and Change group stay above the months. A yearly head shows its year first, twelve months from its first month: what's been given, moved in and out, spent and refunded so far. A long-term head shows what it's saved and how far there (asked 2026-12-18) |
| Targets' choices | A target that's reached, or whose month passes short, needs an answer for that month. Reached: "Stop until something's spent", "Raise the target" (a new amount, and a new month if you like) or "Stop for good"; A target counting what's been put in offers only the last two. Short: "Give it the rest now", "Give it more time" (a new month) or "Stop here". Until someone answers it gets nothing, and the answer counts from the month it was needed. Earners are asked first, on any screen, when they open the workspace, with no "Later", oldest month first, then in the Budget's order; only the switcher, Lock and Sign out stay. Spenders aren't asked: their Budget says "Waiting for a choice". Of two answers sent at once, the first to arrive counts, and the other goes to "Changes that didn't count" with "Someone had already answered that by then". An answer applies only to its question (that target, that month, reached or short): if an earlier entry moves the question, earners are asked again, with "Something dated earlier changed this, so Holiday asks again.", and the old answer is kept, unused (asked 2026-12-18) |
| The Log | Spends, refunds and moves join it as rows, and a budget head filter joins its filters. Someone else changing or deleting your spend or refund alerts you, as for transfers and income; moves don't (asked 2026-12-17) |
| Stickers | Their own pull request, after the others: On track by the Log's title; Came in under and 3, 6 or 12 months under on a head; a quarter, halfway and three-quarters there and Goal reached on a long-term group; Fresh page!, First entry and Loan paid off. All square waits for debts in step 4, and Backed up for exports |
| Later | Tags and the command palette in step 6; `P` and "Plan January" in step 5 |
| How it's stored | Content rules version 7 onwards, one version per pull request; PR 2 changed version 7 in place instead, since no copy ran it yet (asked 2026-12-18). New change types: `group` and `head` (earners); `spend` and `refund` (spenders and earners), with both amounts when the account's and head's currencies differ, and a head required except on imported spends; `move` (earners); the month's day, Home's ratio and expected income on the workspace's record (earners), with amounts in the main currency on heads, moves and income in another currency; `leftover`, which account holds a month's leftover (earners); long-term holdings, as a transfer's `head` and `held`, what an account had before (earners); `emi`. Imported entries carry their import's ID; `import` and `columns` (spenders too; undoing an import is earners'). Each head's money and balance, "Not yet given to a budget head", the checks and each month's leftover are worked out on the device. Spenders' scopes gain `emi`, `import` and `columns`. The server sees each change's type, so also how many spends happen a day and when heads change; never amounts, heads or notes |
| Screens | Agreed on 2026-12-16, in `design/mockups/` under "Agreed in step 3", and the rest of part 1 on 2026-12-17. New components join `design.md` as each pull request builds them |

### Changes to the plan

- **A month that has ended stays open.** The first agreed Log said a change arrived "after the period closed"; that notice goes.
- **One Home head per household,** and per currency, instead of a linked head for each of Home's heads.
- **No "Paid by" or split on Add spend until step 4.** This replaces the first agreed Add spend.
- **Only adding heads until step 5,** with the exceptions above.
- **Books:** "Your books balance" and "Rupees match" go, since the sum can't fail; reconciling carries the green line and the Balanced stamp.
- **Recording EMIs** comes with step 3's sixth pull request, by anyone who records spends and transfers.
- **Content rules version 7 changed in place** for PR 2, instead of a version 8: a head gains the day it was added, a target what counts toward it, and its answers.
- **Amounts in the main currency** (asked 2026-12-18): a budget head, a move between one and "Not yet given to a budget head", and income, when in another currency, also carry their amount in the main currency, which the income check counts. Like a spend across two currencies, both are typed.
- **The income check is in your own books only** until step 3's fourth pull request, which adds Home's with its members' shares.

### To check while building

- **PR 1 stores what later pull requests use:** a head's type, amounts, target and Home's shares, the month's day and Home's ratio. A head can't change once used, so PR 1's rules check all of them already. This was wrong: months also need the day each head was added, since a change's time is never used for validity, and targets need what happens if money is spent early and their answers. PR 2 added them to version 7 in place.
- **Every PR raises the content-rules version,** as in step 2, except PR 2, which changed version 7 in place. Rule vectors carry version 1 envelopes, so content rules don't change them.
- **Copies into your own books** (Home's spends from your account, your share each month) get IDs derived from Home's, as transfers' copies do.

### PR 2: months, head types, deficits and targets' choices (as built)

- **Content rules version 7, changed in place** (`client/src/content.ts`, protocol.md): a head's `from`, fixed; a target's `refill`, required, and `choices`, which only grow, each change building on the latest list, so the second of two answers sent at once is refused (`already_answered`). A target's month can't be earlier than the month it's added in.
- **Months** (`client/src/months.ts`): a month's start and name from the workspace's day, and `headMonths`, a head's ledger month by month from its first: carried over, given, moved in and out, spent, refunded, what's left, and for a target, what's been put in and where its answers leave it (saving, reached, stopped or waiting). Everything is in the head's smallest unit; nothing is written.
- **Engine:** `budget` gives each head its months, the month it's in and its balance, the month's name and day, and the targets waiting for an answer, oldest month first, then in the Budget's order. `answerTarget` adds an answer, offline too, and refuses one whose question isn't waiting any more. The Log's "Went over" rows come from each head's months before and after each change. `budget`, `log` and `answerTarget` take today's date from the screen, so every screen agrees on the month.
- **Screens,** as agreed in "Agreed in step 3, part 2" and its continuation: the Budget's month title and line, rows that say left or saved, the Over stamp on a laptop and what repays a head that's over; a head's page with its months, a yearly head's year and a long-term head's progress; the target form's "What counts toward the target"; the question that holds an earner; and the Log's rows for answers.
- **Found while building, and agreed (2026-12-18):**
  - **The question takes the screen's place,** rather than a sheet over it, so the switcher can still be reached. It ends with the "Signed in as … Sign out" line from unlocking.
  - **A target's form says what counts toward it,** "What it holds" or "What's been put in", rather than what happens if money is spent from it early. Its help line names the target: "If you spend from it, that's saved again, so it holds ₹1,20,000.00 by November 2027." or "If you spend from it, that's fine: it stops once ₹1,20,000.00 has gone in."
  - **A raise when a target asks a second time** must still beat the last answer given, even one that no longer counts, as the rules have it.
  - **Wording:**
    - a yearly head's year, headed by its first and last months ("March to February"), with "Given", then "Moved in", "Moved out", "Spent" and "Refunded" as a month has them;
    - the target form, when something's missing: "Pick this month or a later one" and "Pick what counts toward the target";
    - the question's forms: "Make it more than ₹1,20,000.00" and "Pick a month after November 2027", with "Back";
    - the Log: "Given the rest now, by you", "Stopped until something's spent, by you", and "Target raised to ₹1,50,000.00, to March 2028, by you" when the raise has a new month. Each shows as the head's name over the rest, as other Log rows do;
    - the reached question's icons: a star, a plus and a tick.

**Verified (locally, in capped containers):**
- the typecheck of the app;
- 126 unit tests in 15 files, all passing: the months' starts and names, each head type's money, a target's answers (saving again or counting what's been put in, reached, short, raised, given more time, stopped, and asked again when an earlier entry moves its question), content rules version 7's new fields, and the Budget's wording. The 53 engine and lying-server tests need the server, so they run in CI.

**Verified in CI,** on the pull request's last head (0fd57e3) and on main after merging: lint; the engine tests for the Budget's months, "Went over" by month and an answer given offline; and the browser test, with a target's question holding an earner on any screen until it's answered offline. Main's first run timed out once on the accounts browser test, which passed when run again.

**Not yet verified:** on a real phone, the Budget's month line and rows, and the question.

### PR 3: income, the check and leftovers (as built)

- **Content rules version 8** (`client/src/content.ts`, protocol.md): the workspace's record gains `expected`, expected income from a month, set once; and its main currency can't change once set, since the check's amounts are in it. A head, a move between one and "Not yet given to a budget head", and income gain `amount_main`, required when their currency isn't the main one and refused when it is. A new `leftover` says which account holds an ended month's leftover: an open one in the main currency, not a card or a loan; one per month, so the second of two answers sent at once is refused (`already_answered`). The server accepts version 8.
- **Months** (`client/src/months.ts`): `incomeMonths`, month by month from expected income's first: what's expected, what budget heads get (each head's month, plus moves from "Not yet given to a budget head", less moves back), what came in and the days it did. A head in another currency counts at the rate its two amounts give, a target at its first target's.
- **Engine:** `setExpected` needs a connection; `answerLeftovers` works offline and refuses a month that isn't waiting any more. `budget` gives `income`: this month's figures, and the ended months whose leftover is waiting, oldest first. A leftover's Log row carries its month's name.
- **Screens,** as agreed in "Agreed in step 3, part 3" and its continuation: the check under the month's line; expected income's form and confirm; a second amount in the main currency on the forms for a head, a move and income; the leftovers' sheet when Budget opens; and the Log's rows.

- **Found while building, and agreed (2026-12-18):**
  - **The second amount's label** comes from the main currency's name: "In Indian rupees", "Your income check counts it in Indian rupees." and, left empty, "Add its amount in Indian rupees".
  - **A first budget head asks for the main currency first,** with the same sheet as a first account, then the month's day, since its form needs the main currency to know whether to ask a second amount.
  - **Several leftovers with no account to hold them:** "Add an account to say where they are."
  - **A leftover's Log row** is under the Log's "Accounts" filter, with the workspace's own rows.
  - **In Home, a head in another currency** asks its amount in the main currency without a help line, until PR 4 adds "Home's income check counts it in Indian rupees."
  - **"Changes that didn't count"** names a refused leftover "A month's leftover", and a refused change to the workspace's record by the setting it changed: "An edit to your expected income", "… to the month's day", "… to Home's ratio", "… to the main currency" or "… to the name", where every one used to read "An edit to the household's name".
  - **Changed from the plan:** the record's field is `expected`, and a leftover's ID is random rather than made from the month, since a create for an ID that already exists is ignored, not refused; the rules refuse a second leftover for a month instead. Rule vectors don't change. The main currency can't change once set.

**Verified (locally, in capped containers):**
- the typecheck of the app;
- 133 unit tests in 15 files, all passing: content rules version 8 (expected income set once, the main currency fixed, the amounts in the main currency, leftovers), the income check's months (heads in two currencies, moves, what came in, a month before it was set), its wording, and the titles of changes that didn't count. The 54 engine and lying-server tests need the server, so they run in CI.

**Verified in CI,** on the pull request's last head (a56c97d): lint; the engine test for income, with a leftover answered offline and a second answer refused; and the browser test for income, from setting it to a leftover answered next month.

**Not yet verified:** on a real phone, the check and the leftovers' sheet.

### PR 4: Home and its members (as built)

- **Content rules version 9** (`client/src/content.ts`, protocol.md): your Home head, a head of kind `home` with a fixed `household`, one per household and currency, never deleted, with no amount or planning fields and no need for the month's day; `share`, your share of a household's month, by your own device in your books, with its breakdown by head (`heads`, adding up to `amount`) and, when the head isn't in your main currency, `amount_main` at the household's own rate; spends and refunds on an account a member lets Home use; the owner's copy (`moved`) gains `kind`, `spent_on`, `head` (your Home head) and `amount_head`; a head's `reshared`, which only grows, when members change. The server accepts version 9.
- **The maths** (`client/src/home.ts`): the parts that apply to a head in a month (its own reshared, its own shares, Home's ratio, or the only member at 100%); splitting by the largest remainder; each member's share by month and currency; and Home's check per member: this month's share, what's carried from earlier months, what they've handed over and what's to go, current members first, then anyone who's left. `months.ts` gives a Home head's month its share as given, and takes what you handed over out of it.
- **Engine:** when your device syncs a household, it makes your Home head per currency, in a "Households" group, and writes, changes and deletes your share of each month, all with IDs derived from the household (protocol D3); then the copies, now of spends and refunds too, each out of your Home head (D2). `budget` gives a household its own income check (members' shares as expected; what they handed over, and income marked as theirs, as came in), each member's line, and the ratio question when someone has joined or left. `setShares` saves the answer from the next month: Home's ratio, then each head with its own shares.
- **The alert** (protocol, Push notifications): a spend, refund or transfer with your account, added, changed or deleted by someone else, is sealed to your notification key and signed with their identity key by their device, and queued once it reaches the server. The background worker holds no keys: it asks an open tab to open and check it, and shows "Someone in one of your households paid from one of your accounts. Open ironbank to see which." when none is open. Notifications lists it from your own copy of the log.
- **The day you left:** the server records when a membership ended and whether it was a removal, and tells the departed member alone, with their account (a migration adds the two fields).
- **Screens,** as agreed in "Agreed in step 3, part 4" and its continuation: your Home head's row and page; Home's two checks with each member's line; the ratio question that holds an earner's screen, and the spenders' notice; Add spend from a member's account; the copy and its sheet; the Notifications row; Home's leftovers; and the head form's "Home's income check counts it in Indian rupees."
- **Found while building, and agreed (2026-12-18):**
  - **Your Home head needs no month's day** (17a): it's made at once, and your Budget asks for the day, with the main currency first if there's none, before it shows your Home head's months.
  - **Income in Home always names whose it is** (18a), so all of it counts as that member handing it over.
  - **A Home head in another currency** (19b): each share carries its amount in your main currency too, at Home's rate, when Home's main currency is yours, and your income check counts it.
  - **The day you left** (20, 24a): the real day, from the server, either way: "You left Home on 10 Dec." or "You were removed from Home on 10 Dec."
  - **The push with no tab open** (21a) can't name the household, so it says "one of your households".
  - **Wording** (22a): "Partner put ₹340.00 back on your Credit card, a refund for Cabs"; "Partner changed Cabs, paid from your Credit card" ("refunded to" for a refund); "Partner deleted Cabs, paid from your Credit card".
  - **Transfers alert you too** (23b): "Partner moved ₹35,000.00 from your Savings to Joint savings".
  - **Changed from the plan:** your Home head is made when your device first runs this version, when Home gets its first head, or when you join a Home that has heads, rather than only with Home's first head. Rule vectors cover control entries only, so version 9 adds none.
- **Chosen while building, not drawn:** a member's account in Home doesn't record its type, so the spend form says "Partner's own account", not "card"; a copied refund reads "Cabs, refunded in Home"; each member's percentage in Home's check is worked out from their share, so with heads that have their own shares it's their overall part; the ratio question saves every step at once, at the last "Save from January".

**Verified (locally, in capped containers):**
- the typecheck of the app, and lint;
- 200 unit tests, 145 passing and 55 that need the server skipped: content rules version 9, the shares and the check's maths, a Home head's months, a Home share counted in your main currency, and a sealed alert opened and checked;
- the server's workspaces and accounts tests (99), with a removed member told when, and nobody else.

**Verified in CI,** on d6a1ad6: lint; the engine tests (55), including Home's: your Home head's share and what you hand over, Home's check, spends and refunds from your account, the ratio asked again, your Notifications row, and the day you were removed; and the browser test in Chromium, Firefox and WebKit: a spend from your account in Home, your Budget asking the month's day first, your Home head, its page, the copy and its sheet, and Home's check.

**Seen in the gallery** (phone and laptop, light and dark): your Home head's rows, members' lines and the ratio question. The ratio question put each member's "%" on a line of its own, under the number. The first ratio's sheet, a head's own shares and "Every … years" use the same markup, so all four now keep the unit on the number's line, as other fields with a unit do.

**Not yet verified:** on a real phone, every screen above; and a push reaching a phone, with and without a tab open.

### PR 5: where long-term money sits (as built)

- **Content rules version 10** (`client/src/content.ts`, protocol.md): a transfer can name the long-term head it's for; `held`, what an account had for a head before ironbank, by earners, fixed, one per head and account, deleted and added again; spends and refunds on a long-term head move what the account holds for it; an account can't close while it holds or is owed a head's money (`holds_money`); a head can't go, or become monthly, while money is named for it. What's held is worked out on every device (`heldEffects`), never written.
- **The maths** (`client/src/holdings.ts`): a head's gap (saved less held), this month's amount to move (what reached it this month, less what's moved for it since, never more than the gap), and the account its money goes into: one it owes, else the last transfer's, else the one holding most, else asked.
- **Engine:** `budget` gives each long-term head its holding (each account and what it holds, the gap, this month's amount, the accounts Record transfer fills in, the accounts that can hold it and its starting amounts), the month's list and the heads that don't match. `addHeld` and `deleteHeld` join the worker's calls.
- **Screens,** as agreed in "Agreed in step 3, part 5" and its continuation: "Held in" on a long-term head's page with Record transfer and "Add an account"; "Long-term money to move" on the Budget with Not now; a head's row saying what's not moved yet; Transfer's "For" line, with sides left to pick the first time; the Log's rows; Books' line and its list; and the account's close sheet saying what it holds, with Record transfer, or "Open that transfer" when its money left without naming the head.
- **Agreed while drawing (2026-12-18):** the link is "Add an account", on part 5's agreed board too (16a b); a head owing an account reads "Laptop owes Laptop deposit ₹6,000.00" under that account at ₹0.00 (16b); closing an account whose money already left without naming the head offers that transfer, where an earner adds the head (16c).
- **Changed from the plan:** a head owing an account (13b) wasn't in round 1. An account it owes takes its money first, ahead of the last transfer's.
- **Found while building:** a transfer for a head out of an account that held nothing for it, such as the salary account, made the head owe that account, so the transfer added nothing overall (the engine test in CI caught it). Now the account a transfer leaves loses at most what it holds for the head; only a spend can take an account below nothing (13b).
- **Chosen while building, not drawn:** a starting amount shows under "Held in" as "Liquid fund had ₹40,000.00 for it before ironbank", with Delete for earners, and its own confirm; the Log's transfer row keeps its usual title, "To Liquid fund", with "For Emergency fund" added to its line, where the drawing put both accounts in the title; with several heads in an account being closed, the sheet names them all and offers the first's transfer; a transfer's head can be changed but not taken off, since a field stays once set.

**Verified (locally, in capped containers):**
- the typecheck of the app, and lint;
- 210 unit tests, 155 passing and 55 that need the server skipped: content rules version 10, what each entry adds to what's held, the gap and this month's amount, and where the money goes;
- the server's workspaces and accounts tests (99).

**Seen in the gallery** (phone, light and dark): the month's list and "Held in". "Record transfer" wrapped onto two lines in the list; it now stays on one.

**Verified in CI,** on dd84046: lint; the engine tests, including long-term money's: where it's held, this month's list, a head that owes an account, closing refused, and a transfer named later; and the browser test in Chromium, Firefox and WebKit: this month's money listed, Record transfer filled in from the list with both accounts picked, the list emptied, "Held in" matching, no line in Books, and the Log's "For" line. The first run found the transfer flaw above; the second, a wrong address in the browser test.

**Not yet verified:** on a real phone, every screen above.

### PR 6: recording EMIs (as built)

- **Content rules version 11** (`client/src/content.ts`, protocol.md): `emi`, one entry: the loan and the EMI it pays (fixed), the account, the amount, the principal, and on a loan taken a budget head (with its amount when its currency differs), or on a loan given whose income its interest is (with the interest in the main currency when the account's differs). One per loan and due day; none from a card, a loan or a member's account, nor in another currency than the loan's. Spender's preset and the server's alerts gain `emi`, on the server (`projection.py`) and every device alike; the rule vectors have a spender recording one.
- **The maths** (`client/src/loan.ts`): `emiSplit`, an EMI's interest on what's actually left before the day it's paid, at the terms for the EMI it pays, and the plan's EMI, or what's left with its interest for the last one or when that's less.
- **Engine:** Books' sum leaves out the loan's side of an EMI on a loan taken, so "Not yet given to a budget head" doesn't grow by its principal; the income check, and Home's, count an EMI received's interest as income; a loan lists the days of its EMIs (`emiDues`); `emiFromTransfer` records the EMI, then deletes the transfer, and says if the delete failed.
- **Screens,** as agreed in "Agreed in step 3, part 6" and its continuation: the EMI form (`client/src/ui/screens/emis.ts`) with Which EMI, Budget head, the split's line and Change split, the received form, and a loan with no schedule; the loan's page with Record an EMI, one notice per EMI not recorded, "11 of 60 EMIs paid" with ahead or behind the plan, and the next EMI's split from what's left; Books' line, "11 of 60 EMIs paid"; the rows on accounts, a head's page and the Log, with EMIs in its Kind filter; "This was an EMI" on a transfer; EMIs in Make a role and Spender's description.
- **Agreed while drawing (2026-12-19):** one amount on one budget head, the split stored and shown small with Change split (follow-up 1b); a role's ticks are exactly what it has, so a custom role made before gets no EMIs (follow-up 11a); one notice per EMI not recorded (5b); a loan with no schedule records EMIs, the split typed (12b).
- **Asked while building (2026-12-19):** an EMI's principal would have grown "Not yet given to a budget head" every month, money that isn't cash anywhere; Books' sum now counts an EMI on a loan taken as gone.
- **Changed from the plan:** the drawings' ₹3,362.00 was a placeholder; December's interest is ₹3,429.00 after June's part-payment, against the plan's ₹3,819.00. Step 2's "A ₹50,000.00 part-payment in June brings the last EMI to Jul 2030, five months early" gives way to the agreed "puts you ₹51,903.00 ahead of plan". The chart's line "EMIs can't be recorded yet" is gone.
- **Found while building:** adding a loan worked out "Owed on the day you start" only while drawing the form, and saving read that; a starting day changed just before saving kept what was owed on the old day (the browser test in CI caught it, saving a loan that started two months back with what was owed today). Saving now works it out again.
- **Chosen while building, not drawn:** an EMI on a long-term head, from an account that holds it, takes what it holds down, as a spend does; "Which EMI" can't change on an edit; if the transfer can't be deleted after "This was an EMI", a sheet says the money counts twice until it is, with "Delete the transfer"; the Log's row reads "EMI for Car loan" with "From Savings, on Car loan. Principal …, interest …"; refused EMIs and long-term starting amounts are named under "Changes that didn't count".

**Verified (locally, in capped containers):**
- the typecheck of the app, and lint;
- 217 unit tests, 160 passing and 57 that need the server skipped: content rules version 11, and an EMI's split against the plan with June's part-payment;
- the server's workspaces and accounts tests (99), including a spender's EMI alerting whoever added it when someone else deletes it; the rule vectors, made again.

**Verified in CI,** on 8d58f97: lint; the engine tests, including EMIs': counted against their due EMIs, once each, not from a card, Books' sum unchanged by the principal, the lender's split, one received as income, and "This was an EMI"; and the browser tests in Chromium, Firefox and WebKit: the loans test with its new wording, and the EMIs test: the notices, Record an EMI with its split worked out, Change split, and the rows on Savings and in the Log. The first run found a browser test counting before the page opened; the second, the loan form's starting amount above.

**Not yet verified:** on a real phone, every screen above.

### PR 7: import (as built)

- **Timed first (13a):** an engine test (`client/test/timing.test.ts`) puts 3,000 entries of the kinds an import adds into one workspace, then times a new device's first sign-in, less one with a near-empty account: the replay. `bin/e2e` runs it alone in a container given a quarter of a CPU, a CPU slowed fourfold. In CI on 55e16ee: 11.8 s with 3,000 entries, 0.8 s with none, so **11.0 s** to replay them, under the 15 s limit: import went ahead without snapshots. Its data is in memory, as in the engine tests; a phone's storage is slower, so this is the floor, not the ceiling.
- **Content rules version 12** (`client/src/content.ts`, protocol.md): `import`, its accounts and how many rows it saved, `undone` set once; entries' `import`; an imported spend may wait for its budget head; `columns`, how an account's bank files are read, one per account. Spender's preset gains `import:create`, `columns:create` and `columns:update`, on the server and every device; the rule vectors have a spender importing and refused undoing. The server takes version 12.
- **Reading files** (`client/src/statement.ts`, plain functions): CSV with quotes, a BOM, and commas, semicolons or tabs; the table found under a bank's lines above it; a first guess at the columns from banks' headings; dates in each order, with a month's name or a time; amounts with Dr/Cr, brackets, symbols and Indian grouping; the currency a file's amounts say; likely duplicates within 3 days; a transfer's halves within 5 days; the template.
- **Engine:** an import's entries wait in a table of their own on the device (`import_queue`) and enter the outbox 500 at a time, since looking anything up reads the whole outbox; a request sends at most 500 changes, under the server's 5 MB. A dropped connection leaves the rest queued, even across closing the app, and Resume (`resumeImport`) carries on. `importView`, `saveColumns`, `saveImport` (joins replace an earlier entry with the transfer), `imports`, `undoView`, `undoImport`, `headless`. The Log folds an import's entries, and its undo's deletes, into the import's row; imported entries alert nobody per entry. The server now sends each owner's alert once per batch.
- **Screens,** as agreed in "Agreed in step 3, part 7" and its continuation (`client/src/ui/screens/imports.ts`): Import from Books and from an account's page; matching, with how amounts and dates are written; the check, each row opening to change its kind, head or whether it's kept; "The import stopped", with Resume; the Log's row, "Imported 42 entries into Joint savings", "Undone, 40 of 42", the undo's own row, Imports in its Kind filter, and "Saved 1,200 of 4,000 rows" with Resume; Undo this import?; Budget's "12 imported spends need a budget head" and its list with chips.
- **Agreed while drawing (2026-12-19):** anyone who records spends may import, rows their role can't record left out (1b); the file's name isn't kept (3b); how dates are written is always asked, the likeliest picked (6a, with the note).
- **Chosen while building, not drawn:** a bank's file is for one account at a time, the template for several; money in on an account not in the main currency is left out, said in the check, since income there needs its amount in the main currency typed; a row's head is filled in only when it's in the account's currency; a pair is joined only in one currency; undoing an import keeps a transfer it joined with an entry recorded before, since that entry is gone ("Joined with an entry recorded before"); the Log's "No budget head yet" filter wasn't built, since an import's entries fold into its row: Budget's list does that job.
- **Found while building:** the timing test's log showed writing 500 changes took 70 s on the slowed CPU, since every lookup read the whole outbox and asked the log about each: an import of 4,000 rows would have taken 9 minutes on a slow phone. A workspace now keeps its unsent changes until the outbox changes or the log moves. A browser test's income dated last month left a leftover that Budget asks about first; it's dated today. With the cache, writing 500 took 13 s on the slowed CPU, down from 70. The timing test twice failed as "offline": on a starved CPU, Node's fetch reuses a kept-alive connection the server has just closed (uvicorn closes idle ones after 5 s), where browsers try again; the tests' fetch now tries again once. The browser test found Budget failing to load once a spend had no head: three places looked its head up (your recent heads, Home's check and a member's copy); they now skip it, and the engine test opens Budget after an import.
- **Not built:** drag and drop onto Import; choose the file instead.

**Verified (locally, in capped containers):**
- the typecheck of the app, and lint;
- 229 unit tests, 170 passing and 59 that need the server skipped: content rules version 12, and reading files: banks' CSVs, columns, dates, amounts, duplicates, pairs and the template;
- the server's workspaces and accounts tests, including a batch alerting each owner once; the rule vectors, made again.

**Verified in CI,** on 71efbc3: lint; the engine tests, including import's: a spender's import, the Log's one row, heads given, a pair joined, Budget with a spend that has no head, undo, and 1,200 entries in batches with a dropped connection and Resume; the timing test, rerun: 10.0 s to replay 3,000 entries (10.8 s against 0.8 s); and the browser tests in Chromium, Firefox and WebKit: matching, the check, Budget's list, the Log's row and undo.

**Not yet verified:** on a real phone, every screen above.

### PR 8: stickers (as built)

- **Content rules version 13** (`client/src/content.ts`, protocol.md): the `workspace` record gains `stickers` (true or false; absent means on), valid only on a personal workspace's record, the one without a name (1a). The server takes version 13.
- **Earning** (`client/src/stickers.ts`, plain functions over the months Budget already works out): On track, over monthly heads in each currency, never on a month's first day (3a); Came in under for a monthly head's last ended month left over and within what it got, with 3, 6 or 12 in a row in its place, a month over starting the count again (5a); a target's quarter, halfway, three-quarters and Goal reached, in the month it crossed the mark, by what it holds if it refills, else all that's been put in (6a); a loan's paid-off day, when what's owed reaches zero and stays there (9). None is stored (2a): deleting what earned one takes it away.
- **Engine:** `stickers()` gives each screen its own: the heads', the loans paid off this month, Fresh page! on the month's first day (7a), the workspace's first spend still recorded if it came this month (8), and On track. `stickersOn()` and `setStickers()` read and write the switch on the personal workspace's record, so each of the user's devices follows it.
- **Screens,** as agreed in "Agreed in step 3, part 8" and its continuation (`client/src/ui/stickers.ts`): On track or First entry by the Log's title, First entry also on its row; Fresh page! by Budget's month on the 1st and on a new workspace's empty Log; a head's sticker beside its name; Loan paid off on the loan's page and its row in Books; Settings' switch under Appearance. Each sits in the line beside what earned it, so it never covers text or a button, and is smaller on a screen under 380 px (11b). It presses on with a tilt the first time each device shows it in a place that month, with none under reduced motion (10a), and reads as "Sticker: On track" (12a).
- **Agreed while drawing (2026-12-20):** milestones go on the head's row, not the group's corner (6a); First entry on its row too (8b), and Loan paid off on Books' row too (9b).

**Verified (locally, in capped containers):**
- the typecheck of the app, and lint;
- 235 unit tests, 175 passing and 60 that need the server skipped: content rules version 13's switch, and each sticker's rule.

**Verified in CI,** on 138b342: lint; the engine tests, including stickers': each worked out from what's recorded (Came in under, On track and past the pace, First entry until its month ends, Fresh page! on the 1st, a loan paid off), and the switch reaching the user's other device both ways; and the browser tests in Chromium, Firefox and WebKit: First entry by the Log's title and on its row, and the switch in Settings turning them off. The first run's engine test expected no On track with nothing spent; nothing spent is within the pace, so the test was wrong.

**Not yet verified:** on a real phone, every screen above, the press-on motion and the narrow-screen size.

## The third review

An external review of `main` at `e44baff` (2026-12-20), read from the code. As for the second, three pull requests one after another: fixes, then efficiency, then structure; step 4's checklist after.

### Decisions

| Topic | Decision |
|---|---|
| Alerts' words (Q1a) | The sealed message carries what happened (the workspace, the record's type and ID, the action), not text. The recipient's device writes the words from its own copy |
| Decimal commas (Q2a) | Matching asks how amounts are written, with the file's likeliest picked, and remembers it with the columns (`columns.decimal`, rules version 14) |
| v1 (Q3a) | Changed in place again, since there's no real data: the alert format, and `replace-keys` gaining `keep`. Before real data, v1 is frozen and every change after it is a new version |
| Holdings' same-day order (Q4a) | The fold moves into `content.ts`, ordered by date then by the record's first accepted `create`, from rules version 14; older changes keep the kind order |
| Caps (Q5a) | 1,000 queued changes per member and workspace; 30 alerts a sender an hour. Imports queue nothing, so the first doesn't touch them |
| A planted certificate (Q6c) | `replace-keys` revokes every other certificate the old key signed; the user's other devices certify again under the new key once they unlock. Settings → Devices also lists certificates found in the logs that the server didn't list |
| Sign-in limit and usernames (Q7a) | The per-username limit counts wrong passwords only, and devices the account already has get past it (asked for after 7a). Sign-up already says a name is taken only after the slow hash, at 10 an hour per address |
| Import progress (Q8a) | "Importing… n of N" only while this device has rows queued or unsent; Undo is hidden meanwhile |

### Fixed here (the first pull request)

- **Data loss and money:**
  - sending stops after a pull that left the workspace stopped, or left the batch unsent, so the next batch's numbering isn't refused (A.12);
  - an import's transfer is checked before anything is saved, and its two halves are sent or dropped together (A.3);
  - your Home head and its shares are found by what they are, not by IDs made from your keys, so "Report lost" doesn't add a second Home head; a share deleted is written again (A.6, A.16);
  - a copy moved to a Home head in its own currency drops its second amount (A.19).
- **Import:** each row is read with its own account's decimals (A.13); decimal commas (A.14); pairing works for bank files (A.15); Undo waits until the rows are sent, and undoing numbers after what's queued (A.17); income rows get the same checks as the check step (A.20); a line with two cells isn't taken for a header (A.21); a "Total" line doesn't hide the dates' format (A.22); progress counts what's still to send (A.23).
- **Stickers:** turning them off before a main currency is set (A.1); the switch moves only once saved (A.2); "paid off" means one thing (C.3.4); old months' keys are cleared (C.4.12).
- **Home:** the ratio question names today's members (A.18).
- **Security:** alerts carry no text, are refused after two days and are limited per sender (A.7); the app lock's other settings need the password (A.8); a PIN try used up in another tab counts (A.9); the server's append needs `reauthed` said outright (A.5); the caps (A.10); releases picked per workspace, with a damaged one left an hour (B.1.1); "Report lost" revokes certificates a stolen key planted, and the device list shows them (B.1.2); the sign-in limit (B.1.3).
- **Rules version 14:** `columns.decimal`, the holdings' same-day order, and a leftover can't name an account marked owed (C.1.5).

### Efficiency (the third review's second pull request)

- **The Log's "went over" rows** (C.4.1): `headMonths` sorts each flow into its month once, instead of checking every flow against every month, and the Log reuses a head's last result as the next change's "before". One head with 1,000 spends over 3 years: about 39 s before, 0.6 s after, in a capped container; the months come out the same.
- **One budget per load** (C.4.2): `entities()` keeps its answer until the workspace's records or its outbox move (a counter bumped by every write, rollback and outbox change); `budget()` keeps its until any open workspace's do, so a screen, its question and its stickers share one, and two asking at once share the work. Stored fields decode without the canonical re-check, made when they arrived. Who added each spend, each account's currency and each head are looked up once per pass, not once per entry.
- **A pull reloads the screen once** (C.4.3), after its last page, not once per page.
- **Copies into your books** (C.4.4): lookups once per pass; a copy's id, which replays the entry's history and derives keys, only for a copy about to be made. The copies find your Home head by what it is, as the shares do since the first pull request (A.6).
- **Imports** (C.4.5, C.4.7, C.4.9): a change written is added to the kept unsent list, not read again with the rest; the "Needs a budget head" sheet loads once, drops a row given its head, and offers the same head for the other rows with the same note; duplicates and pairs are looked up by account and amount, in the same order a scan finds them.
- **The head check while applying** (C.4.6) scans for entries naming the head only when its answer matters, in the same order as before; the raw entities are kept between checks too.
- **The Log's unsent rows** (C.4.10) work out who you are once.
- **The server** (C.4.11): an append reads stored change IDs and each entity's first entry with one query each, and inserts its rows together.
- **Kept as it is:** C.4.8, an edit's round trips (answer 11a, 2026-12-20). The sheet closes once the edit reaches the server, so a refusal shows in it; sending before reading would skip what the read makes sure of first (the role, a due rotation, whether the copy is kept).

### Structure (the third review's third pull request)

Rules the screens and the engine each wrote their own way, and which disagreed, now come from one place:

- **Refusals carry a code** (C.1.1): a change this device won't write throws `Refused` with the rule's code. An import drops a row by its class, not its words; "already set by another earner" and "this invite was used" are read by code.
- **Two currencies, two amounts** (C.1.2, C.2.5): the rule is one `pair()` check, and the sheets ask `needsSecond` and `needsMain` from `content.ts`, so they ask for what the rules want.
- **A loan's next EMI** (C.1.3): the page splits it the way the EMI sheet does, on what's owed before the day it's paid; "not recorded yet" is worked out in one place.
- **A head's month** (C.1.4, C.3.2): the head form's "a month" comes from `months.ts`. Editing an unused ₹12,000 target with 12 months to go now says ₹1,000, which the month gets, not ₹917.
- **Months and targets** (C.3.5, C.3.6, C.2.4): an entry falls into a month by one rule, and a target's latest amount and month by one fold, for the rule and the question alike. Month arithmetic (`monthIndex`, `addMonths`, `monthEnd`), what a month got, and a head's rate to the main currency are each written once.
- **The ratio preview** (C.3.7) splits with `split()`, so its amounts add up.
- **Who did it** (C.3.8): one `byLine()`, which keeps the Username tag on a name the server supplied.
- **Shared constants** (C.3.9) sit in `limits.ts`, which imports nothing. An imported note is cut by code points, as the rule counts them, so an emoji near the limit is no longer refused.
- **Push alerts** (C.1.6): the push and the Notifications screen word "paid from your account" with one `paidFromText()`; the entry kinds that can name a member's account are one list.
- **No ratio** (C.2.11): your Home page said you had 100% of a household with no ratio, where the shares give it to the first member. It now says what the shares say.
- **Pinned** (C.1.7, C.1.8): the derived IDs of your Home head, the "Households" group and the shares are in protocol.md and a test, checked against a second BLAKE2b. Each preset role's scopes are in `rules-v1.json`, and both sides' tests compare them.

Copies and dead code removed: one deep equality (`wire.same`, C.2.2); the worker's list of calls safe to run twice gains the six reads it was missing, and `resumeImport` is `drain` (C.2.3); one list of a head's plan fields (C.2.7); the keyboard checks for a question without fetching it (C.2.9); one changed-fields diff, and the Log's filters and search read the same accounts and heads (C.2.12); a transfer's amount on each side, a month's day and an amount in the main currency each written once, and a loan sticker reads the entries once (C.2.13, C.3.1, C.3.4); the review's dead filters, alias, copied helpers and stale comments, and `NO_CONTEXT` now lives in the one test that used it (C.2.14, C.3.10).

- **Held out, 2026-12-20: each changes what an API or a screen offers, and is worth its own pull request:**
  - stickers worked out inside `budget()` (C.2.1): the second pull request already shares one budget between them, so only the three merge loops would go;
  - generic `add`/`edit`/`remove` engine calls with a per-type table (C.2.3): it renames every write call the page makes;
  - pure field builders for the sheets, and `amountOr()`/`textOr()` (C.2.8), and the budget screen's repeated panels and sheets (C.2.10): a rewrite of the sheets, best done with screenshots to compare;
  - `question()` split into loading and drawing (the rest of C.2.9).
- **Held out, 2026-12-20: a verdict could move, and content rules have no shared vectors:**
  - one field rule for `ratio` and `reshared`, and "only appended to" written once (C.2.6).
- **Held out, 2026-12-20: not a copy, or the copy is cheaper:**
  - the close sheet's holdings (C.3.10): it needs each head's amount, where `Context.holds` says only whether;
  - `loans.ts`' plan "left today" (C.3.10) counts today's EMI on purpose, as the amount it's compared with counts today's entries;
  - `readAmount` and `parseAmount` (C.3.10): a bank file's "1,234.50" and a typed amount follow different rules;
  - `holdings()` keys, `ID_FIELDS`' head case, the per-account sums, `{from, shares}` and `Workspace.record()` (C.2.13, C.3.10): each would touch every reader for a line or two;
  - the exports used only in their own file (C.2.14): harmless, and a test may want one later.

## Step 4: history, debts, recurring entries, reminders and cards

History and restoring, debts between members, recurring entries, reminders and credit cards' dates, in five pull requests, each merged before the next starts. Asked in two rounds on 2026-12-20.

### Decisions

| Topic | Decision |
|---|---|
| Pull requests | 1. History and restoring. 2. Debts between members. 3. Recurring entries. 4. Reminders. 5. Cards' dates and due-date reminders. History comes first, since debts and recurring entries show their history on it; reminders come after recurring entries, which most of them are about; cards come last, using reminders |
| History | On a record's own sheet or page: "History" beside who added it, opening each change in order, oldest first: who, when, and what it changed from and to ("Amount ₹340.00 → ₹430.00, by Partner, 3 Dec"). Names (accounts, budget heads, groups, people) as they were at that change. Entries, budget heads and groups; accounts too, to read only: renames, closing and reopening (asked 2026-12-20) |
| Restoring | A deleted entry, budget head or group comes back as itself, checked as anything new is, so its history reads as one: added, changed, deleted, restored. It's a new action, `restore`, in content rules version 15. It comes back as it was when deleted, and shows today's names. A budget head starts again empty: its money starts with the month after it's restored, not from when it was first added (asked 2026-12-20). Whoever may add that kind of record may restore it, with a connection. A delete's row in the Log opens the record's history, ending in Restore; rows for budget heads and groups do the same. A budget head whose group was deleted too brings its group back first. A refusal says what to do first: "Its account is closed. Reopen it in Books, then restore this spend." Someone else restoring your entry alerts you, as a change or a delete does. A household entry's copy and a long-term head's holdings come back with it. An entry from an undone import can't be restored, since its import is undone (asked 2026-12-20) |
| Debts | What one member pays for another, outside Home's budget: a haircut, concert tickets, money lent. Recorded in Home, where both see it; nobody's books change, and Home's spends keep counting as step 3's Home income check says, with no split. "Paid for someone" in Home's Add: who paid, who for (several at once, split evenly or by amounts, each part its own debt; the payer may be among them, and their own part is left out), the amount, in Home's main currency unless another is picked, the date and a note. Netted per pair and currency on Home's Books under "Between members", each debt and settling under it; All square when every pair is at zero; personal books don't show it. "Settle up" offers a transfer between accounts Home can use, or from an account of your own in Home's books, Home's own included; "Outside ironbank" only when none fits. Either stamps it Settled, and part-payments count. Spenders and earners record one between any two members and settle one they're part of; the member it names is alerted unless they made it (asked 2026-12-20) |
| Recurring entries | Spends, income and transfers; a loan's EMIs from "Repeats" on the EMI sheet, following its schedule, the split worked out on the day. Refunds and debts don't recur. A new rule posts by itself unless changed to wait for a yes. Every so many days, weeks, months or years from a first date; the 29th to 31st fall on a shorter month's last day, and a rule can say "last day of the month"; weekends stay, move earlier or later, per rule. It repeats until stopped; a loan's EMIs end with its schedule. "Repeats" on Add's sheets, and "Repeating" in More lists every rule with what's next. A change or stop applies from now on, or to this one only. An entry waiting for a yes stays atop the Log until confirmed or skipped, reminded once on its day. Any device that may add that kind of entry tops up every rule's queue when it syncs, signing as itself, with the rule's author inside (asked 2026-12-20) |
| Reminders | For entries waiting for a yes, and a heads-up the day before each that posts by itself; due dates for cards and EMIs on the day and 3 days before. At a time picked in Settings, 9:00 until changed. In Home, a rule's reminder goes to whoever set it up, while a member. Each kind can be turned off in Settings, for all your devices (asked 2026-12-20) |
| Cards | A statement day and a due day; the card's page shows the statement balance (what was owed at the statement day), the minimum due when typed from the statement, and when it's due. Paying it is a transfer. Its reminder: "Credit card is due in 3 days: ₹23,450.00, minimum ₹1,200.00", the minimum only when typed (asked 2026-12-20) |
| Screens | Drawn on 2026-12-20 and agreed the same day; each pull request adds its part to `design/mockups/` as "Agreed in step 4" |

### Changes to the plan

- **Restoring is its own action,** not a `create` again with the same ID, which round 1 first chose: a `create` for a record that exists is accepted and ignored, which recurring occurrences and copies rely on, so a create couldn't also mean "bring it back" (asked 2026-12-20).
- **Reminders at a time you pick,** instead of round 1's fixed 9:00.
- **Settling from your own account,** not only accounts members let Home use (round 2).

### PR 1: history and restoring (as built)

- **Content rules version 15** (`client/src/content.ts`, `client/src/rules.ts`, `server/workspaces/projection.py`, protocol.md): a new action, `restore`, with no fields, for transfers, income, spends, refunds, EMIs, budget heads and groups. The record must be deleted, and its fields as last changed pass the type's create checks as they stand then (`not_restorable`, `not_deleted`, and the create checks' own codes). Both the device and the server take `restore` as an action and check it against the role's create scope, so roles gain no scope; the rule vectors pin a spender restoring a spend, refused for income, and an unknown action.
- **Server:** a new alert, `entry-restored`, to whoever added the entry when someone else restores it, as `entry-changed` and `entry-deleted` are sent.
- **Engine:** `history(workspace, type, id)`, each accepted change from the log, oldest first, without the ignored creates: who, when, and each field changed from and to, in words, with names as they were at that change; and the record as a restore would bring it back, with today's names. `restore(workspace, type, id)`, which restores a deleted group first for a budget head, and gives a head's restore the first day of next month. The Log's rows say "restored by", and a restored entry stops being shown as deleted.
- **Screens,** as in "Agreed in step 4, part 1": History on its own screen; "History" beside who added it on the entry sheets, on a budget head's page and on the group sheet, and "Account history" at the foot of an account's page; a delete's Log row opens the history, and says "Restore" to whoever may; Restore with what it brings back, and a refusal's words.
- **Found while building:**
  - **The sheet's line is who added it and History,** without "Changed twice since" as drawn: a sheet holds what the Log opened it with, which doesn't count changes.
  - **A restored budget head starts again from next month,** as drawn (asked 2026-12-20). A head's first month is fixed when it's added, so its restore carries a new first day, the one change that may carry a field. A target whose month comes before then can't be restored, as a new target couldn't be added.

**Verified (locally, in capped containers):** the typecheck of the app; lint; 185 unit tests, among them restoring's rules, a head's new first day included; the server's 75 tests, among them the new alert, and both sides against the rule vectors (17 scenarios, 193 entries). The engine and browser tests need the server, so they run in CI.

### PR 2: debts between members (as built)

Asked in its checklist on 2026-12-20; every recommendation taken. A member who leaves keeps their own name on their debts (answer 7, with that note).

- **Content rules version 16** (`client/src/content.ts`, protocol.md): two new types, `debt` (one record per person's part, sharing a `batch` when recorded together) and `settle` (with the transfer it names, if any). The content rules now see a change's author, so a settling is made only by one of its two people or an earner, and a debt or settling is changed or deleted only by its people, whoever recorded it, or an earner; anyone who may add a debt records one between any two current members. A transfer a settling names can't be deleted, nor its money or accounts changed, until the settling is. Debts and settlings can be restored. The spender preset gains `debt` and `settle`, on the server and devices alike, and the rule vectors pin it.
- **Netting** (`client/src/debts.ts`): per pair and currency, oldest first (date, then log order), each debt or settling first clearing what the other person still owes; a debt nothing is left of is Settled, part of one stays open; All square once there's been a debt and every pair is at zero. An even split gives the extra smallest units to the first people named.
- **Engine:** `addDebt` (a split as its parts, the payer's own part left out), `editDebt`, `deleteDebt`, `settleUp` (the transfer first, then the settling; the transfer is taken back if the settling is refused), `deleteSettle` and `debts`. Both people a debt or settling names are alerted, sealed by the writing device; the Log folds a batch into one row; History names a debt's people.
- **Screens,** as in "Agreed in step 4, part 2": Paid for someone in Home's Add (amount and currency, Paid by, For, Evenly or By amounts, the split before saving); Between members on Home's Books, each pair's line with Settle up and its debts and settlings under it, the Settled stamp and the All square sticker; Settle up, by transfer (one side always one of Home's own accounts, in the debt's currency) or outside ironbank, with a part-payment said as such; a debt's sheet (change, delete, History) and a settling's (delete, History); the Log's rows and its Debts filter; the notification.
- **Found while building:**
  - **All square** shows as each pair's "are square" line and the Settled stamps on its debts, rather than the drawing's cards per month.
  - **The notification's second line** is "In Home." rather than the debt's note and day, as for other alerts.
  - **Settle up's accounts** are only those in the debt's currency, since a settling moves exactly what its transfer moved; with fewer than two, it's outside ironbank only.
  - **Deleting a settling** leaves its transfer, since the money did move; its sheet says to delete the transfer too if it didn't.

**Verified (locally, in capped containers):** the typecheck of the app; lint; 194 unit tests, among them the new rules, the netting and the alerts' words; the server's 104 tests and both sides against the rule vectors (17 scenarios, 195 entries). The engine and browser tests need the server, so they run in CI.

### PR 3: recurring entries (as built)

Asked in its checklist on 2026-12-21. Answers 2a, 3a, 4a, 5a, 6a, 9a and 10a as recommended. Answer 1 was "a + b, use a pointer for history": a rule's entry and how often are fixed, and a change from now on ends the rule and starts another that points back to it, so History and Repeating read them as one. Answer 7b: an EMI rule always asks first, and its split is worked out by whoever records it. Answer 8b: a date that can't post stops its rule until someone starts it again.

- **Content rules version 17** (`client/src/content.ts`, protocol.md): a new `rule` type, and `due` for a rule that asks first. An entry a rule makes carries `rule` and `rule_due`, under an ID derived from both, and counts only if its rule, as it stands when it lands, still makes that date with exactly those fields; a stale queued copy released after a change or a stop counts for nothing, on every device. One-offs (`once`) skip a date or change its amounts, day or note. The control rules let `rule` and `due` through for anyone whose role may add an entry a rule can make, on the server and devices alike, pinned by the rule vectors; the content rules check the kind.
- **Dates** (`client/src/repeat.ts`): every so many days, weeks, months or years from the first date; the 29th to 31st on a shorter month's last day, or always the last day; weekends kept or moved to the Friday before or the Monday after; 00:05 on the day in the rule's time zone.
- **Engine:** `addRule` (the entry being added is the rule's first), `changeRule` (from a date on), `ruleOnce`, `stopRule`, `deleteRule`, `confirmDue`, `skipDue`, `repeating`, `rulePage` and `waitingDues`. On every sync, any device whose member may add that kind queues the next 60 days on the server, withdraws copies written before the rule's last change (its own, or any if an earner), and queues them again; alerts a queued entry owes a member are sealed with it and sent on its day. A date gone by with nothing posted is written then if it still can be, or else stops the rule with the date and the reason.
- **Screens,** as in "Agreed in step 4, part 3": Repeats on Add spend, income and transfer (every, the last day, weekends, ask me first) and on the EMI sheet; Repeating in More, each rule with its next date; a rule's page with what's coming (change or skip each), what it already made, Change from now on, Stop, Start again and Delete, and its History; what waits for a yes at the top of the Log, with Confirm, Change first and Skip, an EMI opening its sheet; the Log's rows for entries a rule made ("repeating: Rent. Posted by itself", or "Confirmed by Partner") and for the rule's own changes.
- **Found while building:**
  - **Repeats sits inline on Add,** under When, rather than in a sheet of its own as drawn, so the entry and how it repeats save together.
  - **A rule backdated** catches up: the dates between its first and today are written when it's saved.
  - **A one-off or a change from now on** of an entry in two currencies changes its note or day only; a new amount needs both, so it's added again.
  - **Whoever set up a rule that stops** sees it on the rule's page, in Repeating and in the Log, rather than in "Changes that didn't count", which lists only a device's own refused changes.
  - **Queued alerts** count against the server's 30 an hour per sender; past that, the member learns of it from their copy, as with any alert that can't be sent.
  - **The test server runs no scheduler,** so the engine test checks what's queued and the catch-up path rather than a release; the release worker has its own server tests.

**Verified (locally, in capped containers):** the typecheck of the app; lint; 198 unit tests, among them the new rules, occurrences against their rules and the dates; the server's 104 tests and both sides against the rule vectors (17 scenarios, 198 entries). The engine and browser tests need the server, so they run in CI.

### PR 4: reminders (as built)

Asked in its checklist on 2026-12-21. Answers 1a, 3a, 4a, 5a, 6a and 8a as recommended. 2b: reminders go 60 days ahead, as recurring entries are queued, and the server's hourly limit no longer applies to reminders you send yourself. 7b: a reminder whose time has passed when it's written is sent at once. 9b: the card reminder, switch included, comes entirely with PR 5.

- **Content rules version 18** (`client/src/content.ts`, protocol.md): `remind_at` and `remind_off` on your personal workspace's record, so your time and switches reach every device you have and nobody else.
- **Server:** a reminder you send yourself skips the 30-an-hour limit; at most 2,000 may wait unsent per member instead (`too_many_reminders`).
- **Engine:** on every sync, for each workspace, the reminders you should get in the next 60 days: waiting for you (a rule that asks first, on its day), the day before (one that posts by itself; in a household only for rules you set up), and EMIs due (a loan with a schedule that no repeating EMI pays, 3 days before and on the day; in a household only for earners). Each is sealed to yourself under an ID derived from what it's about, so it's sent once, again only if its time moves, and withdrawn when it's no longer due. A local table keeps what was sent. The device that opens one writes its words from its own copy as things stand then, and one whose time has come goes into Notifications, opening the Log, the rule's page or the loan's page.
- **Screens,** as in "Agreed in step 4, part 4": Settings gains Reminders, with the time and a switch each for Waiting for you, The day before and EMIs due; the notification's words.
- **Found while building:**
  - **A reminder goes into Notifications** when its time has come and the app syncs, as well as when the push is opened, so it's there even with notifications off on that device.
  - **The service worker**, with no ironbank tab open, still shows the general line, as for any sealed alert: only an open tab holds the keys to write the words.

**Verified (locally, in capped containers):** the typecheck of the app; lint; 199 unit tests, among them the new settings fields; the server's 111 tests, among them reminders to yourself by count. The engine and browser tests need the server, so they run in CI.

### PR 5: cards' dates (as built)

Asked in its checklist on 2026-12-21. Answers 1a, 3a, 4a, 6a and 7a as recommended. 2b: a record of its own for each statement, its minimum typed into it, and the card's page lists the earlier ones. 5b: in a household, a card's reminders go to every member who may record transfers.

- **Content rules version 19** (`client/src/content.ts`, protocol.md): `statement_day` and `due_day` on a card, both or neither; the `statement` record, one per card and statement date under an ID derived from both, holding the minimum due (0 for none); `card` among the reminder kinds. The control rules let whoever may record transfers write a statement (5b), in `client/src/rules.ts` and the server's projection, with two new vectors.
- **Dates** (`client/src/card.ts`): a day a month lacks is its last day; a statement is due on the first due day after it (1a), so "statement 15th, due 5th" is next month's and "statement 1st, due 20th" the same month's.
- **Engine:** each card's latest statement, worked out from the log: what it owed (the balance at the end of its day), what's been paid in since (transfers into it), what's left (3a), its minimum, when it's due, the next statement, and up to 11 earlier ones (2b). The card reminders join PR 4's: 3 days before and on the due day, while any of the statement is left (4a); in Home to whoever may record transfers (5b). One that arrives after paying says "Credit card: paid".
- **Screens,** as in "Agreed in step 4, part 5": the two days on adding or editing a card, with a line saying where they come from; the card's page (the statement, minimum due, due date, what's been paid and what's left, Pay it, the minimum's sheet, earlier statements); "Due 5 Jan" in Books (7a); "Cards due" in Settings.
- **Differs from the drawing:** the due day isn't always in the next month (1a), and the page also shows what's been paid and what's left (3a) and earlier statements (2b).
- **Found while building:**
  - **The days can change but not be cleared** once set, since an update can't remove a field; the sheet offers no "None" then.
  - **"Pay it" fills in what's left in the card's currency;** paying from an account in another currency asks both amounts, as any transfer does.
  - **A payment dated on the statement day counts in that statement,** as a bank's statement includes that day: the statement then owes less, rather than showing it as paid since.

**Verified (locally, in capped containers):** the typecheck; lint; 205 unit tests, among them the dates and the new rules; the regenerated rule vectors (200 entries) on both sides; the server's workspace tests (75); the cards and reminders engine tests against a real server. The browser test runs in CI.

## Step 5: budget models

Drafts and the budget's copies, merging and splitting budget heads, the projection and what-if, and the month's day, in four pull requests, each merged before the next starts. Asked in two rounds on 2026-12-22.

### Decisions

| Topic | Decision |
|---|---|
| Pull requests | 1. Drafts: the budget's copies, comparing and making live, with amounts, shares, targets, Home's ratio and expected income. 2. Merging, splitting, pausing and closing. 3. The projection and what-if. 4. The month's day. |
| Drafts | Every change to the budget's money goes through a draft: amounts, shares, targets, Home's ratio and expected income (1b, 3b). Adding a budget head, and its name, group and colour, stay immediate; a head nothing names yet can still be changed or deleted at once (17a). Drafts are kept in the workspace, for earners; spenders don't see them (4a). |
| Copies | Making a draft live saves a whole copy of the budget from its month, a model; the months before keep theirs (2b). |
| A draft's screen | The whole budget by group, every head, changed ones with the old amount struck out; the check at the top (expected income, what heads get, what's left), following each change; "Changes only" is a switch, off at first (asked for in round 2). A reason per draft and a note per head (10a). |
| Plan next month | Always on the Budget, "Plan January", and `P` (11b). |
| Comparing | Against what's live, or another draft (12a): a table on a laptop, one column on a phone, like the draft (5a, round 2). |
| Making live | An earner, online, with a confirm, for a month that hasn't started; a draft another was made live ahead of has fallen behind and is brought up to date first, its own changes kept (13a; 2a in the checklist). A row in the Log for everyone, and the other earners are told (2a, round 2). |
| Home's ratio and targets | When someone joins or leaves, Home's ratio goes into a draft, and so does a target's answer (18b). A target's answer counts from next month; the month it was asked gets nothing (1b, round 2). Earners are still asked on opening the workspace; the answer starts next month's draft, or joins it, and the question stops (1a in the checklist). |
| Merging and closing (PR 2) | A head that stops keeps its entries and its page (5a, 6a); pausing keeps what it has (7a); closing needs it at zero (8b); a head's type and currency never change: close it and add another (9b). |
| Projection (PR 3) | Twelve months ahead, live and a draft side by side (14a); what-if: up to three scenarios, kept with the drafts, one made into a draft (15a). |
| The month's day (PR 4) | It can change from a month, a rule (the last working day: pay that day starts the next budget month) can replace it (3a, round 2), and an earner can start next month up to 7 days early, only from the Budget's menu (16a; 4b, round 2). |
| Screens | Drawn on 2026-12-22 and agreed the same day; each pull request adds its part to `design/mockups/` as "Agreed in step 5" |

### PR 1: drafts and the budget's copies (as built)

Asked in its checklist on 2026-12-22. Answers 1a, 2a, 3a and 4a, all as recommended.

- **Content rules version 20** (`client/src/content.ts`, `client/src/rules.ts`, `server/workspaces/projection.py`, protocol.md): three new types. `draft`: its month (a month's first day), reason, the model it was planned from, and expected income or Home's ratio when it changes them; deleted only while not live. `draft_head`: what a draft plans for one budget head, under an ID derived from the draft and the head, so two earners changing different heads don't overwrite each other. `model`: a draft made live, the whole budget from its month, never changed or deleted. All three for whoever may update budget heads. A used head's name may change (4a).
- **Reading a month** (`client/src/models.ts`, `client/src/months.ts`): a month reads the latest model from on or before its start; before the first, the heads' and workspace's own fields, so nothing already recorded is rewritten. A model's ratio, own shares and expected income join the existing lists from its month; a target's answer in a model counts from its month and lets a head waiting since then go on.
- **Engine:** drafts (start, change, compare with live or another draft, bring up to date, make live, delete), each head's "From January" marker, the target's and ratio's questions answered into next month's draft, the Log's row and the other earners' alert and notification.
- **Screens,** as in "Agreed in step 5, part 1": Plan January and Drafts on the Budget; the drafts list; a draft with every head; a head's sheet in a draft (its amount or target and month, its own shares in Home, a note, As live); expected income and Home's ratio in a draft; comparing; the make-live confirm; "From January" on the Budget and the head's page; Rename and "Change its amount in a draft" on a used head's page; the Log's "Budget changes" filter.
- **Differs from the drawing:** a draft that's fallen behind offers only "Bring it up to date" (2a); its own changes stay, read against the newer model.
- **Found while building:**
  - **The first expected income and the first ratio are still set directly,** as adding a head is: there's nothing live to change yet. Every change after goes through a draft.
  - **A later model holds from its month.** A draft made live for January while February already has a model changes January only; the draft says so.
  - **A field can't be removed once set,** so a head put back "As live" in a draft is written with the live values, and a target's answer with an empty one.

**Verified (locally, in capped containers):** the typecheck; lint; 205 unit tests; the regenerated rule vectors (202 entries); the drafts, target, Home and budget heads engine tests against a server. The browser test runs in CI: this machine's Playwright image is older than main's.

### PR 2: merging, splitting, pausing and closing (as built)

Asked in its checklist on 2026-12-22. Answers 1a, 2a, 3a and 6a as recommended. 4: on resuming a paused target, the earner chooses between keeping its month and moving it later by the months it was paused. 5: both: a head must be at zero for the draft to be made live, and is checked again on its month's first day; if it isn't at zero then, it stays open and the draft's Log row says so.

- **Content rules version 21** (`client/src/content.ts`, protocol.md): a draft's or model's head may say `stop` (merge into one head, split among heads by parts of 10,000, or close; {} for none in a draft) and `paused`. The heads a stop names must be live, not Home heads, not itself, and in its currency.
- **Months** (`client/src/months.ts`, `client/src/engine.ts`, `allMonths`): a head that stops has no months from its model's month. What it had at the end of the month before carries into the heads that took over, by their parts, the last getting what rounding leaves (1a). Its entries dated from then count in the first of them (3a); a closed head's go to "needs a head", as an imported spend without one does. A paused head gets nothing; a target resumed with its month kept spreads what's still to save over the months left, as before. Books' sum, Home's shares and long-term money stop counting a stopped head.
- **Splitting** adds the new heads at once, in the head's group and currency (its own shares and its rupee rate too), each with its amount from the draft's month (17a); "All to the first" gives the first all that's left, the others none (2a).
- **Screens,** as in "Agreed in step 5, part 2": a head's sheet in a draft offers Merge into…, Split…, Pause or Resume, and Close; their sheets; the draft, comparing and the confirm word each ("Merges into Groceries"); the Budget lists stopped heads under Stopped; a head's page says where it went, the head taking over says what came in, and its entries from the stopped head say "(was Vegetables)".
- **Differs from the drawing:** splitting what's left is all to the first or by %, not by amounts (2a).
- **Found while building:**
  - **New heads from a split stay if the draft is deleted;** nothing names them yet, so they can be deleted from their pages.
  - **A head can't merge into one that's stopping** in the same draft or earlier; making the draft live says which.

**Verified (locally, in capped containers):** the typecheck; lint; 206 unit tests, among them the new stop rules; the rule vectors (unchanged); 17 engine tests touching the budget, the new one among them; the drafts and merging browser tests in Chromium.

### PR 3: the projection and what-if (as built)

Asked in its checklist on 2026-12-22; answered 1a to 8a, as recommended.

- **Content rules version 22** (`client/src/content.ts`, protocol.md): a `scenario` record for earners, like a draft. It has a name, an income in the main currency and its places. Each place is a head, group or account, with an amount, a part of the income in 10,000ths, or the rest. A place appears once, the rest at most once, and each must be live and not a Home head. Changed or deleted freely; never in the Log.
- **The projection** (`projection()` in `client/src/engine.ts`): twelve months from a draft's month, live beside the draft as if it were made live; or from this month, live alone, from the Budget, for everyone (1a, 2a). Months are worked out ahead with the models applied, merges and the rest included; from next month a monthly head spends what it gets, and long-term heads save (14a). Each month has expected income, what heads get and what's left; in a household, what heads get only. Each head's balance at a month's end, for "Show a head" (3a). Each target's month it's reached is looked for up to ten years ahead, or when it falls short or stops.
- **What-if** (`scenarios()`, `newScenario()`, `saveScenario()`, `deleteScenario()`, `draftFromScenario()`): "Now" first, from this month's expected income and what each head and group gets (5a); a new scenario is a copy of it, one place per group. Three at most. A place's amount is as given, a part of the income, or what's left after the others (6a). Everything is in the main currency, a head in another currency at its rate (8a).
- **Making a draft from one** (7a): next month's draft, named as the scenario, with its income as the draft's expected income. A group's amount divides among its heads as they get now, unless a head is named on its own. Long-term heads get their amount a year, or every few years.
- **Screens,** as in "Agreed in step 5, part 3": "The next 12 months" from the Budget and from a draft (a table on a laptop; a month per row on a phone, its heads on a tap: 4a); targets below; What-if from Drafts, with Edit, Make a draft from each, and Add a scenario.
- **Found while building:**
  - **A target named in a scenario isn't carried either,** as an account isn't: a target saves by its amount and month, not an amount a month. The draft says which places weren't carried, once, when it's made, rather than in its reason (60 characters).
  - **The what-if table on a phone** scrolls sideways, as the laptop's (not asked; only drawn on a laptop).

**Verified (locally, in capped containers):** the typecheck; lint; 207 unit tests, among them the scenario rules; the rule vectors (two new entries: a spender can't keep a what-if, an earner can); the server's workspace, accounts and push tests; 18 engine tests touching the budget, the new one among them; the drafts, merging and what-if browser tests in Chromium.

### PR 4: the month's day (as built)

Asked in its checklist on 2026-12-22. Answers 1a, 2a, 3a and 5a as recommended. 4b: an early start can be undone on the same day, if nothing's been spent from the new month yet. 6b: drafts and targets keep their dates; a draft whose date no longer starts a month must be moved before it's made live.

- **Content rules version 23** (`client/src/content.ts`, protocol.md): the workspace's record gains `days`, the day from a month on (a day of the month, or the last working day), and `early`, months started early. Each month must start after the one before, and an early start comes up to 7 days before its month's planned start.
- **Months** (`client/src/months.ts`): the one day became a schedule. `monthStart`, `nextStart`, `monthName`, `namedStart` and `dayOf` take it in place of the number, and everything else counts as before. Months keep their names: with the last working day, February starts on Fri 29 Jan. The month before a change runs short or long to meet it, and monthly heads get their whole amount in it (2a).
- **Changing the day** (`setDay`): earners, from a month that hasn't started, on its own sheet rather than in a draft (1a). It shows in the Log for everyone, and the other earners are told. A change planned from that month or later gives way to the new one.
- **Starting early and undoing** (`startEarly`, `undoEarly`): up to 7 days before the next month's planned start, for that month only; its money is given then. It can be undone on the same day, if nothing's been spent since (4b). The other earners are told of both.
- **Drafts and targets** (6b): a draft whose date no longer starts a month says so, with "Move it to …", and can't be made live until moved. A target's month is still the month its date names.
- **Households** (5a): a household's day and early starts are its own; each member's Home head follows their own books' day, as before.
- **Screens,** as in "Agreed in step 5, part 4": a More button on the Budget, beside Plan January, holds Month's day, Start February early (in the last 7 days only), Undo it (the same day), The next 12 months, Drafts and What-if (3a). The Month's day sheet previews where the next two months start, and how the month before runs.
- **Found while building:**
  - **A live budget model keeps its month:** the day can't change from a month at or before one, since its month would move. The sheet says which model, and to change from a month after it.
  - **A month started early takes its model with it:** a model counts from its month's first day as it is now, so March's model counts from an early start on 22 Feb.
  - **The first day's sheet no longer says it can't change:** it says an earner can change it later, from the Budget's More.

**Verified (locally, in capped containers):** the typecheck; lint; 210 unit tests, among them the schedule (the last working day over a year, a short month, a long one, an early start) and its rules; the rule vectors (unchanged); the server's workspace, accounts and push tests; 21 engine tests touching the budget, the new one among them, and the other earner told in the drafts one; the month's day, drafts, merging and what-if browser tests in Chromium.

## Step 6: views, analysis, exports and the SQL console

Analytics and its views, tags and pivots with saved views, exports and the monthly reminder, the SQL console, and the command palette, in five pull requests, each merged before the next starts. Asked in two rounds on 2026-12-22.

### Decisions

| Topic | Decision |
|---|---|
| Pull requests | 1. Analytics: the wide view, over and under, and trends. 2. Tags, custom pivots and saved views. 3. Exports and the monthly reminder. 4. The SQL console. 5. The command palette (1a). |
| Analytics | A tab of its own, between Budget and Books, on a phone and a laptop (2a; 1a, round 2); the number keys follow the tabs: Log 1, Budget 2, Analytics 3, Books 4, Members 5 (8a in PR 1's checklist). |
| The wide view | Budget heads by group down the side, months across, one figure per cell (spent, with a switch for got or left); each month's total and over or under at the foot; one month at a time on a phone (3b). A cell opens the head's month, with "Open in the Log" (17a). |
| Ranges | Last 12 months (the default), This year, Last year, Last 6 months, or picked months; a saved view keeps a preset, so it moves on with time (2b, 7a, round 2). |
| Over and under | Monthly heads: what they got less what they spent; long-term heads beside it, saved against their plan; a year adds its months (4a). Got is only what the month gave, not what was carried (3a, round 2). |
| Trends | A head's or group's spends month by month, with what it got as a second line; small ones side by side (5a). |
| Pivots and saved views | Rows, columns and a figure picked; kept as a saved view (6a). The maker picks who sees one (only them, everyone, by role, or named members); any earner can change or delete a shared one (8, 18b). |
| Currencies | By currency at first; "In your main currency" adds up with each entry's main-currency amount, leaving out and counting those without one (7a). |
| Tags | Several on each spend, refund, transfer and income, typed freely and suggested (9b); pivots gain "Came in" and "Moved" so their tags count (4a, round 2). |
| Exports | CSV, JSON and a copy of the device's database, made on the device (10a), by everyone, of what they can see; a chart as SVG with its numbers as CSV (11a). From the workspace's settings, and Export on any view (5a, round 2). |
| The reminder | On each workspace's month's first day, to its earners; snoozed to a time picked, or "Don't remind me again", per person and workspace, turned back on in its settings (12a, 20a). Automated exports keep their settings for a later version (13b). |
| The SQL console | A read-only copy in plain tables, made when the console opens and only in memory, gone when you leave it (14a; 6a, 8a, round 2); a query kept as a saved view (15a); someone without the console sees its result (19a) and, since PR 4's 11a, its SQL, read-only. Laid out as Metabase's (PR 4). |
| The command palette | `⌘K`: actions, places, views and saved views; on a phone, a search button (16a). Entries through searching the Log, recent choices by ID, and a sidebar row (PR 5). |
| Screens | Drawn on 2026-12-22 and agreed the same day; each pull request adds its part to `design/mockups/` as "Agreed in step 6" |

### PR 1: Analytics, the wide view, over and under, and trends (as built)

Asked in its checklist on 2026-12-22; answered 1a to 8a, as recommended.

- **No new content rules** (the version stays 23): nothing is stored. The range and the currency are kept in the page's address (`?range=`, `?in=`), so a link or Back keeps them.
- **Sums** (`client/src/analytics.ts`): ranges (the presets, or "YYYY-MM..YYYY-MM", ten years at most), each month's totals and over or under, and a long-term head over a range.
- **Engine** (`analytics()`, `headMonth()` in `client/src/engine.ts`): each head's months in the range, as the Budget already works them out, models applied. Got is what the month gave plus moves in less moves out, never what was carried (1a). Spent is spends less refunds (2a), and for your share of Home, what you handed over (3a). A long-term head's plan is its amount a month as its model had it, so a paused month counts as behind (4a). In the main currency, got is at the head's own rate (5a), and spends at their own main-currency amount. A head shows only for the months it existed, a stopped one marked with its month (6a). `headMonth` gives a cell's figures and the entries counted in it.
- **Screens** (`client/src/ui/screens/analytics.ts`), as in "Agreed in step 6, part 1": the Analytics tab, with a line chart icon, and its list; the wide view (a table on a laptop, a month at a time on a phone); a cell's sheet with "Open in the Log"; over and under, by month or by year, with long-term heads below; trends, small ones per group on one scale, and each one's chart drawn as the loan's is, with arrow keys and "Show the numbers"; the range chips with Pick months…, and the currency chips when there's more than one.
- **The Log** gains a Month filter, by budget month; "Open in the Log" sets it and the budget head (7a). A link in the app now keeps its `?` part.
- **Differs from the drawing:**
  - **Long-term heads have their own table** under over and under (got, spent, holds at the end, against plan), not a column (4a).
  - **The Analytics list has only the three views** until saved views come in PR 2.
- **Found while building:**
  - **A spend has a main-currency amount only when its account is in the main currency.** Spends don't record one of their own (only income does), so a dollar spend from a dollar account is left out of "In ₹, added up", and counted.
  - **The range starts at the first month anything had,** so "Last 12 months" in a new workspace isn't eleven empty columns.
  - **The wide table opens scrolled to its latest month.**

**Verified (locally, in capped containers):** the typecheck; lint; 214 unit tests, among them ranges, totals in a currency and added up, and a long-term head behind its plan; 10 engine tests touching the budget, the new one among them (a move, a refund, a model from January, a dollar head added up in rupees, a month's entries); the Analytics, month's day and import browser tests in Chromium, and the two that press Members' number key.

### PR 2: tags, custom pivots and saved views (as built)

Asked in its checklist on 2026-12-23: 1a, 2b, 3b, 4b, 5b, 6 (both), 7b, 8a, 9b, 10a, 11c; follow-ups 12b, 13a, 14a, 15b (filled from the head's amount when the head is in the main currency, and must match), 16a, 17b.

- **Content rules version 24** (`client/src/content.ts`, protocol.md; the server takes it): `tags` on spends, refunds, transfers and income, lower-case words joined by hyphens, 50 characters and 30 an entry (1a, 12b); a spend's or refund's `amount_main` from an account not in the main currency, equal to its head's amount when the head is in it (11c, 15b), and a transfer's when neither side is (16a); a `tags` column in an import's columns (14a); and `view`, a saved view kept in the workspace it's about with who sees it (2b, 8, 18b). Spender's preset gains `view:create`, `view:update` and `view:delete` (3b), on the server and every device; viewers can't save views (17b).
- **Engine** (`client/src/engine.ts`): `tags()`, `tagEntries()` and `retag()`, which renames or removes a tag on each entry you may change, merging with one already there; the rest keep it (9b). `pivot()`, from the same months and entries as part 1 (pure sums in `client/src/analytics.ts`): rows by group, budget head, account, who recorded it, whose account, or tag (13a); columns by month, quarter, year or none; spent, got, left, over or under, how many, came in or moved. An entry under two rows counts under each and once in the totals. Got, left and over or under are the budget head's months, so they're blank for other rows (7b) and filtered only by group and head. `views()`, `saveView()` and `deleteView()`. A spend from an account not in the main currency, on a head that is, has its main-currency amount filled from its head's amount.
- **Screens:** tags on the spend, refund, transfer and income sheets, typed or suggested, each opening its page (`client/src/ui/tags.ts`); the main-currency amount asked on spends, refunds and transfers that need one. The Log's Tag filter, its filters kept in the address, and tags under each row (8a). The pivot (`/analytics/pivot`), the Tags list and a tag's page with Rename and "Remove from every entry" (`client/src/ui/screens/pivot.ts`). Save view on the Log, the wide view, over and under, trends and pivots, each keeping its range, currency and switch in the address (4b; `client/src/ui/views.ts`); a saved view's bar with Save changes, "Name and who sees it", and "Copy as mine"; saved views in Analytics' list only, yours then those shared with you (5b). An import's Tags column, split at ";" or ",", and "Tag every row with" (14a).
- **Differs from the drawing:**
  - **Filters sit in a Filters fold** under the range, not as fields beside the rows.
  - **Export isn't on the pivot yet:** it comes with part 3.
- **Found while building:**
  - **Imports aren't asked for main-currency amounts.** A bank's file has none, so an import's spends and transfers, and an imported spend given its first head, are saved without one and left out of main-currency sums, counted, as entries from before version 24 are. Changing one's account, head or amounts asks for it.
  - **Tagging an entry from before version 24 asks nothing more:** its main-currency amount is asked only when its account, head or amounts change.
  - **A tag that's still typed is saved too,** so leaving the field doesn't lose it.

**Verified (locally, in capped containers):** the typecheck; lint; 223 unit tests, among them the version 24 rules (tags, main-currency amounts, views and who changes them), tags typed, quarters, and a pivot's totals; the server's workspace, accounts and push tests; 8 engine tests, the new one among them (two tags counted once, rupees filled from a head, renaming and merging tags, a view saved, changed and deleted) and part 1's; the new browser test (a spend tagged, the Log filtered by tag, a pivot saved for everyone, opened and copied by a spender), and the Analytics, import, income, budget heads and repeating ones, in Chromium.

### PR 3: exports and the monthly reminder (as built)

Asked in its checklist on 2026-12-23: 1a, 2a, 3b, 4b, 5 (a and c: recorded in the workspace, where any earner's export ends the month's reminder for every earner, and in your own list across workspaces), 6a, 7a, 8a, 9b, 10b, 11 (a and b, kept apart: the workspace's settings, set by earners, and your own for it), 12a.

- **Content rules version 25** (`client/src/content.ts`, protocol.md; the server takes it): an `export` record (kind, day, who), which everyone may write, viewers too (5a); on your personal record, your exports, each workspace's snooze or "off", and your automated exports' settings (5c, 7a, 11b); the workspace's `auto_export` (11a); `export` among the reminder kinds you can turn off (8a). Every preset gains `export:create`, on the server and every device; the rule vectors have a viewer recording an export and refused deleting it.
- **The files** (`client/src/exports.ts`, pure): CSV with a byte-order mark, amounts as decimals; a zip that only stores, with CRC-32 (2a); file names `ironbank-<name>-<day>.<ext>` (12a); the database's plain tables (1a).
- **Engine:** `exportData()` makes the zip (entries, accounts, budget heads, months, and `import.csv` in Import's template columns, 3b), the JSON (every live record, and the history of accepted changes, 4b) or a database made in memory (accounts, entries, entry tags, groups, budget heads, months, members; no keys, no history), then records it. `viewExport()` names a view's CSV. `exportStatus()`, `setExportRemind()` and `setAutoExport()`. The reminder: a new kind, on each month's first day at your time, to earners (you, in your personal workspace), unless done, off for that workspace, or off in Settings; a snooze sends it at its time, within that month (7a, 8a). Backed up: an export this month.
- **Screens** (`client/src/ui/screens/backups.ts`): Settings gains Export and Backups for the workspace; Export lists the three kinds, with this month's reminder (Snooze a week, Snooze until…, Don't remind me again) while it's due; Backups has the reminder, the last export and by whom, and automated exports, the workspace's and yours, marked "Not yet". Settings' Reminders gains "Export reminder". Every view's bar gains Export (CSV of what's shown), a "…" on a phone (9b); a trend adds its picture as SVG. Backed up shows on Export, Backups and by the Log's title (10b).
- **Differs from the drawing:**
  - **The reminder's choices are on the Export page,** where the reminder opens, not in a sheet over Notifications.
- **Found while building:**
  - **Import didn't take its own template with a Tags column** (since #59): it now does, so `import.csv` goes back in through Import.
  - **A cell a spreadsheet would run as a formula** (starting `=`, `+`, `-` or `@`, not a number) gets a leading `'`, as OWASP advises; a note like that comes back through Import with the `'`.
  - **The database's amounts are decimals** (`real`), as in the CSV, so sums read as money.
  - **A custom role without `export:create` still gets its file;** only the record is skipped.
  - **The Log's export is its rows as shown** (when, date, what, details, amount, note, tags).
  - **A workspace with no account or budget head isn't reminded:** there's nothing to back up yet.

**Verified (locally, in capped containers):** the typecheck; lint; 229 unit tests, among them the version 25 rules, CSV quoting, decimals, file names and the zip; the regenerated rule vectors (206 entries); the server's workspace, accounts and push tests; 9 engine tests touching step 6, reminders, stickers, cards and import, the new one among them (the three files, recorded, the reminder snoozed, withdrawn once done, turned off, Settings' switch); the new browser test (the workspace as CSV and a database, Backups, Backed up by the Log's title, a trend's numbers and picture, next month's reminder snoozed) and the reminders, entries, import, stickers, Analytics and tags ones, in Chromium.

### PR 4: the SQL console (as built)

Asked in its checklist on 2026-12-23: 1a, 2a, 5a, 6b (laptop only; a phone shows saved queries' results), 8a, 9b; for 3, 4 and 7, "see how Metabase does it", so follow-ups 10a, 11a, and 12 b and c with saved snippets: the whole console laid out as Metabase's, built in ironbank (Metabase is a server and can't run on a copy that never leaves the device). Two dependencies approved for it: CodeMirror 6 and sql-formatter. The console is optional twice over: an install setting leaves it out, and where it's on, its editor loads only when it opens.

- **Content rules version 26** (`client/src/content.ts`, protocol.md; the server takes it): a saved query is a `view` whose page is `/analytics/sql`, its SQL in `query` (up to 8,000 characters; other views keep 2,000), with `vars`, its variables (5a, 12b); saving or changing one needs `console:create` (2a). `snippet`, a saved bit of SQL, for whoever has the console. The scope `console:create` is earners' (their `*`) and a custom role's when ticked; the server checks it for snippets. The rule vectors have a custom role with the console saving a snippet, and a spender and an income-only role refused one (211 entries).
- **The tables** (1a, 9b): the database export's, now in whole minor units with `minor` beside each table's own currency, `main_currency` beside `main_amount`, and two more tables, `currencies` (each currency's minor) and `changes` (when, who, which kind of record, the action, its ID). The database export changes with them; CSV still shows decimals (`asDecimals()` in `client/src/exports.ts`), with `main_currency` added to entries.
- **Text** (`client/src/sql.ts`, pure): one statement at a time (10a); `{{variables}}` bound as values, never pasted into the SQL; `[[optional parts]]` kept only when their variables have values; `{{snippet: name}}`, snippets in snippets up to five deep; strings, quoted names and comments left alone.
- **The copy** (`client/src/sqlcopy.ts`, `client/src/sqlrun.ts`): the engine's `consoleCopy()` builds the tables into a database file in memory (14a); the page hands it to the console's own worker, which opens it read-only (the file itself, and `query_only`), lets no other file be attached, and runs only what SQLite says reads. The first 2,000 rows show, with the count; Export CSV runs it again for every row. Stop ends the worker and a fresh one opens the same bytes (10a). The copy goes when you leave the console or lock ironbank (8a; `app.letGo()`); what you typed stays until you lock.
- **Engine:** `consoleCopy()`, `saveSnippet()` (names unique), `deleteSnippet()`; `views()` gives a saved query's variables, and lets only those with the console change one; `saveView()` keeps them.
- **Screens** (`client/src/ui/screens/sqlpage.ts`; the editor in `console.ts`, loaded on first open): Analytics' list gains SQL console for those with it, where the install has it. The box (CodeMirror: SQLite's words coloured, tables and columns completed, ⌘ Enter runs the highlighted part or all), Run or Stop, Format (sql-formatter, keeping `{{ }}` and `[[ ]]`), each variable as a box with its type (text, number, date) beside it; the result; Export CSV, Save as a view, Save changes. Beside it, three examples to start from (12a), the tables with what each holds and their columns, each with its type, what it holds and up to three of its values (asked for after the checklist, as Metabase's data reference; `client/src/sqldocs.ts`; a click puts the name in), and the snippets (a click puts `{{snippet: name}}` in; New snippet from what's highlighted). A saved query opens as its result, run at once, with its variables' boxes, Export CSV and "Show the SQL" (11a); that's what a phone and anyone without the console see (6b). Custom roles gain a "SQL console" tick.
- **The install setting** `IRONBANK_SQL_CONSOLE` (README), off unless `true`, as asked: off, the app doesn't offer the console or saved queries, and the server refuses the editor's file (`ironbank.middleware.LeaveOutConsole`). The service worker doesn't keep the editor's file ahead, so an install without it still caches; the app remembers the setting for when it's offline. `bin/e2e` turns it on.
- **Differs from the drawing:**
  - **Laid out as Metabase's** (the follow-ups): the tables and snippets in a side panel, variables as boxes over the result, and Format, none of which were drawn.
  - **A saved query shows its SQL** under its result, folded (11a), where the drawing hid it (19a).
- **Found while building:**
  - **SQLite counts `ATTACH` as reading**, so the console also limits attached databases to none.
  - **A browser can type non-breaking spaces into the editor;** they're read as spaces outside strings, or SQLite would see `select name` as one word.
  - **A snippet's variables** get their boxes too.
  - **The app's CSP blocks the `<style>` tag CodeMirror writes its styles into.** The same text goes into a constructed stylesheet, which the CSP allows, rather than loosening the CSP; a nonce won't do, as the service worker keeps one copy of the page. A shadow root would also work, but Firefox's selection misbehaves in one. The browser test checks the editor's styles apply.
- **Choices made while building** (flagged for review):
  - **Snippets are shared in the workspace,** and anyone with the console adds, changes or deletes them, as in Metabase.
  - **A variable's value when saved is its default.**
  - **A maker who loses the console can still delete their saved query,** but not change it.
  - **sql-formatter brings 8 packages with it** (its parser and command line's); approved knowing that.

**Verified (locally, in capped containers):** the typecheck; lint; 237 unit tests, among them the version 26 rules (saved queries, variables, snippets), one statement, variables and optional parts, snippets, the copy read-only (a delete, an attach and a write refused), and the tables in minor units; the regenerated rule vectors (211 entries); the server's workspace, accounts, app and push tests (the install setting, and the editor's file refused without it); 9 engine tests touching step 6, the new one among them (the copy's tables in minor units, currencies and changes, every table and column described, a column's values, snippets, a saved query's variables); the new browser test (the editor's styles applied, a query run, a column's description and values, an example, a delete and two statements refused, a snippet with a variable, saved for everyone, opened on a phone as its result and SQL) in Chromium, Firefox and WebKit, and the exports one in Firefox and WebKit.

### PR 5: the command palette (as built)

Asked in its checklist on 2026-12-23: 1a, 2a, 3a, 4a, 5a, 6a, 7a. No new content rules version and no new dependencies.

- **Finding** (`client/src/palette.ts`, pure): every word typed must match the name, by `matchRank()` (exact, then word starts, then the rest, in any script), or its kind's words ("budget head", "account"), one worse; best first in each section, shorter names first on a tie; up to 5 actions, 8 places and 5 views, with "and 4 more" that shows the rest of that section (5a). The matched spans, joined where they touch, are underlined in the accent.
- **What it finds** (`client/src/ui/palette.ts`, read from the engine's existing calls when it opens): actions your role may use: Add spend, "Add spend to <head>" for each live budget head, Add refund, Move between budget heads, Add transfer, Paid for someone, Add income, Add account, Add budget head, Plan next month, Invite someone, Export this workspace, Make a new view (a pivot), Lock ironbank (with an app lock), "Switch to <workspace>", and, while you type, "Search the Log for "…"" (1a, 3a). Places: every screen and Settings page, budget heads (with their group), groups, accounts, members and tags (2a). Views: the Analytics ones, the SQL console where you have it, "Trends: <head>", and your saved views and those shared with you.
- **Before you type:** your 5 most recent choices still there, then Add spend (or Add) and Search the Log (4a). Kept in `localStorage` by ID only (`head:<id>`, `screen:/budget`); a tag is its name, and what's typed is the search, so neither is kept.
- **Keys and buttons:** `⌘K` (`Ctrl K`) anywhere once unlocked, in fields too, but not over a sheet or a target's question (6a); `↑` `↓` to choose, Enter to run, Esc to close; an action with a key shows it. The sidebar has a "Search… ⌘K" row at its top (7a); a phone, a search button beside notifications, opening it full screen with Cancel.
- **Differs from the drawing:**
  - **"Search the Log for "…""** is the last action, which the drawing didn't show.
- **Found while building:**
  - **Esc then a quick ⌘K closed the new palette:** the dialog's `close` event for the sheet Esc closed came after the palette had opened. A `close` now leaves an open dialog alone.
- **Choices made while building** (flagged for review):
  - **"Make a new view" opens a pivot,** as a pivot is where a new view starts.
  - **A group opens the Budget,** which has no page per group.
  - **No engine call of its own,** where the checklist planned `paletteItems()`: the budget, accounts, members, tags and saved views it needs each have one.

**Verified (locally, in capped containers):** the typecheck; lint; 240 unit tests, among them the palette's matching, underlines, limits and recent choices; the new browser test (⌘K in a field, "Add spend to Groceries" by Enter with its head picked, an account by ↓ and Enter, ⌘K refused over a sheet, the recent choice first and kept by its ID, the Log searched, and the phone's button full screen) in Chromium, Firefox and WebKit.

## The fourth review

An external review of `main` at `6f50292` (2026-12-23), read from the code. As for the last two, three pull requests one after another: fixes, then efficiency, then structure; then snapshots.

### Decisions

| Topic | Decision |
|---|---|
| Sign-in limit (Q1a) | A device gets past the per-username limit only once it proves it holds its key: `/salt` hands out a one-time challenge, and `/signin` takes the device key's signature over it. No extra round trip: sign-in already asks for the salt first |
| Alerts' words (Q2b) | The sender's name stays, cut at its first punctuation and in quotes; the action is the one the log has from that sender, or general words until the log has it. `remind` only from yourself; an alert is shown once, and its hash kept 2 days |
| Occurrence alerts and the cap (Q3b) | An alert for a queued occurrence names its change and doesn't count towards the 30 an hour. One that fails withdraws its occurrence, so the next sync queues both again |
| A copy never released (Q4a) | A copy still listed 2 hours past its release is withdrawn and written by the device, as protocol.md's fallback says |
| The console's switch (Q5a) | Off hides the console and the server refuses snippets (`not_allowed`); saved queries can't be told from other views, and show nothing without it |
| v1 (Q6a) | Kept as it stands; test instances are reset. Before real data, v1 is frozen, and every change after it is a new version |
| Console schema (Q7a) | One table of tables and columns in `exports.ts`, "console schema 1", in the third pull request |
| The order (Q8a) | Fixes, efficiency, structure, each merged before the next; then snapshots |

### Fixed here (the first pull request)

- **Fix first:**
  - an unclosed `/*` no longer hangs the SQL console (A.20);
  - sign-in's device proof (A.13, above);
  - viewers keep no saved copy and can't upload a snapshot: "can write" leaves out `export:create`, on the device and the server alike (A.14);
  - matching's decimal commas are saved with the columns, so the next import reads them too (A.1);
  - a bank file 3 cells wide with 2 filled imports again (A.21);
  - protocol.md gives the derived record IDs' hash as the code has it, with known-answer tests (A.8);
  - JSON exports, the CSV's changes and the console's copy read the same records and history as the screens: unsent changes in, ignored duplicate creates out (A.9).
- **Recurring entries and reminders:**
  - a reminder whose withdrawal failed is tried again (A.22);
  - "Change from now on" keeps "the month's last day" only from a month's end, and content rules version 27 refuses it otherwise (A.23);
  - whoever withdraws a queued occurrence withdraws its alerts, on the server, and one dropped at release takes its alerts too (A.24);
  - occurrence alerts (A.25, above); a copy never released (A.18, above);
  - an EMI rule that has an end date no longer doubles its reminders (A.26);
  - the 60 days queued are counted in UTC, so devices in different time zones agree (A.19).
- **Money:**
  - the Drafts list counts a draft's changes as its page does, stops included (A.2);
  - the leftover picker leaves out what the rule refuses (A.3);
  - where an entry counts after its head stops is worked out in one place, following a chain of stops; the pivot uses it, and its months, as Budget does (A.5, A.11);
  - a stopped head's leftover is split by the largest remainder, never −1 (A.6); splitting a head with no amount doesn't divide by 0 (A.7);
  - Home's check and the pivot share one main-currency rule, version 24's `amount_main` included (A.10);
  - version 24's main-currency amount is filled in on every write path: a rule changed from now on, a one-off date, a confirmed occurrence (A.12).
- **Sync and import:**
  - an import's joined entry is deleted only once its transfer is in the log; a refused transfer leaves it be (A.16);
  - a change refused as `device_not_current` or `device_seq_gap` is tried once more after a pull, not dropped (A.17).
- **Security, lower:** alert words (A.15, above); a saved view drops members who've left when saved again (A.27); the 30 an hour counts only alerts that pass the checks (A.19); snippets refused with the console off (C.3.6).

Choices made while building, for review:

- **The challenge rides on `/salt`,** where the checklist planned its own request.
- **"First punctuation" includes hyphens and apostrophes,** so "Mary-Jane" shows as “Mary”.
- **`stale_epoch` isn't tried again:** a change keeps the epoch and `seen_seq` it was written with, so a pull can't cure it.
- **An import whose transfers don't go stops,** after two rounds, for Resume to try again.
- **The Drafts list leaves out heads added for a later month,** as the draft's page does.

### Efficiency (the fourth review's second pull request)

C.4, measured where it could be:

- **Saves don't wait for the top-ups (C.4.1).** A save's sync returns once its change is sent. The recurring entries queued ahead and your own reminders are topped up after it, and only when something they read has changed: their record types' versions, your role and devices, or the hour. Opening the app and other syncs still wait for them. `queue/list` returns each queued change's IDs, `seen_seq` and release time, not its envelope, ciphertext and signature. Queued copies are found by entity, and the time-zone formatter is made once per zone.
- **The Log's "went over" rows (C.4.2)** keep each head's flows summed by month, updated entry by entry, so a change costs a pass over months, not over every entry. A schedule's month starts and names are worked out once. One head with 1,000 spends over 3 years, with a last-working-day schedule: 3.0 s before, 0.15 s after, the same 36 rows.
- **Analytics and the pivot (C.4.3, C.4.4):** account currencies kept per change to accounts or profiles, heads read from the kept list, the main-currency work skipped when every head is in it, analytics kept per range until anything changes, and each account's owner looked up once. A cell's rows are picked by month before they're built.
- **Caches by type (C.4.5):** each record type has its own version, so a spend doesn't throw away what's kept of rules; members' accounts are indexed once per profile change.
- **The rest:** the Log's months worked out once per load (C.4.6); a rule's summary once per Log (C.4.7); live entries and a card's status kept for Notifications (C.4.8); the snippets list on its own after a save, and the console's copy written in one transaction with one statement per table (C.4.9); `repeating()` looks a month ahead before 400 days (C.4.10); the pivot's tables grouped once (C.4.11); `accounts()` kept until anything changes (C.4.12); `my_exports` keeps each workspace's latest only, which is all that's read (C.4.13); debts' authors in one query, `netDebts` without copies, waiting dues' last amounts in one pass, `headFlows` kept, and on the server, each entity's first entry read alone and the reminders' members and IDs looked up once a request (C.4.14).
- **C.4.8 of the last review** (round trips per edit) stays as chosen then (11a), apart from what C.4.1 moves out of the save.

Choices made while building, for review:

- **The top-ups' skip counts the hour,** so with nothing else changed, a queued copy listed past its release waits up to an hour more to be noticed (A.18's 2 hours become up to 3).
- **`my_exports` keeps one entry per workspace,** where it kept the last 400; nothing reads the older ones.
- **A save of a rule returns before its dates are queued;** they're queued a moment later, or at the next sync if that fails.

### Structure (the fourth review's third pull request)

The places where two copies already disagreed come first, then duplicates and dead code by the review's ranking:

- **Who may write what (C.2.1):** the records another scope decides (a rule or due by any entry it can make, a statement by `transfer:create`, models by `head:update`, a snippet by `console:create`) are one table, `DERIVED`, on both sides, emitted into `rules-v1.json` and checked against it. The screens ask `allows()`, the rules' own test, where they had a third copy that lacked `due`, `snippet` and restore-as-create.
- **Console schema 1 (C.3.1, Q7a):** one table of tables and columns in `exports.ts`, with types, currency pairs and words, makes the export, the console's copy, its docs panel and the CSV. Rows are built by column name and refused for a name the schema lacks. protocol.md names it, a test pins it, and the entries table's words now say it holds `moved` copies, not moves between heads.
- **One of each (C.2.4, C.2.6, C.2.7, C.2.9, C.2.10):** plan keys come from `PLAN`; draft names are cut with `clip()`, so an emoji at the limit isn't split; Backups' "due" and the reminder ask the same `exportReminded()`, and "exported since" is one function; tags' alphabet, `normTag` and `splitTags` live beside `isTag`, with a test that a typed tag always passes the rule; equality is by `wire.same`, not by JSON with its key order.
- **Refusal words (C.3.5):** every content type, workspace setting and content code has words, with a test that reads `content.ts` for them.
- **What a rule posts (A.4):** `ruleEntry`, `onceFor` and `ruleLoan` are in `repeat.ts`, used by the engine and the content rules; the engine's copy of the loan check now checks the account is a loan, as the rules do. The EMI rule's keys and "every 1 to 999" are named once too.
- **Duplicates and dead code:** `Workspace.record()` for the workspace's own record, and no `monthDayOf` (C.1.5, C.1.7); `Touched` has a `kind` (C.1.8); `loadKeyed()` for five screens' "load when the key changes" (C.1.6, part); a custom role in a view's "seen by" shows its name, not its ID; `likelyDuplicate` moved into its test, the console editor's unused `text()` and `focus()` gone, `matchRank` moved into `palette.ts`, which is pure; stale comments fixed (C.1.22, C.1.23); the server's sign-in limiter shares `rate_limit`'s counter, and `append` decodes each change or control body one time fewer (C.1.24).

Held out, 2026-12-24, as refactors with no disagreement found today: C.1.1 (budget maths into `months.ts`), C.1.2 (one split rule), C.1.3 (one save path for the entry sheet), C.1.4 (date arithmetic), C.1.9 (alert loops), C.1.10 to C.1.14, C.1.16 to C.1.21, C.1.25, C.2.3, C.2.5, C.2.8 (beyond the schema), C.2.11, C.2.12, C.3.2 to C.3.4, C.3.6, and the rest of C.1.6.

Choices made while building, for review:

- **Console schema 1 allows a new column** without a new number; a rename, a removal or a type change is schema 2.
- **The screens' JSON comparisons stay** (a view's variables, a loan's schedule, an import's names): their values aren't all wire values, such as a decimal rate, so `wire.same` can't encode them.
- **Backups' "due" now needs something to back up,** as the reminder did; an empty workspace isn't due.
- **New words**, for the 12 types, 8 settings and 16 codes that had none: for example, "Its recurring entry was gone by then" and "It didn't match its recurring entry".

## Step 7: snapshots

A new device, and a viewer's device on every open, starts from a saved copy of the workspace instead of replaying every change. Asked in two rounds on 2026-12-23, and PR 1's checklist on 2026-12-24. Two pull requests: making, checking and using them; then Backups' section and Check this workspace.

### Decisions

| Topic | Decision |
|---|---|
| When | Each earner's or spender's device, once a week (1c, 12b) and at once after a key rotation (11b), at the end of a sync that worked, in the background (Q2a) |
| What | The whole workspace file, every epoch's key included (3a) |
| Who starts from one | A new device, and a viewer's on every open, when the latest saves 500 changes or more (4a) |
| Checking | Against the control entries alone, then the signature, the hash and the file's own control entries (5a); the server's addition is a filter on the log read, `?kind=control` (Q1a) |
| Too big | Over 200 MB: not uploaded, noted in Status, tried again in 7 days (Q3a) |
| A wrong one | The log is replayed, Status says which and why, and every earner is alerted at once (Q4b) |
| Checking a workspace | "Check this workspace" in Backups, and earners' devices once a month; a difference alerts every earner (6b, 13b): PR 2 |
| Timing | The first sync from a snapshot is timed under 15 s; the full replay is printed, without a limit (8a, Q5a) |
| Versions | No content rules change; protocol.md's Snapshots section says when, who and how (Q6a) |
| Screens | "Downloading a saved copy" on a new device (PR 1); Backups' Saved copy section, checking, a difference, and every earner told (PR 2); the Reminders switch dropped, the alert always on (2026-12-24). Drawn on 2026-12-23 and agreed as drawn |

### PR 1: making, checking and using snapshots (as built)

- **Server:** `GET …/log?kind=control` gives the control entries alone, with the same paging and the caller's keys; the latest snapshot's details add `made_at`, when the server received it.
- **`client/src/snapshot.ts`:** sealing (secretstream, 64 KiB pieces, the first naming the workspace, `seq` and epoch), signing, and the checks: the control entries and the state at `seq`; the maker (a current device, its member active and able to write, its epoch one the log has); the hash and signature over the bytes as they came; and the opened file (its `seq`, control entries and keys).
- **Making:** after each sync that worked, a writing member's device past 500 changes makes one in the background, one at a time, if its last is 7 days old or the epoch has changed. The device's table records when and under which epoch; a device that started from a snapshot counts it as its last, so it doesn't upload one straight away.
- **Using:** a copy that's empty (`appliedSeq` 0) asks for the latest, unless the account's list says the log is under 500. It's checked, downloaded with progress, checked again, opened in memory and checked once more, then kept: in the private file system for a saved copy, in memory for a viewer's. The log is applied from its `seq` on.
- **Falling back:** a fault is noted in the device's `snapshot_notes`, shown in the workspace's Status details, and alerted to every other earner after the replay, when the device knows who they are; tried again until it goes, once per snapshot.
- **Screens:** the notice "Downloading a saved copy of Home: 3.2 of 8.4 MB" while it comes; the earners' notification "Home's saved copy didn't check out", which opens Backups; the Status lines.
- **Tests:** unit (sealing, a changed piece, a cut, an addition, other details; the maker as a viewer, a revoked device, a member who left, an unknown epoch; the wrong signer and a changed file; the file's `seq`, control entries and keys); engine (made past 500 and used by a new device, which catches up and doesn't upload; a viewer's open, and not when away since before it; a changed piece and changed control entries from a member's device, replayed, in Status, the other earner alerted once and the alert opened; after a rotation, under the new key; "verify this workspace" never uses one); the timing test; a browser test for the download line.
- **Timing:** at one CPU, 3,000 entries: 0.1 s from a snapshot, 3.0 s replaying the log.

Choices made while building, for review:

- **None is made before the log holds 500 changes,** since none smaller would be used (4a). A fresh device then makes its first at once, and weekly after.
- **A viewer's device last opened before the snapshot's `seq` replays the log,** so its notifications still count what happened while it was away.
- **The earners' alert goes to every earner but the finder,** whose device notes it in Status; it names the maker's device by its member only (“Partner”'s device), as alerts quote names.
- **The worker's text for a sealed alert with no tab open** is now general ("There's news from one of your workspaces"), since a snapshot alert, like your own reminders, isn't a payment.
- **A new device's own refused changes from before the snapshot** aren't listed under "Changes that didn't count"; they were listed on the devices that made them.
- **The "Saved copy checks" switch** (drawn for PR 2) isn't built: another member's device can't read your Reminders settings, so it can't hold back an alert it sends you. PR 2 asks how to keep it.

### PR 2: Backups' saved copy, and Check this workspace (as built)

- **Backups, Saved copy** (7a; 2a and 3a, round 2): the latest on the server (when it was received, and whose device made it), where this device's copy started ("Started from the one of 12 Dec", or "Built from the log"), and, for earners and spenders, the last check and Check this workspace. Everyone sees it.
- **Checking** (6a): this device syncs to the head, then replays the whole log into a second copy in memory, with "Checking Home: 1,240 of 3,000 changes replayed" and Stop. It compares the two by a hash of each table read in order (control entries, changes and their verdicts, records, fields, device sequences; not keys, which each copy opens as it needs). It also downloads the latest snapshot, checks it as a new device would, brings it up to the same `seq` and compares it.
- **A difference** (13a, 13b; 4a, round 2): a copy that differs gives way to the rebuilt one; a snapshot that differs is replaced at once by one this device uploads from the log, so new devices stop starting from it. Either is shown at the top of every screen until dismissed, naming whose device made the snapshot, kept in Status' details, and told to every other earner (`snapshot`, its `action` ending `:differed`). A copy built from the log that differs has no one to tell.
- **Once a month** (6b): an earner's device checks each workspace past 500 changes by itself, in the background after a sync, the first a month after it got its copy.
- **Tests:** engine (a match; a copy started from a snapshot with one amount changed inside, which passes every check before use: rebuilt, replaced, shown until dismissed, in Status, the other earner told; the monthly check); words; a browser test of Backups' section and a check.

Choices made while building, for review:

- **A snapshot that differs is replaced at once** by the checking device's own, uploaded from the rebuilt copy.
- **The monthly check waits a month from when the device got its copy,** rather than running straight after its first sync, which replayed or checked it already.
- **The notice has Dismiss beside Backups;** round 2 drew Backups only.
- **No notice while checking on other screens:** the rest of the app carries on, and Backups shows the progress.
- **No "Saved copy checks" switch** (the owner, 2026-12-24): the alert is always on. It's rare and about tampering or a broken device, and silencing it would have needed a content rules change.


## Verifiable builds

Asked on 2026-12-24: can you check what's deployed, and verify the build? The owner chose four parts, one PR each: what's running and signed provenance (PR 1), reproducible images (PR 2), then the app's files checked on each update by the service worker (after a design note).

### Decisions

| Topic | Decision |
|---|---|
| Who sees what's running | A signed-in device: `/api/v1/status`. `/api/v1/health` stays public and says only ok |
| The image's digest | A container can't know its own digest, so the endpoint reports the commit and gives the commands to find the digest and to check it |
| Deployments | Each version the server runs, with when it first started on it, kept in the database; plus when this server started and its uptime |
| Provenance | Every pushed image, and the tag's index of both architectures, gets a signed build-provenance attestation (GitHub's, Sigstore); each image an SBOM attestation (SPDX, by Syft) |
| Reproducible images | Base images pinned by digest, with updates proposed; `SOURCE_DATE_EPOCH` and rewritten timestamps; CI builds twice and compares: PR 2 |
| The app's files | A release publishes their hash, and the service worker checks each update against it: after a design note |

### PR 1: what's running, and signed provenance (as built)

- **The build's facts:** the release passes the version, commit, the commit's own time, the image and the repository as build arguments. A small stage of the Dockerfile writes them to `/app/build.json`, and the runtime image carries them as OCI labels, last, so a new commit changes only those. A build from a checkout says `"dev"`.
- **The server** (`server/ironbank/about.py`):
  - reads the build file;
  - notes when it started (`serve()` sets `IRONBANK_STARTED`, which Litestream's child and the workers inherit);
  - records each new version as it starts, in `ServerVersion` (migration `accounts/0002`);
  - hashes the app's files once;
  - reads the last migration of each part.
- **`/api/v1/status`:** a signed-in, registered device; 401 otherwise. It returns the build, the image's name and commands, `started` and `uptime_s`, the last 20 deployments, `client_sha256` and the migrations.
- **The release** (`.github/workflows/release.yml`): each architecture's image gets a provenance attestation, and an SBOM made by `anchore/sbom-action` and attested. The joined tag's index gets its own provenance attestation, so `gh attestation verify oci://…:1.4.0` works on the tag. All are pushed to the registry beside the image. New permissions: `id-token`, `attestations` and `artifact-metadata`, all `write`.
- **Defaults chosen:**
  - the last 20 deployments;
  - the migrations of ironbank's own parts only;
  - the build time is the commit's time, so PR 2's rebuilds match;
  - the image name is reported without the tag's `v`, as the release tags it.
- **Not run before merging:** the release workflow runs only on a tag. Its steps were checked against each action's inputs and parsed. The image was built locally with the release's arguments and run, and it recorded its version as it started.
- **Tests:** the server's (signed out and a revoked device refused; a release's fields and commands; a local build; each version once; recorded by `serve()`; the files' hash); a browser test in all three browsers through the real server.

### PR 2: reproducible images (as built)

- **Pinned:**
  - every base image in the Dockerfile, and Valkey in `compose.yaml`, by digest;
  - Dependabot already proposed weekly image updates, and now proposes digest changes too.
- **Timestamps:**
  - the release builds with `SOURCE_DATE_EPOCH`, the commit's time, and BuildKit's `rewrite-timestamp`;
  - Python's bytecode is written hash-checked (`SOURCE_DATE_EPOCH` set for `uv sync`), so it carries no times.
  - In PR 3, CI caught one dependency's `.pyc` (aiohttp's `multipart`) coming out in two versions.
    - The cause: `marshal` writes a constant as a back-reference only when its reference count is above one, and that depends on what the compiling process loaded before. uv compiles in parallel workers, so it varies run to run.
    - The fix: the bytecode is now compiled after `uv sync`, in one process (`python -m compileall`, which goes in path order), with `PYTHONHASHSEED=0`.
    - Verified three times on the full venv: identical each time, and the same as compiling the file alone. It takes about 3 s.
- **The release** drops BuildKit's own provenance and SBOM. They're unsigned, and they would wrap each image in an index of its own, so a rebuild couldn't match the pushed digest. PR 1's signed attestations replace them.
- **`bin/reproduce`:**
  - builds the commit's files alone (`git archive`), with the release's arguments;
  - prints the manifest's and the config's digests;
  - with `--compare` on a tag, fetches the release's digests for that platform and checks them, the config first. The config names layers by their uncompressed contents, so another BuildKit's compression doesn't count as a difference.
  - It needs a builder that writes OCI images (`docker buildx create --use`). The Mac's default Docker builder can't, so CI is where it runs.
- **CI's `reproducible` job:** runs `bin/reproduce` twice, the second with no cache, and fails if the digests differ. `.github/scripts/compare_images.py` then prints the config fields and the files that differ, layer by layer.

### PR 3: the app checks each update (as built)

The design note's answers (the owner, 2026-12-24): the list on GitHub Pages (1a); a warning with "Use it anyway" and "Not now" (2a); Reload as usual when it couldn't check (3a); a switch on each device, and the list's address set by the build (4c); the result in Settings › About (5a); build it, as a warning and not a lock (6a).

- **One hash stands for a version:** `sw.js`. Each build's service worker names the SHA-256 of every file it hands the app ("/" is the page). A file that doesn't match is refused with a 502, at install and on first use, and the install stops. A release build (`STRICT`) also refuses files it has no hash for; the test build passes them, for the gallery and the iPhone tests. So the published `sw_sha256` covers everything the app runs, and the device checks one file.
  - This changes the design note: it described hashing every file of a waiting version. It's the same answer, but stronger, since a file changed later is refused too.
- **The check** (`client/src/appcheck.ts`, `ui/updates.ts`):
  - the running version fetches the waiting worker's script, uncached, and hashes it;
  - it fetches the list without cookies or a referrer, with 10 seconds in all;
  - it looks the hash up: a release with its version, not a release, couldn't check, or off;
  - results are kept per version id (the worker answers "version"), the last 5, so Settings can say how the running version was checked;
  - the first install is checked once it runs.
- **Screens:**
  - the notice: "Checking it…", then a release, couldn't check, or the warning;
  - Settings › About: "This version", the "Check updates" switch, and the last warning's day;
  - with no list in the build, "Not checked: this build has no list of releases" and no switch.
- **The list's address:** `IRONBANK_RELEASE_LIST` at build time (a Docker build argument). It defaults to the project's Pages address; "off" leaves the check out; the test build gets `releases.example.test`, which the browser tests answer. The build writes it to `dist/release-list.txt`, and the server adds its origin to the CSP's `connect-src`, https only.
- **The release** (`release.yml`):
  - each architecture's build hashes the app's files in the image it pushed (`python3 -m ironbank.treehash`);
  - a new `list` job checks that both agree, adds the release to `releases.json` on the `gh-pages` branch, writes its entry to `releases/<version>.json`, and attests that file;
  - `/api/v1/status` also reports `sw_sha256`.
- **Before the first release:** GitHub Pages has to serve the `gh-pages` branch, a repository setting, and the first tag creates the branch. The owner said to ask before the first tag, and before the list is published.
- **Tests:**
  - unit: the hash, the lookup, the check's states, and how the list is fetched;
  - server: `sw_sha256`, and the list's origin for the CSP;
  - browser, all three: this version as a release, not one, and couldn't check; the switch; the CSP; the notice's states and buttons;
  - Chromium only: a changed file refused by the worker. A real update can't be stood in for in a browser test, because the browser fetches the worker's script itself.

## The landing page, brought up to date (as built)

The landing page was approved in step 1, when the app had sign-up and little else. The owner asked to expand it and bring it up to speed (2026-12-24).

- **Kept as approved:** the headline, the sample sheet, the closing line about whose server it is, and the switch that turns the page off.
- **Added:**
  - "What it does": six cards, one per thing people come to do (plan the month, log it, share it with the household, accounts, see where it went, reminders), each with the screen's own icon;
  - "Yours, and only yours": the first page's three points, plus three more (no reset that opens your data, take it all with you, check what's running);
  - a way in again at the end: "Start your money diary" (only when sign-ups are open) and "I already have an account", named apart from the top's links so each name stays unique.
- **The lede** adds sharing a budget with the people you live with.
- **Choices made:** the wording, which features lead, and the grouping. Every claim matches the CHANGELOG. "Check what's running" relies on the update check (#72), so this lands after it.
- **The mock-up page** (`design/mockups/index.html`) still shows the step-1 landing page. The gallery and the app are the reference for built screens.

## Comments, docs and copy

On 2026-12-24, an inspection of the code comments and the product copy found these problems:
- There were almost no doc comments. In Python, 161 of the 248 functions that are not in tests had no docstring. In TypeScript, approximately 1,100 of the 1,700 functions in the app had no comment.
- The comments were correct, but they were too short to be clear.
- The copy was short, but it had contractions, "-ing" forms and the passive voice.

### Decisions

These are the decisions of the owner (2026-12-24):
1. **Comments:** ironbank has many comments.
2. **Contractions:** friendly copy (empty states, celebrations) can have contractions. Instructions and errors do not have contractions.
3. **Boilerplate:** these items do not have a doc comment:
   - migrations and code that a tool writes.
   - Django `Meta`, `__str__` and the app config.
   - settings constants.
   - callbacks that have no name, for example handlers in templates.
   - test cases.
   Test helpers have a doc comment.
4. **The PRs:** there are 7 PRs.
   1. The style guide and the check, which only shows the totals.
   2. The server.
   3. The main modules of the client.
   4. The screens.
   5. The copy.
   6. The tests and the tools.
   7. The check stops the build if a doc comment is not full.
5. **The docs:** STE applies to README, build.md and CHANGELOG too.
6. **The STE standard:** the owner got the standard (Issue 9) from ASD. It is not in this repository.

More decisions:
- **The format of doc comments:** TSDoc for TypeScript. Sphinx fields (`:param x:`, `:returns:`, `:raises X:`) for Python.
- **Doc comments:** we generate the doc comments for all the code.
- **Other comments:** write the cause, and keep the identifiers such as "(7a)" next to it.
- **Copy:** change the copy. Before you change copy that the owner approved, show the words before and after the change. Keep friendly copy playful.
- **Spelling:** American spelling (STE rule 1.14), for example "color" and "canceled". The owner selected this on 2026-12-24.
- **The sequence:** PRs 2 to 7 change words. For this cause, they started after the owner got the STE standard. Thus, we examine the words with its dictionary one time only.

### PR 1: the style guide and bin/docs (as built)

- **STYLE.md** has these parts:
  - Comments.
  - Doc comments: which functions must have one, and the forms for TSDoc and Sphinx, with examples.
  - The rules of STE Issue 9 that we use, with their numbers, in different words. Rule 4.2 (no contractions) has one exception: friendly copy.
  - Where STE does not apply.
  - The technical nouns and technical verbs of ironbank (rules 1.5 and 1.12).
  - Product copy.
  - The check.
- **The words of STYLE.md and of the other text in this PR** agree with the STE dictionary. A tool examined the words. The tool uses the copy of the standard that the owner has. For this cause, the tool is not in this repository. Names, labels and quoted text are exceptions.
- **The checks:**
  - `server/tools/check_docs.py` reads Python with `ast`.
  - `client/tools/check_docs.ts` reads TypeScript with the parser of TypeScript 7 (`typescript/sync` and `typescript/ast`). This parser is in the `typescript` package, which the client has.
  - A function must have a summary line and a tag or field for each parameter. If it gives a value, it must have a tag or field for the value. If it throws an error, it must have a tag or field for the error.
  - A function gives a value if its type tells this. If there is no type, the function gives a value if its body has a `return` with a value, or a `yield`. An arrow function with an expression as its body also gives a value.
  - In Python, there is a field for each exception that the function raises by name. In TypeScript, there is one `@throws` tag if the function has a `throw`.
- **The functions that the TypeScript check examines:**
  - function declarations, methods, constructors and accessors.
  - functions that a `const`, a class field, or a member of an object in a `const` holds.
  - The check does not examine callbacks that have no name.
  - For a function with overloads, the doc comment of the first overload is the doc comment of the function.
- **`bin/docs`** runs the two checks. `--list` shows each problem. With `--strict`, the exit status is 1 if there is a problem.
- **CI:** a `docs` job runs `bin/docs --list`. It shows the totals in the summary of the run. It does not stop the build until PR 7.
- **The first totals** (main 39eae4e and this PR). These include the test helpers.
  - Python: 293 functions. 191 have no doc comment, and 90 do not have all the fields.
  - TypeScript: 2,148 functions. 2,134 have no doc comment.
- **Tests:** 5 server tests and 7 client tests for the checks, for each rule and each exception. The code of the checks agrees with the checks.

## The code style guides (as built)

The owner's rule: the code follows PEP 8 and the Django coding style for Python, and the Google TypeScript style guide for TypeScript, with Oxlint. There are no exceptions. All of Ruff's rule groups are used. STYLE.md, "Code style", gives the rules.

### Decisions

- **The length of a line:** 88 characters in Python code and 79 in comments and docstrings, from the Django guide. PEP 8 lets other style guides replace its limits. In TypeScript, 80 characters, from gts.
- **The TypeScript formatter:** oxfmt, with the settings of gts. oxfmt does not change the text in Lit templates (`embeddedLanguageFormatting: off`), because a change in its spaces can show on the screen.
- **`any` and type assertions:** the owner selected to type the UI and to remove all type assertions that make a type narrower, in this PR. Data that comes from sources other than the code is read with the checked readers in `client/src/check.ts`.
- **`unicorn/require-post-message-target-origin`:** a BroadcastChannel has no target origin. The owner selected a disable comment, with this cause, on each of its 6 calls. The rule stays on for all other code.
- **Imports for side effects:** the Google guide lets you use `import './x';`. The 3 modules that the app imports in this form are in the `allow` list of `import/no-unassigned-import`.
- **The default export of `playwright.config.ts`:** Playwright reads its settings from the default export. A disable comment in the file gives this cause.

### As built

- **Python:** `server/pyproject.toml` selects E, W, F, I, B, UP, S, SIM, C4, PIE, RET, PERF, DTZ, DJ, RUF, ERA, BLE and PTH. `ruff format` formats the code. Each model has a `__str__` that shows only IDs, numbers and status. The indexes and constraints in `Meta` are tuples; `makemigrations --check` finds no changes.
- **TypeScript:**
  - `client/.oxlintrc.json`: the correctness and suspicious categories, the rules of the Google guide, and type-aware rules (`oxlint-tsgolint`).
  - `client/.oxfmtrc.json`: the settings of gts.
  - `client/tools/check_names.ts`: the case of names, and no private fields (`#name`). Oxlint does not have these rules.
  - The names of files use snake_case. Exports are named.
- **The checked readers:** `str`, `num`, `bool`, `bytes`, `rec`, `listOf`, `opt`, `nullable`, `elementOf` and `definedOnly`. `opt` reads undefined and null as missing, as `??` does.
- **The engine and the UI:** The result of `ironbank.call` has the type of the result of the engine method. The engine methods give their types, not `Json`, and the UI uses these types (`Result<K>`).
- **Problems that the work found:**
  - The test build for the phone did not build after the update check, because 2 tests used Node modules.
  - The copies of the browser tests for the phone found their imports and titles by text between the symbols ".
  - The common field handlers of the sheets did not accept a `<select>`.
- **Editors:** `.vscode/extensions.json`, `.vscode/settings.json` and `.editorconfig`.
- **`bin/lint`** (and CI): `ruff check`, `ruff format --check`, Oxlint, `oxfmt --check` and the name check.
