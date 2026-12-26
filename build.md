# Build record

This file gives the decisions and the changes that we made when we built Tallybound, step by step. These decisions start from the plan in these files:
- [`prompt_enhancement.md`](./prompt_enhancement.md): the product decisions and the technical decisions
- [`protocol.md`](./protocol.md): the encryption and the sync
- [`design.md`](./design.md): the look and the feel.

If this file and those files are different, the entry in this file, which comes after them, is correct. We also write each change to the protocol into `protocol.md`, and that file continues to be the contract.

## Step 1b: the server

### Decisions

| Topic | Decision |
|---|---|
| Server admin | Only through the console. There is no admin screen, and no account is an admin. The commands are `signups`, `reset_signin` and `server_report` |
| First account | A new installation shows "Create the first account". (As built, the screen says "Create your account", as for each sign-up: `client/src/ui/screens/auth.ts:329`.) After that, sign-up follows `TALLYBOUND_ALLOW_SIGNUPS`, or the `signups` switch of the console |
| Sign-in reset | `reset_signin` prints a one-time link (it works one time, for 24 hours). The reset sets a new password, but it cannot unlock data. The user must also have a device or their recovery code, as before. Then the user locks the master key again with the new password |
| Passwords and passkeys | Each account starts with a password. After a user adds a passkey, the user can remove the password and become passkey-only. Then the user unlocks data with a device approval or with the recovery code |
| Security reports | First, the private vulnerability reporting of GitHub. As the alternative, the security email (`SECURITY.md`) |
| Backups | One copy: the off-site bucket if `LITESTREAM_REPLICA_URL` has a value, and if not, the folder on a different disk. Litestream 0.5 keeps one replica for each database. Thus "another disk plus off-site" (a decision from before) changed to "one or the other" |
| Repo files and CI | Added with the server, as separate commits |

### Defaults chosen while building (accepted)

- **Usernames:**
  - A username has 3 to 40 characters. Each character is a lowercase letter, a digit, `.`, `_` or `-`. The first character is a letter or a digit. Uppercase and lowercase letters are the same in usernames.
  - **Why:** other persons see usernames (for example "someone wants to join"). If usernames can use all of Unicode, a person can make a name that looks almost the same as the name of a different person. Then that person can act as the different person. Also, short names and unusual names are hard to type on a phone. The limit of 40 is only a reasonable maximum.
- **Rate limits:**
  - Sign-in: 10 tries in 15 minutes for each username, and 30 for each IP address
  - Salt requests: 60 each minute for each IP address
  - Sign-up: 10 each hour for each IP address
  - Passkey sign-in: 30 in 15 minutes for each IP address.
- **Snapshots:** the server keeps the last 3 for each workspace.
- **Managing members:** only the earner preset can invite persons, admit persons, change roles, remove members and rotate keys. Custom roles give only data scopes (`entity:action`).
- **Sessions:**
  - **Password changes:** when a user changes the password, the other devices of the account sign out. These devices keep their keys. Thus, when the user signs in again, the devices unlock as before.
  - **Renewal:** a device that is in use gets a new session one time each day. If nobody uses a device for approximately 6 months, the device is signed out.
- **Rules version:** changes that use content rules before `MIN_RULES_VERSION` (1 for now) are refused. When a release changes the content rules, we increase this value in the code.

### Changes to the plan

- **Workspace keys commit:** `create` and `rotate` contain a signed commitment to the workspace key. Devices refuse key copies that do not agree with the commitment. Only earners keep key copies for other members, and no member replaces the copy of a different member. This change came from a review. The review found that a sealed key copy alone did not show anything (protocol.md, Keys).
- **New `define-role` control entry:** this control entry is for custom roles (protocol.md, Control entries).
- **Byte layouts and rejection codes:** we made the decisions about them and wrote them into protocol.md. `spec/vectors/wire-v1.json` and `spec/vectors/rules-v1.json` pin them, and the 1c client must also pass these files.
- **The device picks the user ID at sign-up:** the device signs the `create` entry of the personal workspace before there is an account.
- **Refusals:** the server refuses entries that do not obey validity rules 1 to 3. Thus these entries are never in the log. When the server refuses a change, the next change of the device uses its `device_seq` again.
- **HSTS covers the app's own hostname only:** Tallybound usually runs on a subdomain of the domain of a person. Thus HSTS does not force HTTPS on the other subdomains of that person, and it does not preload them.

### As built

| Part | Version |
|---|---|
| Base images | Docker Hardened Images `dhi.io/python:3.14` (runtime) and `3.14-dev` (build) |
| Server | Django 6.1, uvicorn, Celery 5.7 |
| Queue | Valkey 9 |
| Backups | Litestream 0.5.19, copied from the official image of Litestream |
| Checks | Ruff, pip-audit, Gitleaks 8.30.1, actionlint |

**Tooling:**
- `bin/test`, `bin/lint` and `bin/run` run all the tools in containers. They install nothing on the host.
- For a local build, a sign-in to `dhi.io` is necessary. On macOS, sign in to Docker Desktop itself first. If you do not, Docker does not keep the credential.

**CI must have two repository secrets,** `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`. They are in the Actions secrets and also in the Dependabot secrets. Dependabot uses them through `registries:` in `.github/dependabot.yml` to sign in to `dhi.io`. Without them, the Dependabot updates for the hardened images did not work, from 2026-12-07.

### Verified

- **The shared vectors:** the server passes the two files. Argon2id and the key derivation give the same results as separate implementations that other persons wrote.
- **Concurrent writers:** when two processes append at the same time, `seq` has no missing numbers.
- **The whole stack:** it builds and starts from `compose.yaml`. Then it accepts a real sign-up, appends, a queued release by the worker, and a snapshot over HTTP.
- **Live updates:** the changes that the web process and the worker write both get to an open Server-Sent Events stream through Valkey.
- **Backups:** we erased a data volume and restored it from the disk copy, and each entry was the same as before. When `LITESTREAM_REPLICA_URL` has a value, Litestream replicates to that location and not to the disk.
- **Not yet run:** the CI workflows themselves. They pass actionlint, but they will run for the first time on the first push.

## Step 1c-1: the app's engine

This step is all the work of the app except the screens: the crypto, the validity rules, the local copy, sync, accounts, devices and membership. Step 1c-2 is the screens.

### Decisions

| Topic | Decision |
|---|---|
| Splitting step 1c | 1c-1 is the engine, with no screens. 1c-2 is the screens |
| Canonical CBOR | A standard library (cborg), not an encoder that we wrote |
| Screens never mocked up | We added them to the mock-up page to get a yes before 1c-2 |
| Real phones | In 1c-2: a test build that a Mac serves over Tailscale HTTPS, for phones on the tailnet |
| Member names | Each member sets a display name in each workspace, as content that the member signs. The username on the server is only the name to use if there is no display name, and a label tells this |
| Landing page | Built in 1c-2 |
| Password strength | zxcvbn-ts, which loads only on the password screens (1c-2) |
| Due rotations (a change to D6) | For a rotation that is due, a new password check is not necessary. A rotation is due after a member leaves or is removed, after a user reports a device lost, or after the keys are replaced. The devices of earners do it automatically, and it only gives protection. If a user selects "rotate now", the password is necessary, as before |
| Workspaces the server lists | For now, the docs give this as a limit (protocol.md, limit 9): the server could add the account to a workspace that the server made. We will do the pinning of workspaces to the workspaces that this account created or joined in a step after this one |
| Accepted as proposed | The workspace name is encrypted content that earners edit. The recovery code is in the key bundle. Formats that only devices read go into `protocol.md` before there is real data. A revoked device erases its copy, but an expired session does not. CI gets npm audit and a Dependabot npm entry. The end-to-end tests run with the rate limits off |

### Defaults chosen while building

- **Storage:**
  - There is one database for the device (account, keys, unsent changes).
  - There is one database for each workspace, so that the workspace of a viewer can be in memory while the device saves the other workspaces.
  - A change of role moves the copy. The role comes from the verified log, not from the list of the server.
  - A browser that refuses the private file system (the private windows of Safari) keeps all the data in memory.
- **Tabs:** for each device, one tab is the leader, and a Web Lock selects it. The other tabs send their calls to it over a BroadcastChannel. When the leader tab closes, the next tab becomes the leader. This is the "leader tab" of the decision record.
- **Live updates:** the app reads them from a `fetch` stream, not from `EventSource`, so that the same code runs in the worker and in the tests of Node.
- **A workspace that the server no longer lists** stays on the device with the mark "gone", and the device stops its sync. The device does not remove it automatically: the user can select to remove it from the device. The server can be incorrect (for example, if someone restored it from a backup from before), and members who left keep the data that they had, in all cases.
- **Content rules, version 1:** the workspace name and the display names have 1 to 60 characters.
- **Tests:**
  - The built-in test runner of Node runs the tests on the TypeScript as we wrote it.
  - TypeScript does a type check of the source.
  - Playwright controls Chromium, Firefox and WebKit.
- **Browsers keep the files of the app in their cache for 60 seconds** (the default of whitenoise). To keep files in the cache for a long time, the file names must contain a hash. These names come with the service worker in 1c-2.

### Changes to the plan

These are changes to the protocol, so we also wrote them into `protocol.md`.

- **Where Python and JavaScript could give different results,** the format now gives these rules:
  - Integers stay in the range ±(2⁵³ − 1).
  - `v` is the integer 1, never `true`.
  - The length of a text is a count of characters.
  - Names and scopes agree accurately with their pattern. Before, the checks of the server let a name or a scope end with a newline. Now these checks also look for an accurate agreement.

  New scenarios in the rule vectors pin each of these rules (`encoding_edges`).
- **Display names** are a `profile` entity. Only the member that the profile is for writes it. This is also true for viewers, and earners cannot write the profile of a different member. This is an exception in rule 2, on the server and in the vectors (`profiles`).
- **A due rotation** has no new password check. A rotation is due after a member leaves or is removed, after a user reports a device lost, or after the keys are replaced. The device of each earner does the rotation automatically immediately when it syncs, so the rotation cannot wait for a password. If a user selects "rotate now", that is a sensitive action, as before. The server and the client both record this as `rotation_due` in the state of the rules.
- **Formats that only devices read** are in `protocol.md`, with vectors that we generated independently in Python (`wire-v1.json` → `client_formats`):
  - The locked master key
  - The key bundle
  - The invite boxes and the role-name boxes
  - The pairing hand-over
  - Invite links and pairing links
  - Change payloads.

  The formats of snapshot files and reminder texts are also in it, for the time when we build those features.
- **Invite links name the workspace:** `/join/<workspace-id>/<invite-id>#…`. The join endpoints must have its ID.
- **Server additions the engine needed:**
  - **The server gives the recovery copy of the master key** to the signed-in sessions of the user. Without it, a user with no device could not unlock.
  - **A replacement of the recovery code** also replaces the key bundle that holds it.
  - **Each API response has `X-CSRFToken`.** Workers cannot read cookies, and the token changes at sign-in.
  - **The session of a revoked device ends at its next request, with `device_revoked`.** The app can see the difference between this and an expired session. The same thing occurs when the device signs in again with its ID, on all the sign-in paths.
  - **A list of members** (usernames), for the name with a label that the app shows if there is no display name.
  - **The server serves the built app** through whitenoise, under a Content Security Policy (the policy of Django).
- **An unsent change keeps its `change_id`.** If the device sends a change and the response is lost, the change is in the log from the first send. Thus the device does not send the change two times.

### As built

| Part | Version |
|---|---|
| Build image for the app | Docker Hardened Image `dhi.io/node:24-dev` (Node 24) |
| Crypto | libsodium-wrappers-sumo 0.8.4 |
| Local database | @sqlite.org/sqlite-wasm 3.54.1-build1, through its private-file-system pool |
| Canonical CBOR | cborg 7.0.0 |
| Build and types | esbuild 0.28.2, TypeScript 7.0.2 |
| Browser tests | Playwright 1.65.1, in the image of Microsoft with the same version |
| Serving the app | whitenoise 6.12.0 |

**Not installed yet:** Lit, the fonts and zxcvbn-ts come with the screens in 1c-2. Each version was published a minimum of two weeks before we pinned it. Packages install with their install scripts off.

**Tooling:**
- `bin/npm` runs npm or Node in the Node image.
- `bin/e2e` starts the real server with a new build of the app. Then it runs the Node tests of the engine and the browser tests against that server.
- `bin/lint` also does a type check of the app and runs `npm audit`.
- **CI:** the tests job runs the unit tests of the app. A new e2e job runs `bin/e2e`. The boot job makes sure that the image serves the app under its CSP. Dependabot monitors `client/`.

### Verified

- **The shared vectors:** the client passes the two files, and the formats that only devices read.
- **The engine against the real server,** in Node: 24 scenarios.
  - **Normal use:**
    - Sign-up, and sign-in on a second device
    - An invite, a join and an automatic admission
    - Display names
    - Custom roles, removal, a member who leaves, and rotation
    - Offline changes. Also, a refused change goes to "needs attention", while the next change gets into the log.
    - Approval of a device with a typed code and with a scanned link
    - The user unlocks with the recovery code, and replaces it
    - A change of the password
    - A user revokes a device, as a sign-out only and also as a lost or stolen device
    - The remaining device of the account, which is open at that time, locks and unlocks again. It does not identify the rotated key as planted.
    - If a key replacement for a lost device stops in the middle, it finishes when the device tries again, with the same new keys.
    - Live updates.
  - **A server that lies,** which the tests make when they change the responses of the real server. There is one test for each case that the protocol says devices find:
    - An altered change
    - A device that is not real
    - An inserted member
    - A join without the secret of the invite
    - A replay
    - A dropped change, with and without a gap in the numbers.

    There are also tests for a planted key, an invite workspace that is not real, a forged join request and a replaced pairing key. If a key comes late, the device gets it again and does not identify this as tampering. "verify again" makes a stopped workspace operate again.
- **The app in Chromium, Firefox and WebKit** (the builds of Playwright):
  - It loads under the CSP.
  - A signed-up device stays signed in and unlocked across reloads.
  - A second tab operates through the first tab, and becomes the leader when the first tab closes.
  - A private window keeps the data in memory as the alternative.
  - Live updates get to a different device.

  A spike also showed that the WebAssembly of libsodium and IndexedDB both work in a service worker, under the same CSP, in all three browsers.
- **The server:** 98 tests. These tests include:
  - Due rotations with a password check that is not recent (accepted), and a rotation that is not due (refused)
  - `device_revoked`
  - The CSRF header
  - The list of members
  - Display names.
- **Not yet verified:**
  - **CI** (verified after this): the new e2e job and the CSP check of the boot job passed on the pull request.
  - **Signing in with a reset link:** the server side has tests, but the side of the app must have a link that the admin console prints.
  - **Real Safari and iPhones, and Argon2's speed on phones:** these come with the real-phone tests in 1c-2.

### Left for later steps

- **Snapshots:** we wrote down the format, and the upload and the download come in a step after this one. Until then, a new device replays the full log. (We built them in step 7.)
- **In 1c-2:**
  - The service worker (push, app updates, caching for a long time)
  - The screens behind `/join`, `/pair` and `/reset-signin`.
- **In step 4:** adding recurring entries to the queue.
- **Later (decided in 1c-1):** the pinning of workspaces. With it, devices accept only the workspaces that this account created or joined, and the personal workspace records these workspaces as signed content. This closes limit 9 in protocol.md.

## Step 1c-2: the screens

This step made the screens in two pull requests. The first pull request made the design system that the screens use. Then the next pull request made the screens.

### Decisions

| Topic | Decision |
|---|---|
| Mock-ups of the new screens | Approved with no changes. They are in `design/mockups/` |
| New design pieces | Approved: text fields, password strength, code cards, tick boxes and choices, the QR tile, sheets and dialogs, red for one action only, list rows and tags, the "Can't verify" stamp, Settings at the bottom of the laptop sidebar, and the `I` key |
| Font for codes | Monaspace Radon, the same as for amounts |
| Font files | The web font files from the projects, with no changes, are in the repo with their licenses: Mona Sans v2.0.27 and Monaspace v1.400. Delius comes from its npm package. We stopped the use of the npm subsets: the subset of Radon had no ₹, and the two fonts reserve their names |
| QR code | `uqr`, added with the screens and loaded only on the unlock screen. We will try a light-on-dark code on real phones. We will keep it only if iPhone cameras and Android cameras both read it |
| Approving a device | One step, as the engine does it now. The approval screen shows the name of the new device as a help, not as a check (the security review changed this, below) |
| Signing out with changes not yet sent | First, send the changes that wait. If a change cannot be sent, ask before it is erased. This corrects the engine of 1c-1, in the screens PR |
| App lock | Built in 1c-2 as a screen lock, and the docs say that it is a screen lock: it does not encrypt the data that the device saves. It unlocks with a 6-digit PIN, or with face or fingerprint through a passkey on that device. It locks when the app opens and after a time away. Each device sets that time (5 minutes by default). After 5 incorrect PINs, the account password unlocks it, and the user selects a new PIN. Nothing is erased. Its screens are approved, in the mock-ups |
| License of design assets | AGPL-3.0-or-later, with the code: the icons, illustrations, textures and stylesheets are part of the app. Documentation and the logo stay CC BY-NC-SA 4.0. This changes the license decision in `prompt_enhancement.md` |
| The design system in the repo | Guidelines in `design.md`, values in `tokens.css`, components as CSS, assets as files, a gallery page, and the mock-ups. In examples and mock-ups, persons are roles and amounts are placeholders |
| Screens since the security review | Approved with no changes, in `design/mockups/`. These screens are: open invites on Members with Cancel, and Leave. The remove confirmation and the leave confirmation. An invite that does not work any more. A canceled request with Dismiss. A sign-out that did not finish, with Finish. Changes that did not count. Make a role. Notices for a failed sync and for an expired session |
| The device's name when approving | Shown before you tap Approve, and the approval is one tap, as before. The typed-code dialog shows the name of the device when the code is complete |
| "Changes that did not count" | Only changes that were refused for a correct reason: sends that the server refused, and changes that devices cannot apply. If the server did not refuse a change that it must refuse, the change shows only as a problem of the server. A notice shows it, and the notice opens "What did not pass the check". The device records which of the two it is when it examines the change (one database step) |
| Canceling one invite | First, a separate pull request (see "Canceling one invite") |

### Defaults chosen while building

- **Components are plain CSS on native elements.** Buttons, fields, tick boxes and `<dialog>` keep the keyboard, form and screen-reader behavior of the browser.
  - Only icons and illustrations are custom elements (`<ib-icon>`, `<ib-illustration>`). They put the SVG files inline, so CSS gives them their colors.
  - Lit comes with the screens that use it.
- **Tokens use `light-dark()`:** one list of values. `data-theme` on `<html>` overrides the setting of the device. For this, Safari 17.5 (May 2024) or a newer version is necessary. Versions before it show the app without its colors (accepted).
- **The CSP did not change.** The `data:` textures of the mock-up became files, and nothing uses `style=""`.
- **The gallery** is built only with `--gallery`. `bin/e2e` builds it, so the tests use the real CSP for it, and the image never contains it. `bin/gallery` serves it locally.
- **Sheets and dialogs** are one native `<dialog>`: a bottom sheet below 600px wide, and a centered dialog above that width.
- **The mock-up page links to the `tokens.css` of the app,** so that their colors cannot become different. The component CSS of the mock-up page did not change, because those screens were approved with no changes.
- **Color values are only in `tokens.css`.** `design.md` keeps the rules. We generated the values from the approved mock-up and the tables of `design.md`, and we compared the values with them.
- **The fonts are approximately 950 KB in total,** and most of this is the variable font of Radon (796 KB). The service worker will keep them in its cache permanently.

### Changes to the plan

- The fonts come from the releases of the projects, not from npm packages (above).
- The color tables of `design.md` moved into `tokens.css`, and a placeholder replaced the example amount from before.
- For the screens PR, the engine gets these items:
  - A sign-out that first sends the changes that wait
  - The app lock.
- **Invites: the secret left the log, and open invites are canceled** (protocol changes, also in `protocol.md`). We found this when we wrote the brief for the security review.
  - **The gap:** the secret of an invite was in the log, encrypted with the workspace key. Thus all members, also viewers, could read the secret of an open invite. Then a member could put a second account that they control into the role of the invite, also the earner role. The account was admitted automatically, with all the keys. A removed member could do the same, and also any person who had a lost device.
  - **The fix:**
    - **Only the link holds the secret.** The secret gives an Ed25519 invite key. The `invite` entry contains only the public half of that key (`invite_pk`), and the invitee signs their keys with the invite key. That proof replaces the MAC. The server and all devices examine it as a validity rule (`bad_proof`).
    - **The server examines the proof when a request comes,** so that no person without the link can take the one request of an invite. Before, any person who knew the ID of the invite could fill it with data of no value.
    - A `remove`, `leave`, `replace-keys` or lost-device `revoke-device` cancels all open invites, because the person who left possibly saw the link.
    - Requests that wait on a canceled invite are marked void, so that the invitee gets this information.
  - **Dropped:** a first version of this fix also made a rotation cancel open invites. It also refused invites while a rotation was due, because the secret was under the workspace key. Now that the secret is not in the log, these two items give no protection.
  - **Not chosen:** to seal the secret to each earner. Then the devices of viewers, and of earners who come after that, could not examine joins. Also, with that design, when an earner gets a lower role, the invites must then be canceled.
  - **v1 changed in place,** because there is no real data at this time. In the wire format, `invite_pk` replaces `secret_box` and `proof` replaces `mac`. In the rules, `invite_unusable` now also includes canceled invites, and `bad_proof` also includes joins. The rule vectors have two new scenarios, and now have 16 scenarios and 157 entries. `JoinRequest.mac` becomes `proof` (migration 0002).
  - **The device of an earner examines the invite again** against its verified log at each attempt to admit a person, not against the list of the server.
  - **For the screens:**
    - A mock-up of the "this invite was cancelled" state of the invitee (changed 2026-12-25: the app says "The invite was canceled", `client/src/ui/screens/join.ts:148`)
    - A way to dismiss a canceled request, because only an admission removes it from the device
    - The remove confirmation and the leave confirmation, which say that open invites will be canceled
    - Members lists open invites with a Cancel button. This button needs a `cancel-invite` control entry (built first: see "Canceling one invite", below). There is no "copy link again", because only the link holds the secret. Thus, if a user loses a link, the user must make a new invite.
- **Before a device leaves, it gets all the changes that it does not have.** Before this, a device that did not have all the changes could not leave: the server refused its entry as out of date. The tests that we wrote for the invite fix found this problem.

### Verified

- **Tokens:** two unit tests make sure that each accent color and group color is complete, in light and dark.
- **The mock-up page,** with its link changed to `tokens.css`, shows all 30 screens with each pixel the same as before: 120 of 120 screenshots, in light and dark, in two accents. We did this check before persons became roles and amounts became placeholders.
- **The gallery, under the app's real CSP, in Chromium, Firefox and WebKit:**
  - There are no CSP violations or console errors.
  - All three fonts load, and Radon shows ₹.
  - The paper grain and the ink texture of the stamps load, and the stamps paint.
  - The dialog opens and closes with Esc.
- **Everything else still passes:** the 24 engine scenarios against the real server, all 18 browser tests, the 29 unit tests of the client, and `bin/lint` (TypeScript, npm audit with 0 vulnerabilities).
- **Not yet verified:** real Safari and phones. They come with the screens, over Tailscale.
- **Invites:**
  - The invite key and the join proof are the same, byte for byte, on the two sides (libsodium and PyNaCl make the same key from the same seed).
  - The server refuses a join request that the key of the link did not sign, and the invite stays open for the real invitee.
  - The server refuses a `join` whose proof is not from the link. If a server that lies shows such a join to a device, the device stops as "can't verify" (`bad_proof`).
  - The server and the client get the same results on the two new vector scenarios. These scenarios include all the events that cancel invites, and a join that a member signed with the key of that member. A rotation, refused entries and a device signed out (not lost) cancel nothing, and a member can invite while a rotation is due.
  - If a server continues to list a request for a canceled invite, the device of the earner admits no person and seals no keys.
  - The device of an earner sees that the invite is open, but it does not see the removal. It tries one time, and the server refuses it as out of date. Then the device gets the new changes, and it does not try again.
  - On the honest path, the invitee who waits gets the information that the invite was canceled. The link does not work after that, and a new invite works.
  - All 100 server tests, 31 client unit tests, 27 engine scenarios and 18 browser tests pass.

### Canceling one invite

This change has a separate pull request, before the screens, because it changes the protocol.

| Topic | Decision |
|---|---|
| When | A separate pull request first, the same as for the invite fix. Then the screens |
| Who may cancel | In the words of the user, "any earner + whoever sent the invite": an earner, or the member who made the invite, also when that member is no longer an earner |
| A fresh password check (D6) | None: a cancel only removes access |

- **As built:**
  - A `cancel-invite` control entry that contains the invite ID. The two rule modules examine these conditions, in this sequence:
    1. There is an invite with that ID, and it is open. If not, the entry is refused as `invite_unusable`.
    2. The signer is an earner, or the signer made the invite. If not, the entry is refused as `earners_only`.

    Then the entry marks that one invite as used.
  - Invites record who made them, in the state that the device makes from the log.
  - The server refuses a request that waits through that invite, the same as for the events that cancel all invites.
  - The `cancelInvite` of the engine, with no password check. The list of open invites for Members comes with the screens.
  - **v1 changed in place again,** because there is no real data. The rule vectors have a new scenario, and now have 17 scenarios and 176 entries. The descriptions of `invite_unusable` and `earners_only` now include a cancel.
- **Verified:**
  - **The new scenario:** the server and the client get the same results on it. It includes a different earner who cancels, and the maker who cancels after the role of the maker changes to spender. It also includes a spender who cancels the invite of a different member. And it includes a cancel of an invite two times, of a used invite or of an invite that is not there. Other invites stay open.
  - **A server test:** the server accepts a cancel with a password check that is not recent. It refuses only the request on that invite, and the link does not work after that.
  - **An engine scenario:** there is no password check, the invitee gets the information, and the other invite lets the invitee in, as before.
  - **Everything else passes:** 112 server tests (1 skipped: the Valkey test), 33 unit tests, 34 engine scenarios, ruff and typecheck.

### The screens

These are the screens of step 1, which we built from the approved mock-ups: the landing page, sign-up and sign-in, the unlock screen, devices, members and joins, workspaces and notices, Settings, passkeys, the app lock and the service worker. Log, Budget and Books show their empty states until step 2.

| Topic | Decision |
|---|---|
| Packages | Lit 3.3.3, `uqr` 0.1.3, and zxcvbn-ts 4.3.0 with its common and English word lists, as in the decisions. Each package was published more than two weeks before we pinned it. `npm audit` finds nothing |
| Open invites on Members | Earners see all of them. A member who is no longer an earner sees the invites that the member made, because the member can cancel them, as before |
| App icon | A placeholder until there is a logo: "ib" in Delius on Marigold, rendered one time to PNG at 180, 192 and 512 pixels, in `client/assets/app-icon` |
| Notifications | In this pull request, as a switch for each device in Settings, as in the decisions |

- **Defaults chosen while building:**
  - **One element, `<ib-app>`, in the light DOM,** so that `app.css` applies. Screens are functions that give Lit templates, in groups by area in `client/src/ui/screens`. The state of a screen is in `app.view`, and it resets at each navigation. Nothing uses the reactive properties of Lit: actions call `requestUpdate()`. Thus, three toolchains (TypeScript, esbuild and the test runner of Node) do not have to have class-field and decorator settings.
  - **What the screens say and examine** (the words, the recovery-code check, the role descriptions) is in `ui/words.ts`, and the crypto of the app lock is in `ui/pin.ts`. These files do not use a page or the engine, so unit tests run them in Node.
  - **Paths:** the History API. For the paths of the app (`/join/…`, `/pair`, `/reset-signin`, `/settings`…), the server sends the page of the app. The server looks for files first, and `/api/` and paths with a dot never get the page.
  - **Link secrets** stay in the `#fragment`. If a user opens a link while the device is signed out or locked, the app keeps the link in `sessionStorage` for that tab. Then the app opens the link when the app is ready. Each screen removes the secret from the address bar after it reads the secret.
  - **The next screen after sign-in, sign-up or unlock** comes from the place where the status of the engine changes, before a person can tap. The app goes to the kept link, or to the log.
  - **Icons and illustrations put in their SVG when they are on the page,** not when the app makes them. Lit copies its templates with these elements inside. Children that are added during the copy cause Lit to put its values in the incorrect places.
  - **The heavy parts load when the app first uses them, through the code splitting of esbuild:** password strength (zxcvbn-ts and its word lists, approximately 840 KB gzipped, on the three password screens) and the QR code (`uqr`, approximately 5 KB gzipped, on the unlock screen).
  - **Device names** come from the browser ("Phone", "Laptop (Firefox)"), and the user can change them at sign-up.
  - **The landing page** can be disabled (`TALLYBOUND_LANDING_PAGE=false`), as its caption says. Then the address opens on sign-in. Its "About tallybound" link goes to the source code. The AGPL asks each copy that runs to offer the source code.
  - **The empty log, budget and books** say what they will show, and that accounts and spends come with the next version. That sentence is a placeholder that I wrote. Step 2 replaces these screens.
  - **"Confirm that it is you":** when the engine or the server asks for a recent check, the sheet that the action came from comes back after the check. Then the action runs again.
  - **Keyboard:** `1` to `4` change the screen, and `I` makes an invite on Members. This does not occur while the user types or while a sheet is open.
  - **While the app starts,** it shows the wordmark, not a blank page.
- **Passkeys:** the page runs the prompts of the browser, because workers cannot do this. The engine sends the options and the results to the server. After a passkey sign-in on a new device, the device stays locked until a different device approves it or the user uses the recovery code, as protocol.md says. When a device signs in again after its session expired, it keeps the data that it held.
- **The app lock**, which each device sets:
  - **Kept in the browser's storage for this site:** the PBKDF2 hash of a 6-digit PIN (200,000 rounds), the time away before it locks (5 minutes by default), and the incorrect tries
  - **Face or fingerprint:** a passkey that the app makes only for the lock. The device examines it against the public key that it kept at set-up (the server is not part of this, so it works offline)
  - **After 5 incorrect PINs,** the account password unlocks it (for this, a connection is necessary). Then the user selects a new PIN. Nothing is erased.
  - **To turn it on or off,** a recent password check is necessary. Settings says that it does not encrypt anything.
- **The service worker:**
  - **It keeps 17 of the 21 files of the app from the start.** The four files that it does not keep at the start are the password word lists. It keeps them after their first use.
  - **Each path of the app opens the kept page,** so the app opens offline. The service worker never touches `/api/`.
  - **Its version is a hash of all the files.** A new version waits until "A new version of Tallybound is ready. Reload". This moves all the tabs to the new version at the same time.
  - **Push notifications show built-in text** for the types that it knows (`join-waiting`) and nothing else.
- **Notifications:** a switch in Settings, under This device.
  - **When the user turns it on,** the app asks the browser. Then it gives the subscription of the device to the server.
  - **The device gives it to the server again each time that the app starts,** because after a new sign-in the server knows it as a new device.
  - **A sign-out first removes it** from the server.
  - **On an iPhone,** the browser offers it only when Tallybound is on the Home Screen.
- **Caching:** the server sends built files with a content hash in their name as files that never change.
- **Engine additions for the screens:**
  - A sign-out first sends the changes that wait. It gives back the changes that it could not send, and does not erase them.
  - Online or offline, and a failed sync for each workspace (offline is not a failure)
  - A "revoking" row for revocations that did not finish, with the name from the list of the server before the revocation
  - The name of the device before approval, found through the secret
  - Open invites, with who made them and when
  - Roles with the count of their members
  - A way to dismiss "needs attention" entries and canceled join requests
  - Push: the key of the server, and a way to save or remove the subscription of this device
  - Passkey calls.
- **"Needs attention" and the problems of the server** are now separate, at the place where the device examines each change. Rules 1 to 3 and `replayed` are the fault of the server. Content problems and `unreadable` are not. The server cannot be the author of a change that it cannot read, because the device of the author signed it. This takes one database step on the device. Entries from a read of the log keep what the change was, the same as entries from a send did before.
  - **Correction to question 3's background:** before this, only a replayed copy got into the two lists. A change that does not obey rules 1 to 3 is skipped before its envelope is read, so it never got to "needs attention".
- **Server additions:**
  - The device list shows which devices wait for approval, and from what time
  - A signed `revoke-device` entry also signs the device out. This is for the condition where the request to sign it out did not get to the server
  - The paths of the app, the landing-page switch and immutable caching.
- **Changes to the plan:**
  - One root element with screens as functions, not one element for each screen
  - The approve-by-code dialog shows the name of the device when the code is complete, and the approval uses the secret to find the device, as before.
- **Verified:**
  - **Unit tests, in Node:** the words, usernames, the recovery-code check, roles, devices, the PIN hash, and the answer of a face-or-fingerprint passkey. This answer is a real P-256 signature, which the check refuses for a different challenge, a person who is not verified, an incorrect type or changed data.
  - **Behavior, the engine against the real server:** a sign-out with an unsent change, a failed sync that the device records and then clears, open invites as earners and makers see them, a cancel, a canceled request that the device forgets, a dismissal, the name of a device that waits, an unfinished lost-device report that the app lists and finishes, a replayed copy that stays out of "needs attention", and a sign-out that first removes the push subscription.
  - **Functional, the server:** devices that wait, a signed revoke entry that signs the device out, the paths of the app, and the landing-page switch.
  - **Through the screens, in browsers under the real CSP:**
    - Sign-up, and the device stays signed in
    - Sign-out with an unsent change
    - An invite: the invitee signs up from the link, asks to join and is let in
    - A cancel of an invite
    - A change made offline, which is refused after the role changed. Then the user reviews it and dismisses it.
    - Passkeys, with the virtual authenticator of Chromium. The user adds a passkey and signs in with it on a device, and that device then shows the unlock screen and its QR code. A different device approves it with the typed code, and sees its name first.
    - The app lock
    - The user turns notifications on and off, with stubs for the permission of the browser and for push
    - The app opens offline after it loaded one time.

    These tests ran in Chromium locally. CI runs them in all three browsers, except the passkey, offline and notifications tests, which must have Chromium.
  - **Found by them, and fixed:**
    - A sign-out could show "You were signed out after a long time away". The cause was a request from the screen that came after the server ended the session and before the device erased its copy. The app identified it incorrectly as an expired session. (Changed 2026-12-25: the message is now "Tallybound signed you out after a long time away.", `client/src/ui/screens/auth.ts:502`. Changed again 2026-12-25 to STE: the second sentence is now "The data on this device stays.")
    - Members did not show a person who was let in until the user opened the screen again. Now, screens that load their data load it again after each refresh.
    - The device list continued to show "Signing out didn't finish" after the server refused the request, but there was nothing to finish (found in a review, and an engine test covers it).
    - In the WebKit of the test browser (the build of Playwright), Settings and the sign-out never became stable. The cause: a request to the browser for the push subscription without notification permission reloaded the page. Now the app asks for it only after the user gives permission.
  - **Caching, checked on the running server:** the server sends a hashed file as `immutable` for ten years. It sends the page, `main.js` and `sw.js` for 60 seconds, and the paths of the app with `no-cache`. All of them have the CSP.
  - **Visually compared with the mock-ups,** at phone and laptop widths, in light and dark: the landing page, the three steps of sign-up, sign-in, the shell and workspace list, a new household, Members, invites, joins and the wait, Settings, signed-in devices and approval by code, the app lock (off, selection of a PIN, on, locked), the status of a workspace, and changes that did not count.
- **Not yet verified:**
  - Real phones over Tailscale, and Safari and Firefox outside CI
  - A push alert that comes on a real phone
  - **Not visually examined at this time,** because they need a state that the walk-through cannot make (a tampered log), or because nobody opened them: "can't verify", the report of a lost device, the removal of a person, a leave, Make a role, and the notices. The passkey test gets to the unlock screen, but I did not examine it.
  - "Reload", which moves all the open tabs to a new version
  - Passkeys with real authenticators, and the face or fingerprint of the app lock in a browser at all (its signature check has a unit test). It is good to examine on real phones if the passkey of the lock shows with the sign-in passkeys.
- **Next, in a pull request of its own:** a notifications log on each device, for persons who keep notifications off.

### The notifications log

This is a list on each device of the events where you must do something, or that occurred to you, for persons who keep notifications off. The mock-ups say: "Agreed in step 1c-2: in-app notifications, built next". We built it in a separate pull request, after the screens.

| Topic | Decision |
|---|---|
| What it contains | A person joined a household that you are in. You were let in. The invite that you used was canceled. A new device of yours waits for approval. One of your devices was signed out or reported lost. Your role in a household changed. You were removed from a household. A change that you made did not count. The server stored a change that does not check out. When you tap a row, the device marks it as read and opens the place that it is about, with that household selected |
| What it does not contain | Activity (spends, budgets and other changes) stays in the Log tab and in the history of each entry, and the list does not show it again. "Someone is waiting to join" is not a row: the push alert covers it until the first device of an earner lets the person in, and then "joined" comes |
| Where | A bell with a dot in the top bar of the phone. Notifications above Settings in the sidebar of the laptop, with the number of unread rows. Notices at the top of screens continue to be for what is true now. When the user taps a push alert, it opens the log |
| Read and unread | For each device, with "Mark all as read" |
| Kept | Only on each device, from its first sync, for 90 days |
| Push alerts | Only for these rows, and only the rows that the server can see. Control entries are readable (protocol.md), so the alerts are for: a person who joins, a person who is let in, a canceled invite, a device that waits, is signed out or is reported lost, a role change and a removal. Like "someone is waiting to join", each alert has built-in text with no names, because names and households are encrypted. The device finds a change that did not count and a stored change that does not check out when it reads the data, so these stay in the app. Also, the second must not come from the server that it is about. Never for activity in the Log |
| Alert texts | As protocol.md (Push notifications) lists them, approved. A type that the app does not know shows "Something changed in Tallybound. Open it to see what.": an app that did not reload can get the types of a server with a newer version, and browsers make it necessary to show something |
| A device waiting for approval | The account details that the app gets for other purposes (`me`) list the devices of this account that wait for approval, with their names |

- **Decided for the Log, for the steps that build it:**
  - It includes all the events in each household that you are in, also your changes, because it records what occurred, and the person who did it is not important.
  - Alerts that no person made, for example a budget that goes above its limit, are rows in it.
  - It sends no push alerts.
- **Open, for when step 2's screens are drawn:**
  - The Log tab shows spends by their day. To hold edits, deletions and budget alerts, it becomes a record of changes by the time when they occurred, or it gets one such record next to the spends.
  - If it marks what is new since the last time that you looked at it.
  - If a budget that goes above its limit, or a change that a different person makes to your entry, also makes a notification. The server cannot see these two events. Thus, if there is such an alert, the device that made the change writes it and seals it to each member, as for reminders (protocol.md, Push notifications).
- **As built:**
  - **On the device:** a `notifications` table in its database, with one row for each event. A key makes the rows idempotent. In the log of each workspace, only entries above `notified_seq` count. The device sets this value when its first sync of that workspace ends. Thus a new device starts with no rows. If the device reads a copy again from seq 0 (a role change to viewer discards the copy), it records nothing, also after the 90-day prune.
  - **Where each row comes from:**
    - **someone joining, your role changed by someone else, and another of your devices signed out:** the control entries that a sync applies. A sign-out writes an entry into each workspace, so the key of that row is the device. The device that did the sign-out records the row as read.
    - **you were let in, and a device waiting:** the account details. If a device waits again (for example, if its pairing expired), that is a new row.
    - **a canceled invite:** the status of the join request.
    - **a change that did not count:** when it goes into "needs attention". Its key is its place in the log, or its row if the server refused it at the send.
    - **a stored change that does not check out:** one row for each sync that finds one or more of these changes above the mark.
  - **"You were removed"** is "You are no longer a member of …": the server does not send the `remove` entry to a removed member. Thus, the device records the row when the household is not on the list of that member any more. If the member leaves on a different device, or if the server loses the household, the result is the same, and the row says this. When a member leaves, the device that left drops the row of the household, so that device does not record it.
  - **The device adds the names when it reads the list:** the name that a member set for the household and role names. If a member did not set a name, the device uses their username while online. The username has a label, as on Members, because the server could change it. The list never opens a copy of a household that this device does not hold.
  - **When the user taps a row,** the device marks it as read, selects its household and opens its place. A row for a device that waits opens Signed-in devices, with Approve open while that device continues to wait. If the target of a row is not there any more, the row opens the place as it is now.
  - **On the server:** the server sends each alert after its change commits, through the task queue, the same as `join-waiting`. When a device is signed out, there is only one alert, if the request gets to the server first or if a signed entry gets there first. The alert does not go to the device that did the sign-out.
  - **Asking for the push subscription:** callers at the same time use one request together, and a flag in the storage of the tab stays during that request. If the page finds the flag when it loads, the last request reloaded the page (as the WebKit of the test browser did without permission). Thus that tab stops its requests. The worst result is one reload and the switch shows off for that tab. There is no loop.
- **Verified:**
  - **Unit:** the words of each row and where it opens, and Today, Yesterday or the day.
  - **Behavior, the engine against the real server:**
    - The device records each type of row one time: someone who joins, let in, a role change, a device that waits and a device that is signed out (one row for two workspaces), removed, a change that did not count, and a stored change that does not check out (the lying-server test)
    - Nothing from before the first sync
    - Nothing recorded two times when the device reads a copy again from seq 0, also after the rows are gone: a role change, and (the lying-server test) a stored change that does not check out
    - Read one, read all, and the read state for each device
    - The device keeps the rows for 90 days.
  - **Functional, the server:** who gets each alert (and no other person). When a device is signed out, there is one alert across the request and the entries, and the alert does not go to the device that did the sign-out. Also, `me` lists the devices that wait.
  - **Through the screens:**
    - When a person joins, the unread count of the earner shows. The row for that person opens the page of the member, and the count goes away. The list of the invitee says that the invitee was let in, and "Mark all as read" makes it read. These tests ran in Chromium and WebKit locally, and CI runs all three browsers.
    - With notifications on, the app opens again on Settings and shows them as on. This is correct although the new subscription request and the switch ask at the same time (Chromium, in place of push). This test does not pass without the shared request.
  - **Visually examined,** at laptop and phone widths, in light and dark: the count in the sidebar, the dot on the bell, the list, and the list after the user read it.
- **Not yet verified:**
  - An alert that comes on a real phone, and a tap on it
  - **on a real iPhone with notifications on:** close Tallybound and open it again, then open Settings. The WebKit of the test browser cannot get the permission. If the request reloads the page there too, the guard stops it after one reload, and Settings shows notifications as off for that visit.

## The security review

This section is about an external review of `main` at `e4323db` (2026-12-08). The reviewer read the code. The most important result was about members who use open invites. Pull request #9 corrected that problem, and the review examined #9 as a proposal. This pull request corrects the other results, as a separate pull request, before the screens of 1c-2.

### Decisions

| Topic | Decision |
|---|---|
| Order | First this pull request, then a pull request for efficiency, then the screens of 1c-2. The screens of 1c-2 use the faster sync |
| Inviting and approving a device | For both, a password or passkey check is necessary a short time before (D6). This is the same as for the removal of a person |
| Failed sign-ins | The server counts them for each pair of username and address (10 in 15 minutes). A higher limit applies to each username (100 in one hour). To lock out a person, an attacker must use many addresses. If the guesses come from many addresses, the limit for each username continues to make them slow |
| Approving a device | This continues to be one step. But the approval screen shows the name of the new device |

### Fixed here

Each change has one commit, and the message of the commit gives the reason. `protocol.md` also gives the changes that are visible in the protocol.
- **Security:**
  - Password settings that are less than the minimum are refused.
  - Unknown rules versions are refused (`rules_too_new`).
  - A refused admission does not stop rotations. The engine does not post a change that the rules refuse.
  - D6 applies to an invite and to the approval of a device.
  - Only one rotation that is due, with no other change, can go without D6.
  - The password is examined before the keys are replaced.
  - Malformed logs and misdirected logs stop with the status "can't verify".
  - The server stops at a control entry that it kept and that is not valid.
  - Trusted proxies are private addresses, and it is possible to change them. (Changed 2026-12-14: only loopback and the networks of Docker, see [The second security review](#the-second-security-review).)
  - The sign-in limits apply to each pair of username and address.
  - A tab that becomes the new leading tab does not do the writes again.
- **Fixes:**
  - Re-admission
  - Full key handouts (`keys_incomplete`)
  - No changes to workspaces that the device cannot verify
  - A check of the expiry of the invite on the device that admits the member
  - One response for all refused entries
  - The scopes of a role, not its name, identify a "viewer"
  - Snapshot downloads as a stream
  - Argon2 outside the write lock
  - A 400 response for malformed input
  - The pairing secret stays on the device.
- **Documented:** The server can see device names. Push reminders will have a signature. At this time, withdrawals do not have a signature.

### Left for later

- **With push notifications:** The reminder text has its signature inside the sealed box. As a result, the server cannot make a false notification. `protocol.md` gives the design.
- **With the recurring-entries client:** The withdrawal of an item in the queue becomes a signed entry, and the server cannot ignore it. At this time, the withdrawal is a usual request with no signature, and `protocol.md` tells this.
- **In 1c-2's screens:** These items are done (see "The screens", above):
  - If the revocation of a device stops before it is complete, it is possible to try it again. The engine keeps a "revoking" row, as it does for replaced keys. The server marks the device as revoked when the signed entry gets to the server.
  - `syncOnce` records a sync failure one time, for the screens to show. Before this, each caller discarded the failure.
  - The pairing approval shows the name of the new device.
- **The efficiency pull request:** This is done, and the next section tells about it. One item is not done: the removal of old items from the "needs attention" list of the device. That item waits for its screen in 1c-2.
- **The simplification pull request, after that:** This is done. Its section below tells about it. The section also gives the items that the pull request did not include, and the cause for each item.
- **When per-user Argon2 settings arrive:**
  - Devices also refuse settings that are lower than the last settings that they saw.
  - Under limits, `protocol.md` tells that different settings show which usernames exist.

### Efficiency (the second pull request)

Each change has one commit, and the message of the commit gives the reason.
- **Requests, measured by a new engine test:**
  - One change uses 3 requests (read, send, read). The old code used 6 requests (a count from the text of the old code), and also one more full sync when the live update came.
  - To get all the changes that it does not have, a device uses 1 request, plus one request for each workspace, all at the same time.
  - When live updates are on, as in the app, the numbers are the same. A live update starts a sync only if the device is behind after the syncs in progress are complete.
- **How:**
  - The keys of the device come with each page of the log, and the keys are read after the entries of the page. Thus, the separate request for keys and its second try are removed. If a key is missing, the server did not give it, and the key is not late.
  - Syncs join together. For each workspace, at most one sync runs and one sync waits. Subsequent callers use the sync that waits, not the sync that runs.
  - All workspaces sync at the same time.
  - The device gets join requests from the server only while an invite is open.
  - Sign-in, unlock and pairing use again the account that the server sent immediately before.
  - The first two changes of a new household go to the server together.
  - The device clears the outbox with one statement.
- **Server:**
  - For each batch, the server keeps wrapped keys with two queries and one bulk insert, not with three queries for each key.
  - The server syncs memberships only after control entries.
  - When the server adds items to the queue, it calculates the state again one time for each request.
  - The server appends the due recurring items of a workspace in one operation. If an item is not valid, the server removes it by its index.
  - For a log page, the server gets one more row. It does not read the workspace again.
  - Each process reads the salt key one time.
- **Live updates:**
  - The server publishes them on one channel for each member. It publishes to the members before the append and to the members after the append. Each process uses one connection pool for this.
  - All streams use one pool. A stream ends when its session or its device ends. The server examines this approximately one time for each heartbeat.
  - **Tested against real Valkey:** A test runs when `TALLYBOUND_TEST_REDIS_URL` has a value. This test passed against a `valkey/valkey:9` container. Since 25 December, `bin/test` starts the hardened Valkey image from `compose.yaml` and sets that variable. Thus, the test runs locally and in CI. The test found that streams subscribed after their opening frames. As a result, an append between these two events did not get a live update. Now, streams subscribe first. In CI, Redis is a mock, and CI tests the polling fallback and the items that the server publishes.
- **Also:**
  - A task that runs each day deletes join requests, sign-in resets and sent reminders 90 days after their use. It also deletes expired sessions.
  - A partial index gives the list of the problems of a workspace.
  - Follower tabs load the engine only when they become the leading tab. The download is the same, because the build does not divide the code. But now, follower tabs do not start libsodium or SQLite.
- **Changed from the plan:**
  - Live updates use one channel for each member, not one channel for each workspace. Thus, the news that a workspace let a member in continues to get to that member as a live update. Also, a membership query for each message is not necessary.
  - Sign-up used one sync for its one change before this pull request.
  - The separate endpoint for keys is removed, because the keys come with the log.
  - The deletion of old rows keeps each row for 90 days after its use. The "needs attention" list of the device waits for its screen in 1c-2, where persons can remove entries from the list.

### Simplification (the third pull request)

This pull request does not change the behavior. `protocol.md` and the shared vectors do not change. Both generators write the same vectors again, but the sealed box is different on each run, because it is random. The tests examine the same items as before. There is one small difference: the "not signed in" response of the live stream now has a `message`, as all other errors have.
- **Rules:**
  - On the device, one function (`mayWrite`) tells who may write a change, with the exception for display names. The rules use it, and the device also uses it before it puts a change in the queue.
  - On the server, one method (`current_device`) tells which device is current. The rules and the snapshot uploads use it.
  - On the server, `evaluate` gives "accept" or the code, as the function on the device does.
- **Device:**
  - There is one helper for each of these items:
    - To seal a workspace key
    - To set a new password
    - To delete a local copy
    - The key fields of the account.
  - The identity key of the account is part of `Me`.
  - The device signs control entries in one place. The four causes that stop the device when it applies the log have one base class.
  - The engine and the log use the same procedure to find if an entity exists.
  - The API client reads error responses in one place. The worker gives the responses to its own calls without a nested ternary.
  - New IDs come from `crypto.randomUUID()`.
  - These items are removed: exports that the code does not use, two storage methods that the code does not use, and a count of the changes that the user made, which no code read.
- **Server:**
  - There is one helper for each of these items:
    - The signed-in device
    - To read an entry from JSON, and to write an entry to JSON
    - The hash of the sign-in reset token
    - Error responses
    - The instance secrets that the server keeps (also the VAPID key, in the same file)
    - Crockford text.
  - Sign-up sets the password in the same way as the other paths.
  - `append` decodes each control body one time.
  - These items are removed: `LogEntry.control_type`, which no code read (with a migration), and a log line in the settings that did not print at any time.
- **Tests:**
  - On the server, there is one `post`, one `stale_reauth` and one `ms`. There are also `Member` helpers for a sign-in, a new household, an invite and join, and a key handout.
  - On the client, `opts`, `household` and a locked second device are in `helpers.ts`.
- **Already done by the earlier pull requests:**
  - The server stops at a bad control entry that it kept
  - The check of the rules version in the queue
  - The join MAC and its two checks
  - The repeated block in the tab takeover
  - The efficiency results.
- **Held out, with the reason:**
  - `whoami()` that gives hex IDs: Device IDs have dashes in all the places where the page sees them (`devices()`, `revokeDevice()`). Thus, hex IDs will replace one mismatch with a different mismatch.
  - To get `has_password` from the unusable-password mark of Django: This change is in the sign-in path, and a migration is also necessary. The change saves one column.
  - `LogEntry.author` and `received_at`: No code reads them, but they help to examine problems, thus we keep them.
  - To record "server misbehaved" or "needs attention" at the place where the code makes the decision: A schema step is necessary for this change, and it changes which items get to "needs attention". Thus, it goes with that screen in 1c-2.
  - One function for all the checks on an entry that the server gets: The checks give 400, 403 and 409, in that sequence. If one function does all the checks, the response that comes first changes.
  - `MIN_RULES_VERSION` stays in the settings, next to `MAX_RULES_VERSION`, where the tests override them.
  - `requestJoin` parses its link two times: It costs little to parse the link. If the code sends the result to the subsequent step, it adds a function.
  - A `currentDevice` on the device and a `may_write` on the server: Each will have one caller.
  - `syncAll` that uses `activeWorkspaces()` again: That function opens all copies before a sync starts. Thus, if one copy does not open, the syncs of all workspaces stop, not only the sync of that workspace.


## Step 2: accounts

Step 2 is about accounts and the money that moves between them. It has five pull requests, and each pull request is merged before the next one starts. Spends, refunds and import move to step 3, with heads.

### Decisions

| Topic | Decision |
|---|---|
| What step 2 covers | Accounts with opening balances, transfers, corrections and reconciling. Also, income (with interest credited and investment gains). Spends, refunds and import come in step 3, with heads |
| Fees, interest charged, cashback and investment losses | These are spends and refunds on a head, as all other spends and refunds are. A fee, interest charged or a loss is a spend, and cashback is a refund. An investment gain is income. They come in step 3, with spends. Transfers and card payments are not spend, as before. A correction is the only exception: no person knows the purpose of its money. Thus, it comes from money that is not given to a head at this time |
| Who records what | Spenders also record transfers, because a transfer does not change a budget. Earners keep accounts, income, opening balances and reconciling. Earners add loans, as they add all accounts. A part-payment is a transfer. Thus, each person who records transfers can record a part-payment, and this includes spenders. Who records EMIs comes with EMIs in step 3 |
| Adding | One Add button (`N` on a laptop) opens a list of all the kinds that you may add. The account itself is the last item. A spender sees only Transfer. From step 3, Spend and Refund are at the top of the list, and the button shows "Add spend" again |
| Closing an account | This is possible only at a zero balance. First, move the money to a different account. All devices apply this rule, thus a closed account does not hold money at any time. A closed account keeps its entries and history. It is not in the lists that you select from. You can open it again from Books |
| Income | Income goes into an account. It records which person the income is for, for the income check for each member in step 3 |
| Account types | Now, all the types of the plan: savings, current, credit card, cash, wallet, deposit, provident fund, mutual fund, loans taken and given, and your own types. Credit cards and loans show the amount that is owed. Card cycles, statement dates and due-date reminders come in step 4 |
| Loans | A loan is taken or given. Each loan is an account with an amount. If the loan is paid back in EMIs, it also has a schedule. The schedule has a rate for each day, week, month or year. It has an EMI after each number of days, weeks, months or years. It has a tenure in one of those periods, which must give a full number of EMIs. It also has the day of the first EMI. A schedule is optional (asked 2026-12-14). By default, the app changes a rate to the rate for one EMI in proportion (365 days in a year). If the user selects it, the app compounds the rate. The app calculates the principal and interest of each EMI, accurate to the paisa. The user can type the EMI to make it the same as the EMI of the lender, and then the plan uses that EMI. New terms apply from an EMI that you select. They start from the amount that the plan has left at that EMI. The previous EMIs keep the terms that applied before. The word is "EMI" for all periods. The chart shows the amount that is left over time: the plan against the recorded entries. Until step 3, the amount that is left changes only with recorded entries. Thus, no text says "paid" or "ahead". The record of EMIs comes in step 3, because the interest of an EMI is a spend on a head. In step 4, the app posts EMIs automatically. In step 2, a loan has its schedule, its chart and part-payments. Part-payments are transfers, and the user records them from the page of the loan ("Record a part-payment", or "Record money back" on a loan given). A loan can go to any person, with a typed name. Money lent in a household stays a debt between members (step 4). An EMI will be one entry that holds the two amounts. The app will save it as one item and show it as one line. If a loan is in progress when the user adds it, the loan starts from the amount owed on the day of the addition (from the schedule, and the user can change it). The real line of the chart starts on that day, and the plan line covers the full loan. A loan given is under Held |
| A member's account a household can use | In step 2, the member grants it, and the household records transfers with it, for example to add money to the joint account. All persons in the household who record transfers may use it, and this includes spenders. Viewers do not record. All members may grant one, and this includes viewers, but only for their own accounts. The owner's books get a "Moved to Home" entry. This entry is money that goes out of their account, and it is not a spend and not a transfer between their own accounts. How it counts for their share comes with member shares in step 3. The payment of spends from the account comes in step 3 |
| A member's account: what Home sees | Home sees its name, currency and starting day, and the entries that Home records with it. Home does not see its balance at any time. Home can record with it from the starting day of the account. Money can move in the two directions, but one side is always one of Home's own accounts (asked 2026-12-14) |
| A member's account: stopping, closing, renaming | After the member stops the sharing, the entries of Home with the account stay. After that, it is not possible to change or delete them, as with the entries of a closed account. If the member lets Home use the account again, corrections to these entries are possible. When the member closes the account, this also stops the sharing. A new name shows in Home (asked 2026-12-14) |
| A member's account: the owner's copy | It is not possible to change or delete the copy in the owner's books. "Change it in Home" opens the entry in Home. There is no alert when Home uses the account: the owner's books and the Log of Home show it. It is possible to share all open accounts, and this includes cards and loans. If the owner is in more than one household, the sheet asks which household (asked 2026-12-14) |
| A member removed before their device copied Home's last entries | This is accepted. Such an entry shows as a difference at the next reconcile, and a correction repairs it. When a member leaves, the device first copies all the entries (asked 2026-12-14) |
| Offline | Only spends and refunds operate offline. Thus, a connection is necessary for all the new items in step 2 |
| A workspace's main currency | The app gets it from the user when it is necessary for the first time. This occurs when a workspace without a main currency gets its first account, and when a person makes a household (the app puts in the value from the personal workspace). For the personal workspace, the app puts in a value from the region of the browser |
| Reconciling | The user ticks the entries since the last time that the account balanced. The app shows the likely causes (an entry for the same amount as the difference, an entry for half of it, a possible duplicate, an entry with a date after the statement). If no person finds the cause of a difference, the user can record it as a correction. The app shows it as a correction and does not count it as spend. The user can change an entry from before the last time that the account balanced, and then the account shows "Changed since it balanced" |
| The Log | The Log is one list of all the events, with the newest first, and each row shows the date of its entry. A dot marks the changes that other persons made since the last time that you opened the Log on this device. The Log holds all the items in the household: entries, accounts, reconciling, members and roles. Devices are not in the Log, because they belong to an account. The Log has filters by kind, account and person. It also has full-text search from one letter, in all scripts. Exact matches come first, then matches with a word that starts with the text, then matches that contain the text, and in each group the newest come first. Search covers notes, account names, the names of persons, kinds, and amounts by their digits ("590" finds ₹590.00). Capital letters and small letters are the same for search, but accents and vowel signs are different. Search runs on the device, thus it operates offline and the server does not see it at any time |
| A correction, later | The page of its account tells that the account has a correction, with the amount and the date. The next reconcile shows the correction in its list. Thus, the user can delete the correction when the cause becomes known |
| Entries before an account starts | The rules do not let a user add these entries, and all devices examine this. The date of an entry cannot be before the starting day of an account that the entry uses. The starting day of an account cannot move after its first entry. An entry on the starting day is correct, because the starting balance comes from a statement or the app of the bank on that day. The date picker starts on that day (asked 2026-12-14) |
| A long Log | The Log shows the newest 100 rows, and "Show older" shows 100 more. Search and the filters cover all the rows (asked 2026-12-14) |
| An unfinished reconcile | This device keeps its ticks until it balances. No data goes to other devices before that time (asked 2026-12-14) |
| Undoing a reconcile | Not in PR 3. It is not possible to undo a reconcile, and the next reconcile continues from it (asked 2026-12-14) |
| Corrections and alerts | If a different person deletes your correction, the app sends no alert. The deletion is part of reconciling, and reconciling sends no alerts. The dot in the Log shows it (asked 2026-12-14) |
| Changing a correction | Only deletion is possible. A correction is the difference on that day. Thus, to change it, the user must reconcile again (asked 2026-12-14) |
| Someone else changes or deletes your entry | This also gives a notification, with a phone alert. The server sees who made an entry and who changed it, but it does not see the change. Thus, the alert tells only that one of your entries changed: "Someone changed one of your entries. Open Tallybound to see which.", or "deleted". "Your entry" is an entry that you added. Accounts and reconciling do not send these |
| A budget going over (step 3) | Only in the Log |
| How it is stored | Content rules version 2. Each account is a separate record. An account with entries can be closed, but it cannot be deleted. An account with no entries can be deleted, from the first PR. Each entry is one change, and the type of the change is the kind of the entry. Thus, the server continues to apply the rules about who may write which change. The device calculates the two sides of an entry, and does not keep them separately. A change to the kind of an entry replaces the entry, and the new entry points to the entry that it replaces |
| Pull requests | 1. The rules-version fix, content rules 2, accounts and the main currency. 2. Transfers, income and corrections, the Log with its filters and search, and the alert. 3. Reconciling. 4. Loans. 5. A member's account a household can use |
| Screens | Agreed on 2026-12-13, in `design/mockups/` under "Agreed in step 2". When a pull request builds new components, they go into `design.md` |
| Other scripts | If our fonts do not have a character, the character comes from the fonts of the device. Delius and Mona Sans are only Latin, and Delius also does not have ₹ and most accented letters. There are no companion fonts |

### Changes to the plan

- **Build order:** Spends, refunds and import move from step 2 to step 3. Thus, step 2 is only accounts. The EMI split and burndown of loans come in step 2, not in step 4. The record of EMIs comes in step 3.
- **Fees, interest and cashback count:** In the plan, they were not spend. Now they are spends and refunds on a head, and users record them from step 3. Thus, each rupee that goes out comes from a head.
- **The Log:** The agreed Log (spends under the day when they occurred) becomes one list of changes, with the newest first.
- **Filters and search:** Filters on the Log, and full-text search (not in the plan before), come in step 2, not with the views of step 6. Saved views stay in step 6.
- **Corrections move to PR 3,** with reconciling. Reconciling is the only way to make a correction (asked 2026-12-14). PR 2 is transfers, income, the Log and the alert.

### Defaults chosen while building

- **Amounts** are full numbers of the smallest unit of a currency (paise), and not fractions. When a user makes an account, the account saves the decimal places of its currency (`minor`, from the browser). Thus, all devices read its amounts in the same way, also if the currency data of browsers changes subsequently.
- **Balances are signed as held:** A card that owes ₹12,400.00 has an opening balance of −1240000. Books shows the amount owed as a positive amount under Owed.
- **Account types** are kept as keys (`savings`, `card`, `pf` and more). Your own type is `own`, with its name in `own_type` and its side in `owed`. Cards and loans taken are owed. A loan given is held (`loan_taken`, `loan_given`).
- **Dates** without a time (the day from which an account starts) are `YYYY-MM-DD` text.
- **A personal workspace's record:** A personal workspace has no `workspace` record (it has no name) until its main currency is set, and that step makes the record. Thus, from version 2, the `name` of a workspace is optional. Version 1 continues to make it necessary.
- **A change is judged by the rules version it carries,** not by the newest version of the app. If not, a version 1 app refuses a change with version 1 that holds an account, and a version 2 app accepts it. This difference is permanent.
- **The currency and its decimal places cannot change** after a user makes an account (`fixed_field`). For a different currency, add an account.
- **Closing at a zero balance is a content rule** (`not_zero`), and all devices examine it (asked 2026-12-13: enforce it everywhere). If the balance is not zero, the devices refuse the closure of the account. They also refuse a change to the balance of a closed account. When two persons change one account at the same time, the sequence of the log gives the result, and all devices refuse the same change. Under version 2, the balance is the opening balance. From PR 2, devices keep a running balance for each account when they apply changes, thus the rule continues to be easy to calculate.
- **The region's currency** comes from the locale of the browser: the code of its region (`IN` → `INR`), or the euro for the euro countries. If there is no match, or more than one match, the app does not put in a value.
- **Names and symbols** of currencies come from the currency data of the browser, in English: "Indian rupee", "US dollars", "₹", "A$". Rupees use Indian grouping, and other currencies use international grouping.
- **Account calls need a connection:** They are refused offline, before an item goes into the queue. A change that the device sent before the connection stops stays in the queue. It goes out with the next sync, and it is not lost or made two times.
- **Entries (PR 2):**
  - The second amount of a transfer (`amount_to`) is there only when the currencies of the two accounts are different. 0 means no second amount, because it is not possible to remove a field after it has a value, and the wire format has no null.
  - A note can have a maximum of 200 characters. The count is in code points, as for names. An empty note clears the note.
  - Income records the person that it is for. This value is compared with the members only when it is set. Thus, if a member leaves subsequently, the member keeps their income, and it continues to be possible to change it.
- **Balances are worked out, never stored:** A balance is the starting balance plus the live entries of the account. The device calculates it each time that Books, the page of an account or a closure must have one. A total in a cache could become different between devices, and this difference can be permanent.
- **Who added an entry** is, on devices, the author of its first accepted change. On the server, it is the author of the first change that the server kept, and for this the server keeps the `entity_id` of each change. It identifies "your entry" for the alert and the notification.
- **The Log** comes from all the accepted changes on the device, and from these events: a member joins, leaves, is removed, or gets a different role. The rows are in the sequence of the log, with the newest first, and each day heading comes from the time when the change was made. The dot counts from the last position where this device showed the Log. Each member shows with the name that they set. If a member did not set a name, the Log shows the username from the server with its "Username" tag, as in Members. Changes to display names are not in the Log.
- **Not in PR 2:**
  - To judge again the changes that an older app marked as server problems (the note of PR 1): An app from before the fix of PR 1 stops at the first version 2 change of an earner. All transfers come after such a change, because the accounts of a transfer must exist first.
  - To change the kind of an entry: The drawings do not show it. Thus, delete the entry and add it again.

### To check while building

- **The rules version before the role check.** A device examines the role of a change (rule 2) before its rules version. Thus, an app that is not updated ignores a change that a newer role lets a person make (a spender's transfer), as a change from a server that misbehaves. It does not tell the user to update the app. The first PR examines the version first.
- **Every PR that adds entity types or scopes raises the content-rules version** and the rule vectors. If not, an app from the previous PR judges the new types as `unknown_entity_type`, and this is permanent.
- **A PR that makes an existing rule stricter** cannot trust the version that a change carries. The cause is that a tampered app could give a lower version, and then looser rules can judge its change. Thus, do one of these two steps. Increase the server's `MIN_RULES_VERSION` to the new version, and the server then refuses writes with a lower version (old apps can continue to read). Or, apply the stricter rule for all versions that a change carries. The second step is safe only when the rule is about items that only newer apps can make. PR 2's "no deleting an account with entries" is one, because an older app stops at the first entry that it cannot read. Version 2 only adds rules, thus no PR has to do this at this time.
- **The alert for a changed entry:** This is done in PR 2. The server keeps the `entity_id` of each change (a migration adds it for the changes that the server kept before). The first change for an entity tells who added it. The server cannot examine content rules. Thus, it can send an alert for a change that devices then ignore.
- **The grant's writer:** All members may grant an account. Thus, a grant that a spender or viewer writes must have an own-only rule, as a member's display name has. Also test the rules-version fix against that case.
- **Text lengths:** Name fields and note fields examine their length in the same way as devices (in code points). The `maxlength` of the browser counts an emoji as two, thus it refuses names that the rule accepts. PR 1 did this for account, household and display names, and PR 2 did it for notes.
- **A new action** (other than create, update and delete) shows as `malformed` on older apps, because `checkChange` examines actions before the rules version. A PR that adds a new action first moves that check after the version check.
- **The burndown's colors** go through the chart palette check before PR 4 merges. The check ran on 2026-12-14 for all 12 accents in the two themes, on the sheet color. Of its checks, three apply to a solid line against a dashed neutral line: color-blind separation, the normal-vision floor and contrast. The drawn pair (the text color of the accent, and the secondary ink for the plan) fails the normal-vision floor in 9 of the 24 and color-blind separation in 2. With the main ink for the plan, all 24 pass all three checks. Two checks are for categorical fills, and we ignored them: the chroma floor and the lightness band. All neutral colors fail the chroma floor. For all colors of the plan, the dark-theme text color of each accent is outside the lightness band, because these text colors are lighter, for contrast as text. The main ink is outside the lightness band in the light theme. **Chosen 2026-12-14:** the main ink, with dashes as before. On the same day, a different color replaced it: the plan uses the partner of the accent (see "A chart's color" under PR 4).

### PR 1: accounts and the main currency (as built)

- **The rules-version fix:** `checkChange` examines the `rules` of a change immediately after its signature (rule 1) and before the role of the author (rule 2). It throws `NewerRules`, and a workspace changes this into "update the app". The shared vectors do not change.
- **Content rules version 2** (`client/src/content.ts`):
  - A change is judged by the version that it carries.
  - Fields can be optional or fixed.
  - `workspace` gets an optional `currency`.
  - `account` is new, and an account can close only at a zero balance (`not_zero`).
  - `MAX_RULES_VERSION` is 2 on the server.
- **Engine:** `setMainCurrency`, `accounts`, `addAccount`, `editAccount`, `closeAccount`, `reopenAccount` and `deleteAccount`. A connection is necessary for all of them. `listWorkspaces` gives the main currency of each workspace. The money helpers are in `client/src/money.ts`.
- **Screens** (`client/src/ui/screens/books.ts`): As agreed in "Agreed in step 2, part 1" and its continuation.
  - **Books:** By currency, held and owed, with totals, and with the closed accounts at the bottom.
  - **An account's page.**
  - **Adding, editing, closing, reopening and deleting** an account.
  - **The currency picker.**
  - **The main currency,** which the app gets from the user before the first account and when a person makes a household.
  - **Add:** Until PR 2, it opens "Add an account" directly. On Books, `N` also does this.
- **Icons:** The icons of Lucide, from npm `lucide-static` 1.91.0 (1.94.0 since 2026-12-21), but not the marigold (`client/assets/icons/README.md`).

**Verified:**
- **Locally,** in capped containers:
  - The typecheck outside the screens
  - Unit tests: content rules, money, the rule vectors, wire and wording
  - The tests of the server for the rules version, and its rule vectors.
- **In CI** (PR #16):
  - Lint, with the full typecheck
  - The tests of the server
  - 42 engine and lying-server tests, with accounts across devices, a refused spender, a refusal offline, the main currency of a personal workspace, and a newer change that tells the user to update
  - 42 browser tests in Chromium, Firefox and WebKit, with the accounts flow and a household that must get its main currency. Where the browser cannot run the usual 6, they are skipped.
- **Found by CI and fixed:**
  - A personal workspace had no record to hold its main currency.
  - The sheet for the main currency depended on a refresh that could be in progress at that time.
- **Found by CI, fixed here, and older than this pull request:** WebKit's "live updates reach another signed-in device" did not pass two times, one time here and one time on a branch from `main`. It stopped at the sign-in of the second device, with an error that had no message. The likely cause: requests that a new device sends together before it has a CSRF token.
  - The app sends a request for `setup` when it opens, and the sign-in also sends one, for its first token. If these requests go together without a cookie, each request gets its own CSRF cookie. The browser keeps one cookie, and the app keeps the token from the other response. Then Django refuses the next POST with its HTML 403, and the app reports this as `server_error`.
  - A test against the server showed the same problem. Two first requests got different cookies. A cookie from one request with the token from the other request got a 403. The logs of CI did not keep the side of the server. Thus, the link to those two failures is a likely cause, but it is not proven. Now, `bin/e2e` prints the errors of the server when a run does not pass.
  - The app is changed: until a response gives a token, the requests of the app go one at a time. A unit test holds this behavior, and the test does not pass on the old code.

**Not yet verified:**
- **Once in CI, then passing:** Firefox's "a second tab works through the first" did not pass, with "this workspace can't be changed right now", during the hand-over between tabs. This pull request does not change that part, and the test passed on the other runs. The likely cause is a race in the hand-over (a hypothesis). Look for this problem again. **Found in PR 3:** The cause was not the hand-over. A refresh identified a household as gone, but a person made the household a very short time before. PR 3 corrected this.
- **On a real phone:** The Add button above the tabs, and the list of the currency picker.


### PR 2: transfers, income, the Log and the alert (as built)

- **Content rules version 3** (`client/src/content.ts`):
  - `transfer` and `income` are new.
  - Each entry is judged against the accounts as they are at the place of the entry in the log. A context that the copy of the workspace gives makes this possible.
  - The rules of an account move into one check on the account as the change leaves it. This check also covers delete.
  - The account rules that depend on entries apply for all versions that a change carries.
  - `MAX_RULES_VERSION` is 3 on the server.
- **Roles:** The spender preset gets transfers, on the server and on devices. Thus, the rule vectors got "a spender records a transfer". "Make a role" gives Transfers as an option.
- **Engine:**
  - `addEntry`, `editEntry` and `deleteEntry`, for transfers and income. A connection is necessary for all of them.
  - `accountEntries`, `log` and `markLogSeen`
  - Real balances in `accounts`
  - `listWorkspaces` gives the items that this user may write (`scopes`). Thus, Add shows only those items.
  - A notification when a different person changes or deletes your entry. The notification names the entry.
- **Server:** The `entity_id` of each change (migration `0004`), and the `entry-changed` and `entry-deleted` alerts.
- **Screens,** as agreed in "Agreed in step 2, part 2" and its continuation:
  - **Add:** The list, which shows only the items that your role may add. `N` opens it on Log and Books.
  - **Transfer and Income:** One currency or two, and the change and deletion of entries.
  - **An account's page:** Its entries by date, with the starting balance as the oldest row, and Add with the account already in the form.
  - **The Log:** Day headings, the dot, three filters, search (`/` on a laptop), and Show older.
  - **Notifications:** The new rows, which open the Log at that change.
- **Wording added while building,** agreed 2026-12-14:
  - The spender role tells about transfers, in Members and when a person joins.
  - Log rows for members: "Now Viewer, changed by you", "Left", "Removed by you"
  - For the deletion of income: "Its account's balance changes back"
  - The Account line in Add is "A new place money sits" until loans come.
  - Names that the server gave show "(username)" in pickers.
  - On a phone, the forms open as sheets, and the Log shows its three filters. Log rows also use the shorter wording on a laptop.
  - The notice for changes that did not count: "One of your changes wasn't allowed any more."

**Verified (locally, in capped containers):**
- The typecheck, with the test files
- Unit tests: content rules version 3, with the stricter account rules against version 2 changes
- The tests of the server for the rules version and the vectors, the alert, and the migration on a database that had changes before
- Ruff and ty
- The new pieces of the gallery, in light and dark.

**In CI** (PR #24):
- Lint, with the typecheck of the app and its tests, Ruff, ty and `uv audit`
- The tests of the server, with the alert and the migration
- 43 engine and lying-server tests, with entries across devices: a spender's transfer, an earner's income, two currencies, refusals (before the start, the same account, a closed account, an account with entries), changes and deletions that send a notification to the person who added the entry, the rows of the Log, and a repeated create that the Log ignores
- 45 browser tests in Chromium, Firefox and WebKit, with a transfer and income from Add, the search of the Log and a filter, and the page of an account. Where the browser cannot run the usual 6, they are skipped.
- **Found by CI and fixed:** The engine test thought that the maker of a household has no display name. But when a person makes a household, the device signs a display name.

**Not yet verified:**
- On a real phone: The Add list, the amount field, and the filters of the Log.

### PR 3: reconciling and corrections (as built)

- **Content rules version 4** (`client/src/content.ts`): `correction` (fixed fields, deleted and not changed) and `reconcile` (fixed and not deleted at any time, and its ticked entries must be live and on its account). `MAX_RULES_VERSION` is 4. Earners had all scopes before this change.
- **How reconciling works:**
  - The app saves a reconcile only when it balances, with the day of the statement, the balance of the bank and the ticked entries.
  - The next reconcile starts from the starting balance plus all the entries that are ticked until now, as Tallybound holds them now. Thus, a change to an earlier entry shows as a difference.
  - If an entry is not ticked (because it is not on that statement at that time), it shows again the next time.
  - "Changed since it balanced" means that the numbers of the last reconcile do not give the correct total now. It also means that an entry with a date before the day of the statement was added after the reconcile. The app calculates this when it reads the data.
  - The next reconcile names these changes:
    - Each ticked entry that was changed or deleted after the last reconcile (by the amount that it adds to the account, with who and when)
    - Each entry with a date before the statement that was added after the reconcile
    - A changed starting balance.
  - When the total of those changes is the same as the difference, the reconcile tells this. Thus, a user does not hide an incorrect change with a correction (asked 2026-12-14).
  - When the user saves a reconcile, the app removes the ticks for entries that are not on the account now. Then it examines again that the reconcile continues to balance. When the user records a correction, the app saves the reconcile with it.
  - The likely causes, with the most specific first (`client/src/reconcile.ts`, unit-tested):
    - An entry for the difference with a date after the statement
    - A duplicate
    - An entry for the same amount as the difference (tick it or remove its tick)
    - An entry for half of the difference in the opposite direction.
- **Engine:** `reconcileView`, `saveReconcile`, `saveReconcileDraft` (a device table, `reconcile_drafts`), and the `balancedOn`, `changedSince` and `corrections` of each account. Corrections go through `addEntry` and `deleteEntry`.
- **Screens,** as agreed in "Agreed in step 2, part 3" and its continuation: Reconcile (a route under the account), Balanced, the record and the deletion of a correction, the status of each account in Books and on its page, and reconciles and corrections in the Log.
- **Wording added while building,** agreed 2026-12-14:
  - The likely causes that the drawings did not show (a duplicate, the same amount as the difference in the two directions, half of it)
  - Corrections when the bank shows less, and for a card or loan
  - The "Changed since it balanced" panel
  - "Corrections" in the filter of the Log
  - The small lines
  - The behavior that a correction saves its reconcile, that a ticked entry stays ticked, and that the user types the day and balance of the bank into the summary card.

**Verified (locally, in capped containers):**
- The typecheck, with the test files
- Unit tests: content rules version 4, and the reconcile math and likely causes
- The tests of the server for the rules version
- The reconcile pieces of the gallery, in light and dark.

**Found by CI, fixed here, and older than this pull request:** Chromium's "a second tab works through the first" did not pass, with "this workspace can't be changed right now", as the Firefox test did one time in PR 1. We found the cause when we read the code, and an engine test that does not pass on the old code shows it again. A refresh of the workspace list sent its request immediately before a person made a household, and got the response immediately after. As a result, the refresh identified the new household as gone, thus the name of the household and the display name of its maker were refused. Now, a refresh ignores the workspaces that this device added after it sent the request for its list.

**In CI** (PR #26):
- Lint, with the typecheck of the app and its tests, Ruff, ty and `uv audit`
- The tests of the server
- 45 engine and lying-server tests, with reconciling (a first reconcile, the start point of the next reconcile, "Changed since it balanced" and the changes that it names, corrections, stale ticks that are removed, a refused spender) and the refresh race
- 48 browser tests in Chromium, Firefox and WebKit, with reconciling to balanced and a correction that is recorded and deleted. Where the browser cannot run the usual 6, they are skipped.
- **Found by CI and fixed:** An inline style that the CSP of the app blocks (the gallery test found it), and the kind of a change that the kind of an income entry overwrote.

**Not yet verified:**
- On a real phone: The ticks, and how the user types the balance of the bank.

### PR 4: loans (as built)

- **Content rules version 5** (`client/src/content.ts`): The two loan types and their fields (see `protocol.md`). The rule of a field now gets the version that the change carries. Thus, the type of the account can have more values at version 5. `MAX_RULES_VERSION` is 5. The rule vectors cover roles and scopes, thus they do not change. The account check that keeps a loan as a loan applies for all versions that a change carries, because only version 5 apps make loans. A content test holds this behavior for versions 2 to 4.
- **The math** (`client/src/loan.ts`, unit-tested against exact values that were calculated independently):
  - Amounts are in paise. The interest of each EMI is rounded half up, in full numbers, thus all devices get the same value.
  - In proportion: the rate for each year, month, week or day, scaled by the two periods, with a month as 365/12 days. Compounded: the rate for each EMI, which the app calculates one time and keeps with the terms.
  - The app calculates the EMI one time and keeps it. The last EMI of the last terms clears the amount that is left.
  - If a month is too short for the day of the first EMI, the EMI is on the last day of that month. In the subsequent months, the EMI goes back to that day.
  - "Change the terms" keeps the day of the last EMI, but not if the user types an EMI. If the user types an EMI, it counts the EMIs that are necessary to clear the amount that is left.
  - Some terms are possible in the rules, but no form makes them (an EMI each 1,000 years, 36,500 of them). These terms stop the plan at year 9999, and Books continues to operate. Dates use `setUTCFullYear`, because `Date.UTC` reads years 0–99 as 1900–1999.
- **What is left, against the plan:** The plan starts one period before the first EMI, from the amount borrowed. The recorded line starts on the starting day of the loan, from the amount owed on that day. A projection uses the plan from that day with the amount owed on that day, minus all recorded entries. This gives the split of the next EMI and "brings the last EMI to …".
- **EMIs worked out on what was left** (question 12, answered 2026-12-14: both ways, the user picks). Such a loan keeps `emi_base` and `emi_base_on`: the amount that was left on the day when the EMIs were added.
  - The plan starts from that amount. The projection starts on that day, from the amount that the entries show as left on that day, and only subsequent entries count. Thus, if an entry has a date on or before that day, but a person records it subsequently, it moves the end of the plan, not the EMIs.
  - A unit test uses a loan given of ₹40,000.00, with ₹15,000.00 back, and then 10 EMIs on the ₹25,000.00 that is left. The plan line starts on that day.
  - The page's "brings the last EMI to …" also counts a late entry, as a total, because the app does not keep the day when the entry was recorded. The sheets load the entries of the loan themselves, thus the amount that is left does not come from a stale list at any time.
- **Engine:** A loan taken is owed. There are no new calls: a loan is an account, and the device calculates the plan from the fields and entries of the loan.
- **Screens,** as agreed in "Agreed in step 2, part 4" and its continuation (`client/src/ui/screens/loans.ts`):
  - **Books:** The line of a loan shows the number of EMIs that are due until now, or "No schedule", or "Paid off" / "Paid back".
  - **A loan's page:**
    - The amount that is left
    - "Record a part-payment" or "Record money back" (Transfer with the loan already in the form)
    - The EMIs that are due until now, and the effect of part-payments
    - The burndown with its tooltip (pointer or arrow keys), and "Show the numbers"
    - The color of the chart, from twelve dots
    - The split of the next EMI.
  - **Adding a loan:** "Lent to" for a loan given, the amount, "Paid in EMIs", the rate, the interval, the tenure and the first EMI. Also, the choice of in proportion or compounded when the periods are different, the EMI with "Change", and the amount owed on the starting day. The app calculates this amount from the schedule until the user types a value.
  - **Editing a loan:** Its own fields, with no type to select, and "Change the terms" (or "Add EMIs" on a loan with no EMIs).
    - A new amount makes the app calculate all EMIs again, and each set of terms continues to end at the same point as before. A new amount also removes an EMI of a lender that the user typed (asked 2026-12-14). The form tells this.
    - "Owed on the day you start" follows a new amount while its value is the same as the value from the previous terms (asked 2026-12-14, question 15).
    - On EMIs worked out on what was left, a new starting balance makes the app calculate them again on the amount that was left on that day. The form tells this.
    - "That day" cannot move after the day when the EMIs were added. The first EMI cannot move to that day or before it.
  - **Adding EMIs to a loan with none:** "Calculate the EMIs from": the amount that is left today (the default) or the amount of the loan. The form shows this choice while the first EMI is in the future and the amount that is left is different from the amount of the loan (asked 2026-12-14, question 15).
  - **Reconcile:** "The lender says you owe, on" and "Friend owes you, on". **The Log:** "Loan's terms changed by …".
  - **Add:** The Account line shows "A new place money sits, or a loan", as in the drawing of part 1.
- **Wording and behavior added while building,** agreed 2026-12-14: These are in the list in question 11 of the build checklist, but with one difference: a new amount makes the app calculate the EMIs again. The list has these items:
  - Refused type changes
  - Projections from the balance of the starting day
  - The defaults
  - The changes to a loan
  - The keys of the chart
  - Books, which keeps the reconcile status of a loan
  - The new lines and errors.

**Verified (locally, in capped containers):**
- The typecheck outside the lit types of the screens
- Unit tests: content rules version 5 (with the loan rule against versions 2 to 4), and the loan math against exact values, month ends, other periods, a change of terms, and the limits of the rules
- The workspace tests of the server, with the rules version
- The loan pieces of the gallery from the source CSS, in light and dark, at phone and laptop widths, with the kept columns of the table when the table scrolls. Found and corrected: the tooltip was too narrow for long amounts
- The palette check (see "To check while building").

**In CI** (PR #27, run on 9816772):
- Lint, with the typecheck of the app and its tests
- 121 server tests and 90 unit tests
- 46 engine and lying-server tests, with loans taken and given, a part-payment and money back, changed terms that a different member sees, and refused loans (no amount, "Lent to" on a loan taken, loan fields on cash, a type change, terms that do not start at EMI 1)
- 51 browser tests in Chromium, Firefox and WebKit, with: the addition of a loan with EMIs, a part-payment from its page, the tooltip of the chart by keyboard, "Show the numbers", a change of the terms, the line in the Log, a new amount with the starting balance that follows it, and a loan given with money back, then EMIs on the amount that is left, then Edit on them. Where the browser cannot run the usual 6, they are skipped.
- **Found by CI and fixed:** The browser test looked for the Log at `/log`, but the Log is at `/`.

**Not yet verified:**
- On a real phone: The loan form, the tooltip of the chart by touch, and the kept columns of the table.

**A chart's color** (checklist question 16, answered 2026-12-14). These options were refused: three fixed palettes, then a partner from the 12 accents and a plan in the main ink. Agreed: twelve plain dots under the chart select one of the accents for the chart of that loan, and the device keeps the selection. The plan has dashes in the partner of that accent (`--acc-pair` in `tokens.css`), from all colors, but with the accents preferred. Each partner keeps one hue in the two themes, at OKLCH lightness 0.45 to 0.85, as far from the text shade of the accent as the checks let it be. The search used 5° steps, and then the palette tool examined the results against the light sheet (#FFFDF9) and the dark sheet (#26221C). Only the three checks that apply to lines applied, as for the default at all times: separation for normal vision and all three types of color blindness, and contrast. Each pair passes all three checks in the two themes. The lowest separation for each pair (full reports in the design folder):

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

The partners in the list were agreed (2026-12-14, question 17).

The three error lines on EMIs worked out on what was left were agreed as written (2026-12-14).


### PR 5: a member's account a household can use (as built)

- **Content rules version 6** (`client/src/content.ts`): The `profile` of a member lists the accounts that the member lets the household use (`accounts`). The personal workspace gets `moved`, which is the owner's copy. `MAX_RULES_VERSION` is 6 on the server.
- **Why the profile:** The server lets only a member write their own profile, for all roles, and this is not new. Thus, viewers can share their accounts, and no person can share the accounts of a different person. The server does not change. The ID of each entry is the ID of the personal account of the member. This ID is inside the encrypted payload, thus the server does not see it at any time.
- **Rules:** The device finds a member's account as it finds an account. The member's account is closed when the sharing stops or when its owner is not a member. Thus, new entries and changes to earlier entries are refused (4a). Dates start from its own starting day (3b). It takes only transfers, with one of Home's own accounts on the other side (`member_account`). An account in the list is not removed at any time, and its currency stays the same. Its starting day cannot move after the first entry of Home with it.
- **Copies (protocol.md, D2):** After each sync of a household, the owner's device calculates a copy of each transfer with their accounts. Then it writes, changes or deletes copies in their personal workspace, to make them the same. The ID of a copy is keyed with the UMK and the seq from which the entry named the account. If the device cannot write a copy (because its account closed after that), the copy waits for the next sync. A refused copy, for example a delete from a second device, does not show to any person as a problem. When a member leaves a household, the device first makes all the copies, and it does the same when the member stops the sharing.
- **Following the account:** When the member gives it a new name or moves its starting day, the device first changes the household's entry (Home can refuse the day). When the member closes it, the device examines the balance, stops all households that use it, copies the items from before, examines the balance again, and then closes the account.
- **Engine:** `memberAccounts`, `sharing` and `shareAccount`. `accountEntries` and the Log name a member's account as Home does ("Partner's Savings", "Your Savings"). The Log gives separate rows (`shared`) for the start of sharing, the stop of sharing, and new names. A copy shows "Copied from Home. Recorded by Partner".
- **Screens,** as agreed in "Agreed in step 2, part 5" and its continuation:
  - Books, and the page of a member's account, in the household
  - The two groups of the transfer form
  - An earlier entry, which opens read-only
  - The page of your account, with who can use it, the links to let a household use it or to stop, "Waiting to sync Home" when the last sync of that household was not successful, and the copies. Each copy opens to "Change it in Home" or "See it in Home".
- **Wording added while building** (not drawn):
  - The reason for a refused change: "A member's account can only take transfers with the household's own accounts"
  - For an entry of a member who left: "Partner isn't in Home any more, so this transfer can't change." (and the same line on Books for the account of that member). (Changed later: the app says "Partner is not in Home any more", `client/src/ui/screens/books.ts:316` and `client/src/ui/screens/entries.ts:633`.)
  - The Log rows of a copy when Home changes or deletes the entry: "Changed in Home" and "Deleted in Home"
  - The sharing sheet says "like topping up a joint account" where the drawing named Joint savings.
  - The "Recorded" line of a copy has no date, because the copy does not know when Home recorded it.
  - These were agreed as written (2026-12-14).

**Verified (locally, in capped containers):**
- The typecheck of the app. The typecheck of the test files did not run here, because the container does not have the types of Node. Thus, CI is its first run.
- 94 unit tests in 12 files, and all pass. Content rules version 6 and the ID of a copy are among them. The engine and lying-server tests must have the server, and they run in CI.
- The new pieces of the gallery, in light.

**In CI** (PR #28, run on 5ac1393):
- Lint, with the typecheck of the app and its tests
- 121 server tests and 94 unit tests
- 47 engine and lying-server tests, with: a viewer who lets Home use their Savings, transfers in the two directions that are copied on two devices, a change that moves a copy away and back, a new name that Home follows, a starting day that is refused after the first entry of Home, and the stop of sharing, with new and changed entries refused after it
- 54 browser tests in Chromium, Firefox and WebKit, with: you let Home use your Savings, you add money to Joint savings with it in Home, the copy on the page of your account, and the stop of sharing. 6 are skipped, as before: passkeys, offline and notifications in Firefox and WebKit.

**Not yet verified:**
- On a real phone: The sharing sheet and the grouped account picker.

## The second security review

This is an external review of `main` at `f4386f7` (2026-12-14), from the code. One pull request has its fixes. Then one pull request is for efficiency, then one is for simplification, and then step 3 starts.

### Decisions

| Topic | Decision |
|---|---|
| Order | First the fixes, then efficiency, then simplification, then step 3 |
| Moving someone off earner | The change cancels all open invites, as a removal does. Thus a member who is no longer an earner cannot use a link that they saw |
| Canceling an invite | Only earners can cancel an invite. Step 1's rule let the member who made the invite cancel it when they were not an earner. Now this is not possible. All open invites are canceled when a member stops being an earner, so that rule was only important at that moment. Selected on 2026-12-14 |
| A device's certificate and changes | The server accepts a `device` entry, and a change's `device_id`, only for the session's own device. Thus an unlocked phone cannot add the key of a different device |
| Changing the PIN | A recent password check is necessary, as when a user turns the lock on or off |
| Leaving a shared workspace | A recent password check is necessary (D6) |
| Trusted proxies | Loopback and `172.16.0.0/12` (Docker's default networks). These include the case where a proxy on the same machine gets to the app through Docker's gateway. CI makes sure that, through Docker's published port, the gateway shows as the client, and that the app accepts the gateway's `X-Forwarded-For` |
| Pairings from a signed-out device | The app does not show them for approval |

### Fixed here

Each fix has one commit, and the commit message gives the cause. `protocol.md` also gives the changes that the protocol shows. The shared vectors also have the change to the join proof.
- **Security:**
  - When an earner stops being an earner, the open invites are canceled.
  - A device writes a certificate, and sends changes, only for itself.
  - The app lock closes an open sheet. It counts each PIN try (one at a time, counted before the check). Also, the password is necessary before a change of the PIN.
  - To leave a workspace, a recent password check is necessary.
  - The server examines the password check for each control entry under the write lock. Thus two requests at the same time cannot get a rotation that is not due past the check.
  - Only a change to a person's own entry sends them an alert.
  - A live stream ends when its session ends: at sign-out, when the session expires, or after a password change.
  - The join proof contains the user ID of the person who joins.
  - The app refuses password settings above 10 passes or 1 GiB.
  - The trusted proxies are loopback and Docker's networks.
  - The app does not show the pairing of a signed-out device.
- **Fixes:**
  - If a retry of a device sign-out is refused, the sign-out stays on the list, so that it can complete.
  - One damaged workspace does not stop the releases of all the other workspaces now.
  - A member who left, and then is let in again, does not stay in a waiting state now.
  - A control entry whose type is not text is refused, and does not cause a 500.
  - When the reconcile reads history, an ignored create does not cause a deleted entry to show again now.
- **v1 changed in place again,** because there is no real data. The signed input of the join proof now also has the user ID of the person who joins. The rule vectors get a `bad_proof` case, for a proof made for a different account (17 scenarios, 180 entries). These logs, written before this change, do not verify now:
  - A log that has a join in it.
  - A log in which a non-earner canceled an invite that they made.
  - A log in which a person joined through an invite that stayed open when the member who made it stopped being an earner.
- **Documented in `protocol.md`:**
  - The reminder format has no signature until push is built.
  - Sign-in limits can keep one username out of password sign-in for an hour.
  - Sign-up tells if a username is in use.

### Wording

- A change of the PIN: "Changing the PIN needs your password."
- To leave a workspace: "Leaving {name} needs your password."
- Password settings above the maximum: "the server asked for password settings Tallybound doesn't allow; it may have been tampered with"
- (Changed 2026-12-25, when the app's words changed to STE: a change of the PIN and a leave now show "Type your password to do this." (`client/src/ui/app.ts:440`). The error for the password settings is now "the server asked for password settings that Tallybound does not allow. Possibly, a person tampered with the server" (`client/src/engine.ts:2334`).)

### Efficiency (the second review's second pull request)

Each change has one commit, and the commit message gives the cause.
- **Requests, measured by engine tests:**
  - A catch-up that finds nothing new sends no event, so the open screen does not load again.
  - A sign-in makes no `GET me` when a pass is in the queue in the same way as the worker puts it there.
  - A sign-up makes 3 requests after the sign-up itself. Before, it made 5.
  - When the app lists a household where each member has a name, it makes no requests.
  - The app does not send again a push subscription that the server has.
- **Opening the app:** the page and the worker use one pass together (`catchUp`). `needsPassword` reads the account that the last sync got. `GET setup` runs only while the user is signed out. The app sends the push subscription only when the browser's subscription changed, or one time each day, because the server deletes a subscription that the push service calls gone. The signed-out screens wait for `GET setup`.
- **On the device:**
  - There is an index on changes by entity. Thus the history of an entity is not a scan of the full workspace.
  - The open screen loads again only for an event about its own workspace (or the list, or notifications). One exception is the list of households that use a personal account: this list loads after each refresh. The engine tells about the list only when it changed. A refresh that comes during a different refresh waits for a single rerun after that refresh.
  - The device does not copy a household's transfers while neither log moved since a pass that changed nothing.
  - The entities of one type come in one query, and the live entries come one time for each content check.
  - The device makes the number and date formatters one time, the currency list one time, and the words for the Log's rows one time for each load.
  - The device gets usernames only for a member who has no display name.
  - When a user replaces keys after a device is lost, the device does not read each log again.
- **Held out, with the reason:**
  - Correct-and-balance keeps two syncs. The reconcile can tick the correction only after the correction is applied (`bad_tick`).
  - To share an account, the app continues to read the household before it writes, because it writes the full list again.
  - A new household continues to read its log before its first writes, because the role check must have this read.
  - Each refresh continues to ask the server about each join request that waits. Usually, there are none.
  - The device does not remove old items from its "needs attention" list. An item stays until a user removes it (selected on 2026-12-15).
  - The items of the review that have a low value (C.1.10).

### Simplification (the second review's third pull request)

Each change has one commit, and the commit message gives the cause. Nothing that a person sees changes, but the fixes below are an exception. A test changes only if the commit tells about that change.
- **Rules written once (C.2):**
  - Which accounts are owed (`owes()`), and the sign that shows with their balance (`owedSign()`).
  - The entry kinds are next to `effects()`. The rule vectors have the kinds whose author gets an alert, and a test compares the app's list with the server's list (the vectors have no other changes).
  - When a member's account is closed to the household.
  - `check_change` and `checkChange` find the last seq of a device themselves, so no caller decodes the envelope to get it.
  - `ApiError.endsSession`, and one `Device.revoked()` query.
  - The length limits of the screens come from `content.ts`.
- **The engine (C.3):**
  - Notifications get the names of persons through `nameMap`, one time for each workspace.
  - One `recordAttention()`.
  - `Workspace.profileAccounts()`.
  - `lastChangeAfter` and `fieldChange` replace hand-written queries.
  - `copyId` goes through `wire.ts`.
  - The page calls `requireReauth` itself.
  - Membership comes from `rules.isMember`.
- **The screens (C.4):** `typedAmount()`, `loadOnce()`, `leftAt()`, `termsFrom()`, one table of the main screens, `isPreset()`, `showToggle()`, `marked()`, `copyText()`, `offline()` and `isEarner()`. Also, the screens use the helpers that some screens bypassed before.
- **The server (C.5):** the alert for a waiting join goes through `alerts.after_commit`.
- **Tests (C.6):** `Member.reauth()` and `MIN_KDF` on the server. Also a shared `join()`, and one persistent-profile fixture for the browser tests.
- **Fixed on the way:**
  - The example amounts on an account sheet had two decimals for all currencies.
  - A reconcile could connect a change to an account's starting balance with a duplicate create of the account. All devices ignore that duplicate create.
  - A new leading tab now sends again five calls that are safe to repeat. Before, it told the user to try again.
- **Done since it was held out:** the record of a server's misbehavior at the place where the code gives the verdict. The first review's simplification left this item for 1c-2, and it was built then (`changes.server_fault`, 8b7af75).
- **Evaluated one by one (chosen 2026-12-15),** because each item could change the behavior:
  - Done in the next pull request:
    - Write permission by scopes, not by role name, for the account buttons of Books and for the household's name (C.2.9). The result is the same for each role that this app makes. This is because the role sheet shows only spends, refunds and transfers, and the Add list uses scopes too.
    - The offline line on the three sheets that turned their button off and did not tell why: Record correction, Add EMIs and Change terms (from C.3.8).
    - `syncAll`'s second outbox pass is removed (C.3.10). `copyMoves` sends the copies that it writes. Thus the second pass only gave a second try for a workspace whose sync failed with changes not sent. The retry each minute also sends those changes.
    - The invite lifetime comes from `content.ts`, for the engine and for the invite sheet (C.2.12).
    - The length check of the join proof is removed (C.5.3). `wire.verify` also refuses a proof of an incorrect length, so the answer stays 403 `bad_proof`.
  - Not done:
    - A connection check in `write()` (C.3.8). A new name for the household and a new display name are step 1 changes, which go into a queue offline. Only the calls of step 2 must have a connection (its Offline decision). The account reads must have their own check in all cases.
    - Sync retries in the engine (C.3.9). The engine also runs only while a tab is open. Thus the advantage is one retry each minute in place of one for each tab. But for this, a timer must stop at sign-out and when the app locks.
    - `whoami()` that gives plain hex. Device ids have dashes in all places where the page sees them, so plain hex would mix two forms. `meHex` is the only conversion.
- **Held out: each would change what someone sees or does:**
  - One new-password field for sign-up and Settings (C.4.5). The field in Settings has no Show/Hide.
  - The screens let the rules do the length checks (the rest of C.2.1). A refusal gets to the page with its `code`, but the screens do the check first and tell it in their own words.
  - `wsName` where a screen writes its own fallback (C.4.7). The sheet's list uses "a household" in lower case, and "Personal" when there is no workspace. In these places, `wsName` gives "A household".
  - `initial()` on Members (C.4.7). With it, an empty name would show "?", but now it shows nothing.
- **Held out: the fix costs more than the copy, or is not one:**
  - The stop-sharing line for close and delete (C.3.2), the reconcile's account lookup, and the locked-account save (C.3.11).
  - The loan edit in its click handler (C.4.1). A move of it removes no copy.
  - The role fallbacks on Members and the role words of the join screen (C.4.4), because they are different.
  - The two lists of own accounts plus members' accounts, the PIN digits, "you / their name / someone", and the exports that only their own file uses (C.4.7).
  - "changed by X on DATE" (C.4.7). The two lines of the reconcile use the same `who()` and `when()` at this time.
  - `error()` for the two messages of the app lock (C.4.7). The code builds each message from a condition, so the helper adds a line.
  - The counter of `adds` (C.3.10). `max(rowid)` repeats after the highest row is deleted, because `workspaces` has no AUTOINCREMENT. Also, it does not move when a workspace is added again.
  - In `copyMoves`, the step that ignores copies that are not sent (C.3.10). `existing()` reads applied entities, not the outbox, so this step is necessary.

### The held-out simplifications (the second review's fourth pull request)

These are the five items, selected on 2026-12-15, from the items above that could change the behavior. Each item has one commit:
- Books' account buttons and the household's name use `may()` for the action that the engine writes: `account:create`, `account:update` (to close and to open again are edits), `account:delete` and `workspace:update`. Members keeps `isEarner`, because by role the rules let only earners make its changes. There are two gaps that no role of this app can get to. The first account in a workspace with no main currency also writes the `workspace` record. And Delete is with the edit links, so it must also have `account:update`.
- Record correction, Add EMIs and Change terms tell why their button is off while the app is offline.
- `syncAll` makes one pass.
- `INVITE_DAYS` is in `content.ts`, for the engine and the invite sheet.
- `wire.verify` does the check of the join proof's length, and the relay test sends a short proof and a long proof.

### Reconcile by its address (a fix after the held-out simplifications)

Then loans and reconcile got the same check (asked 2026-12-15). Loans need no change. Add EMIs and Change the terms open from Edit account, which asks for `account:update`, and the part-payment asks for `transfer:create`. Reconcile's button asks for `reconcile:create`. But its address opened the page to all roles, with Save as balanced, Record a correction and Delete the correction, and then the engine and the server refused these actions. Now, after the workspace is known, the page shows "Your role can't reconcile accounts." in place of these, so an earner's page does not flash this text while it loads. (Changed 2026-12-25: the text is now "Your role cannot reconcile accounts.", `client/src/ui/screens/reconcile.ts:157`.)

## Tooling: uv and ty

This change has its own pull request, at the same time as step 2.

### Decisions

| Topic | Decision |
|---|---|
| The server's packages | uv, in place of pip. `server/pyproject.toml` gives the list of packages, and `server/uv.lock` pins each package with its hashes |
| The server's types | ty, which `bin/lint` and CI run. Selected in place of mypy: in one test run on this code, mypy with its Django plugin reported fields that the models have, such as `Device.user_id`, and ty did not. Nobody examined why mypy did this |
| The app's tests | They also get a typecheck, with Node's types (`@types/node`) |

### Defaults chosen while building

- **uv comes from Docker's hardened image** (`dhi.io/uv`), as Python and Node do, and only the build stages have it. It installs into `/venv` with the image's own Python. It compiles the packages at install, as pip did, because the runtime image does not write bytecode at any time.
- **The lock keeps the versions pip had:** the move did not upgrade a package. ty 1.4.0 and django-stubs 6.1.3 are new. pip-audit and the packages that it needed are removed.
- **Audits:** `uv audit` replaces pip-audit. It now also examines the packages of the checks. uv identifies the command as experimental. But uv's version is pinned, so the command changes only when we upgrade uv.
- **What ty found:** no bugs that could occur, but places where the types did not tell what the code makes sure of.
  - `key32` let a key be missing, but no caller asked for this. This is removed, so the function always returns 32 bytes.
  - Sign-in does a check for the user next to the password result. The collection of a pairing waits for its two saved halves. Thus the types now agree with what the code relied on before.
  - The code gets a workspace's log entries directly through `LogEntry`, because ty does not follow reverse relations at this time.
  - These items have `ty: ignore` and a cause: a field that `.annotate()` adds, the user's UUID primary key, the nonce and ciphertext of a change entry, and the streaming responses of the test client.
- **The app's test files:** `client/tsconfig.test.json` adds Node's types for `test/` and `e2e/` only, so the app's own code continues to have no access to Node's APIs. It also reads the app's declarations for `.svg` and `.css` imports, for tests that get to them.

### Verified

- **Locally:**
  - ty, Ruff and `uv audit` pass on the dev image that was built from the lock.
  - `uv audit` fails when it finds problems. With a lock pinned to an old Django, it exited 1, with 51 known vulnerabilities.
  - `bin/run uv add` adds a package to `pyproject.toml` and pins it in `uv.lock`.
  - 119 server tests (1 skipped: the Valkey one).
  - The two typechecks: they find a type error in a test file, and the app's own code does not see Node's types.
  - This pull request, merged with step 2's first pull request after one fix there: its packages install and the two typechecks pass. Only this file has a conflict.
- **In CI** (PR #17, before rebasing onto step 2's first pull request):
  - Lint: Ruff, ty, `uv audit` (56 packages, none with known vulnerabilities) and the two typechecks.
  - The server's tests.
  - The boot job: the runtime image starts with the packages that uv installed.
  - 40 engine and lying-server tests, and 39 browser tests (the usual 6 skipped).

## Python 3.15 and Node 26

This change has its own pull request. It takes Dependabot's #20 and #23 together (asked 2026-12-14: upgrade now).

### Decisions

| Topic | Decision |
|---|---|
| Python | 3.15, in the build and runtime images. `requires-python` and Ruff's `target-version` follow. Django supports 3.15 from 6.1.3, and we use 6.1.4 |
| Node | 26 in all places: the Dockerfile's app build, `bin/npm`, `bin/e2e` and `engines`, with `@types/node` 26. Thus the build, the typecheck and the tests of the app use the same Node. Dependabot changed only the Dockerfile |
| With them | Litestream 0.5.20 (bug fixes to compaction, to restore in follow mode and to the WAL across restarts), Delius 5.3.1 and Playwright 1.66.0 |

### Verified

- **The lock:** the versions are the same. Only the Python 3.14 wheels are removed from `server/uv.lock`.
- **Locally, on the new images:** `bin/lint` in full (Ruff, ty, `uv audit`, Django's deployment checks, the two typechecks, npm audit), 121 server tests (1 skipped: the Valkey one), and 68 of the app's unit tests (the 43 skipped tests must have a server, and they run in CI).

## Step 3: heads and budgets

Step 3 has heads in groups, spends and refunds, months, income, Home's shares, long-term money, the record of EMIs, and import. These come in seven pull requests, and each pull request merges before the next one starts. Then stickers come in an eighth pull request. The questions came in three rounds on 2026-12-16.

### Decisions

| Topic | Decision |
|---|---|
| Pull requests | 1. Groups and heads, spends, refunds, moves between heads, and Books' sum. 2. Months, head types, deficits, and the Budget with each head's ledger. 3. Income: expected income, the check and leftovers. 4. Home and its members: the ratio, your Home head, Home's spends paid from a member's account, and "Moved to Home". 5. Where long-term money is, and its check. 6. The record of EMIs. 7. Import, with snapshots first if a timed import is too slow. 8. Stickers |
| Budget head | The name that persons see in all places where the word is alone: titles, buttons, the Add list, Books, the Log, notifications, errors and empty screens. The short word "head" stays where a budget head is named next to it, as in the spend form's "More heads". These notes and the code use "head". Agreed 2026-12-17. |
| Heads | Heads are in groups. Each spend goes to one head, with amounts only, and each head has one currency. There are four types: monthly, yearly (spread monthly), every few years (spread monthly), and a target by a date. The monthly amount of a target is calculated again each month from the money that is left to save. The form has all the fields from PR 1 (type, amount, target and date, currency, Home's shares), and each field is kept until it is used. A head that is added during a month gets the full amount of that month. A target's date is selected as a month, and the date is the last day of that month. A target's monthly amount is the money left to save over the months left (this month included), rounded up to the minor unit. For a yearly head, the monthly amount is a twelfth. For an every-few-years head, it is a twelfth of the share for one year. These are rounded to the nearest minor unit (asked 2026-12-17). A target uses the workspace's months: "by November" ends with the month that has the name November. Its month is the month in which it is added, or a subsequent month. A target also tells what counts toward it: "What it holds" or "What was added". With "What it holds", money spent from the target is saved again over the months left. With "What's been put in", the count is each month's money, plus moves in, less moves out, so spends and refunds do not change it. In that case, its row and its page show the money that was put in: "₹60,000.00 of ₹1,20,000.00 put in" (asked 2026-12-18) |
| Changing heads before step 5 | Only additions. A head can be changed or deleted while no spend, refund or move names it. This is also true again if they are all deleted. After that, changes wait for the models of step 5. A group's name and color, and a head's group, can change at any time, because they are labels. A group can be deleted while it is empty. The page of a used head has "Change group" for earners, next to "Other changes come with a later version of Tallybound." (asked 2026-12-17). (Changed 2026-12-22: the app does not show that line now. The page has Rename, Change group and "Change its amount in a draft": `client/src/ui/screens/budget.ts:885`.) A target's answers (see below) are the only other change that a used head accepts (asked 2026-12-18) |
| Months | Each workspace's month starts on a fixed day, which the workspace selects one time. From PR 1, the app asks for this day with the first head, with a confirm step. The day can be from the 1st to the 31st, and a month without that day starts on its last day (asked 2026-12-17). The rules refuse a head until its workspace's day is set. With two or more members, the rules also refuse it until Home's ratio is set, if the head does not have its own shares (asked 2026-12-17). This decision stayed when the question came again on the same day. Thus a household with one member may have no ratio, and PR 4 counts that member as 100% until an earner sets the new ratio. A rule, and a way to start a month by hand, come in step 5. A month that ended stays open: an entry with a date in it changes its ledger and its carry-over. A month that starts on the 1st to the 15th gets the name of the month in which it starts. A month that starts on the 16th or after gets the name of the month in which it ends. A head's first month is the month that contains the day on which the head was added, by the date on the device that added it. This month is kept with the head, so all devices agree. An entry with an earlier date counts in that first month and keeps its own date. An entry with a date after today counts immediately, in its own month. Each device calculates the current month from its own date (asked 2026-12-18) |
| A head's money | Each device calculates it, and no device writes it. A month's new money repays the head's deficit first, and the money that is left stays in the head. Each month, a head gets its money for the month, also when the head is new or not used. The Budget's title gives the name of the month ("December budget" on a laptop, "December" on a phone, and "Budget" until the first head). The title is above the money left in its monthly heads in that month, for each currency. Yearly, every-few-years and target heads show the money that they saved of their amount in place of this, and they are not in that line (asked 2026-12-18) |
| Moving money | Earners move money by hand, at any time, between heads or between a head and "Not yet given to a budget head". A move between two heads must be in one currency. A move to or from "Not yet given to a budget head" is in the head's currency. A move cannot be changed. It can only be deleted and made again (asked 2026-12-17). Each move is in the Log. Move between budget heads is the third item in the Add list, for earners, and it is also on a head's page |
| Who records what | Earners keep groups, heads, moves, months, expected income and long-term holdings. Spenders and earners record spends and refunds. Each person who records spends and transfers also records EMIs, spenders included. Make a role shows EMIs (Add, Edit, Delete). The other items stay with earners, so Make a role does not show them |
| Adding | Spend and Refund are at the top of the Add list, and the button shows "Add spend" again. Add spend has no "Paid by" and no split until debts come in step 4. The account tells who paid. A spend across two currencies asks for the two amounts, and nothing is converted. Its line gives the name of the card for a card, and the name of the account for all other accounts. The budget head chips are the heads of your own latest spends and refunds in the workspace, from all devices. The app does not show loans as the account of a spend or a refund until EMIs tell how loans and spends connect (asked 2026-12-17) |
| Offline | Spends and refunds work offline. All other new items must have a connection, EMIs included, because an EMI moves two accounts. An item that is saved but not sent shows in all places immediately, and its Log row shows "Not sent yet". If a person edits or deletes it before it is sent, the edit or delete is sent after it, as a separate change. If the others refuse it, it is removed, and "Changes that didn't count" shows it (asked 2026-12-17). A target's answer also works offline, as a spend does (asked 2026-12-18) |
| Books | The reconcile tells if the entries are correct. When each account with a statement balanced, and none changed after that, Books shows "Every account matches its statement", with the Balanced stamp. Before that, it shows how many accounts are left to reconcile. Cash has no statement, so the count does not include it. The sum shows when there is an account, also before there is a head (asked 2026-12-17). The sum is: heads plus "Not yet given to a budget head" equals the money in the accounts, for each currency. When there are two or more currencies, each sum has the name of its currency above it. The sum is always correct, because each entry moves the two sides. Thus it shows plainly, and it becomes red only when "Not yet given to a budget head" is below zero (asked 2026-12-16). Each loan counts from the day it was added. The sum does not include its starting balance, so a loan that started before does not push "Not yet given to a budget head" far below zero. "Loans count from the day they were added." is below the sum. Home's sum does not include the accounts that a member lets Home use (asked 2026-12-17) |
| Income | Expected income is set one time, from the month in which it is set, with a confirm step. A change to it waits for step 5. Your own books get it first. Home's expected income, from its members' shares, comes with PR 4. The check is below the Budget's month line. It shows expected income, the money that budget heads get (their money for the month, plus moves from "Not yet given to a budget head", less moves back) and the leftover. Then it shows the income that came in up to now, of all kinds, and the days on which it came in. When budget heads get more than the expected income, the check becomes red and tells by how much. A budget head, a move from "Not yet given to a budget head", and income in a different currency also ask for their amount in the main currency, which the check counts. For a head, the check uses the rate that its two amounts give. A month's leftover is the income that came in, less the money that budget heads got. The app asks about it only when it is more than zero. It stays in "Not yet given to a budget head". After its month ends, each time Budget opens, it asks which account holds the leftover, until someone answers. One sheet shows all the months that wait, oldest first, and Save waits for an account for each month. The sheet shows open accounts in the main currency, but not cards or loans, and it works offline. Only the account is kept, and the Log shows it. The app does not ask about months before expected income was set. To move the leftover, a person records a transfer by hand |
| Home's ratio | Home has one ratio. An earner sets it one time, with Home's first head, and a head can override it when the head is added. Shares are rounded so that their sum is the correct total (largest remainder). When a member joins or leaves, the app asks an earner for the new ratio, which applies from the next month. Until then, the old ratio stays, and a new member has no share |
| Your Home head | There is one for each household and currency, in your own books. It shows the money that you keep for Home. It is made for you when Home gets its first head. It has the name of the household, it is in a "Households" group, and it cannot be deleted while you are a member. Each month, your share of all Home's heads goes into it. Money that you move to Home, and Home's spends paid from your account, come out of it. Your own device writes these (protocol D2 and D3) |
| Home's income check | Each member is expected to give Home their share of the money that Home's heads get each month. The ratio gives this share. These count as given: money moved in from an account that they let Home use, Home's spends paid from such an account, and income in Home marked as theirs. For money from an account that Home cannot use: let Home use that account, also if it is cash, and record a transfer. If not, the money is recorded in the two books by hand |
| Home's spends from a member's account | Each person in Home who records spends may pay from an account that a member lets Home use. The spend counts as the money of that member, given to Home. The owner's device copies it into their books, out of their Home head, and the copy cannot be changed there |
| Long-term money | Each long-term head tells which accounts hold its money, and how much. The check shows where that is different from the money saved. When a month starts, Budget shows earners a list of each long-term head's new money, with "Record transfer" and "Not now". "Record transfer" opens with these values: the amount, the account that holds the head's money as the destination, and the account from the last time as the source. If more than one account holds a head's money, the app asks which one. When an earner records the transfer, it adds to the money that the account holds for the head. "Not now" hides the list until Budget opens again. The list stays until the month ends, and then the money counts as not moved at that time. Long-term heads are yearly, every-few-years and target heads. The money that an account holds for one is calculated from entries: the transfers for the head, the spends and refunds on it from an account that holds it, and the money that the account had before Tallybound. Earners add this last amount for each account, and they can only delete it and add it again. If a spend is more than the money that an account holds, the head owes the difference, and the money of subsequent months goes back into it. The list shows the money that got to a head this month, less the money moved for it after that, and never more than its gap. Accounts that hold a head's money are in the head's currency. They are not cards or loans, and in Home, they are Home's own accounts. The check is on the head's page ("Held in"), on its row, and on a line in Books for all persons. An account cannot close while it holds a head's money, or while it is owed a head's money (asked 2026-12-18) |
| EMIs | A person records an EMI from a loan's page: one entry, with one amount on one budget head, as the bank shows it (asked 2026-12-19). Its principal and interest are calculated from the amount that is actually left. The app keeps them with the EMI and shows them in small text. "Change split" accepts the lender's split. The EMI gives the name of the EMI that it pays, and the form starts with the oldest EMI that is not recorded. On a loan given, there is no head, and the interest is income. "This was an EMI" changes an earlier transfer into an EMI, and the EMI is saved first. From the day after an EMI is due, the loan's page shows it as not recorded, with one notice for each EMI. The app does not count an EMI as paid without a record. For a loan with no schedule, a person types the split when they record EMIs. In Books' sum, an EMI on a loan taken counts as money that is gone, as its head counts it (asked 2026-12-19) |
| Import | Import goes into one or more accounts. It uses the template (with an account column for more than one account) or the CSV of any bank, with its columns matched one time for each account. The app marks possible duplicates (the same account and amount within 3 days), but it does not remove them. The two halves of a transfer are joined after a yes for each pair. "Undo this import" removes the entries that nobody changed after the import. Imported spends may have no head. They come out of "Not yet given to a budget head" until each one gets a head, and Budget shows them in a list. Only imports may have no head |
| A head going over | The Log gets a row that no person made, and the Budget shows "Over". There is no notification. The row comes when a change puts a month below zero, and that month was not below zero before. That month can be the change's own month, or a subsequent month that its carry-over gets to, and the row has the amount of the first such month. For an entry with a date after today, the check counts as if its month's money is in, so its row does not come and go (asked 2026-12-18). While the head is over, the row shows "Monthly. January's money repays this first" |
| A head's page | All the months since the head started, newest first. Each month shows its lines, and then its own entries by day. The lines are "Carried over from November" (not in the first month), "Given for December", "Moved in" and "Moved out" (when there were some), "Spent", and "Refunded" (when there was some). Move money and Change group stay above the months. A yearly head shows its year first, which is twelve months from its first month. The year shows the money given, moved in and out, spent and refunded up to now. A long-term head shows the money that it saved and how near it is to its amount (asked 2026-12-18) |
| Targets' choices | A target that is reached, or whose month ends before it is reached, must get an answer for that month. When the target is reached, the answers are "Stop until something is spent", "Raise the target" (a new amount, and a new month if you like) or "Stop for good". A target that counts the money put in shows only the last two. When the target is short, the answers are "Give it the rest now", "Give it more time" (a new month) or "Stop here". Until someone answers, the target gets no money, and the answer counts from the month that needed it. The app asks earners first, on all screens, when they open the workspace, with no "Later". The questions come oldest month first, then in the Budget's sequence. Only the switcher, Lock and Sign out stay. The app does not ask spenders: their Budget shows "Waiting for a choice". If two answers are sent at the same time, the answer that comes first counts. The other answer goes to "Changes that did not count" with "Another person answered that first". An answer applies only to its question (that target, that month, reached or short). If an earlier entry moves the question, the app asks earners again, with "Something dated earlier changed this, so Holiday asks again.". The old answer is kept, but it is not used (asked 2026-12-18) |
| The Log | Spends, refunds and moves are added to it as rows, and a budget head filter is added to its filters. If a different person changes or deletes your spend or refund, you get an alert, as for transfers and income. Moves do not send an alert (asked 2026-12-17) |
| Stickers | They have their own pull request, after the others. On track is next to the Log's title. Came in under and 3, 6 or 12 months under are on a head. A quarter, halfway and three-quarters there, and Goal reached, are on a long-term group. There are also Fresh page!, First entry and Loan paid off. All square waits for debts in step 4, and Backed up waits for exports |
| Later | Tags and the command palette come in step 6. `P` and "Plan January" come in step 5 |
| How it is stored | Content rules version 7 and after, with one version for each pull request. But PR 2 changed version 7 in place, because no copy ran it at that time (asked 2026-12-18). These are the new change types. `group` and `head` are for earners. `spend` and `refund` are for spenders and earners. They have the two amounts when the account's currency and the head's currency are different, and they must have a head, but not on imported spends. `move` is for earners. The month's day, Home's ratio and expected income are on the workspace's record (earners). Heads, moves and income in a different currency also have amounts in the main currency. `leftover` tells which account holds a month's leftover (earners). Long-term holdings are a transfer's `head`, and `held`, which is the money that an account had before (earners). There is also `emi`. Imported entries have the ID of their import. `import` and `columns` are also for spenders, but only earners can undo an import. Each head's money and balance, "Not yet given to a budget head", the checks and each month's leftover are calculated on the device. Spenders' scopes get `emi`, `import` and `columns`. The server sees the type of each change. Thus it also sees how many spends occur in a day and when heads change, but it never sees amounts, heads or notes |
| Screens | Agreed on 2026-12-16, in `design/mockups/` under "Agreed in step 3". The rest of part 1 was agreed on 2026-12-17. New components are added to `design.md` when each pull request builds them |

### Changes to the plan

- **A month that has ended stays open.** The first agreed Log said that a change came "after the period closed". That notice is removed.
- **One Home head per household,** and one for each currency, in place of a linked head for each of Home's heads.
- **No "Paid by" or split on Add spend until step 4.** This replaces the first agreed Add spend.
- **Only adding heads until step 5,** with the exceptions above.
- **Books:** "Your books balance" and "Rupees match" are removed, because the sum cannot fail. The reconcile has the green line and the Balanced stamp.
- **Recording EMIs** comes with the sixth pull request of step 3. Each person who records spends and transfers can do it.
- **Content rules version 7 changed in place** for PR 2, in place of a version 8. A head gets the day on which it was added, and a target gets what counts toward it and its answers.
- **Amounts in the main currency** (asked 2026-12-18): when they are in a different currency, these items also have their amount in the main currency: a budget head, a move between a budget head and "Not yet given to a budget head", and income. The income check counts that amount. As for a spend across two currencies, a person types the two amounts.
- **The income check is in your own books only** until the fourth pull request of step 3. That pull request adds Home's income check, with its members' shares.

### To check while building

- **PR 1 stores what later pull requests use:** a head's type, amounts, target and Home's shares, the month's day and Home's ratio. A head cannot change after it is used, so the rules of PR 1 examine all of them from the start. This was incorrect. Months also must have the day on which each head was added, because the time of a change is never used for validity. Targets also must have what occurs if money is spent early, and their answers. PR 2 added these to version 7 in place.
- **Every PR raises the content-rules version,** as in step 2, but not PR 2, which changed version 7 in place. Rule vectors have version 1 envelopes, so content rules do not change them.
- **Copies into your own books** (Home's spends from your account, your share each month) get IDs that come from Home's IDs, as the copies of transfers do.

### PR 2: months, head types, deficits and targets' choices (as built)

- **Content rules version 7, changed in place** (`client/src/content.ts`, protocol.md): a head's `from`, which cannot change. A target's `refill`, which is necessary, and its `choices`, which only get longer. Each change builds on the latest list, so the second of two answers sent at the same time is refused (`already_answered`). A target's month cannot be earlier than the month in which it is added.
- **Months** (`client/src/months.ts`): a month's start and name from the workspace's day. Also `headMonths`, which is a head's ledger month by month from its first month: carried over, given, moved in and out, spent, refunded, and the money left. For a target, it also has the money put in, and the condition that its answers give (saving, reached, stopped or waiting). All amounts are in the head's smallest unit. Nothing is written.
- **Engine:** `budget` gives each head its months, the month that the head is in, and its balance. It also gives the month's name and day, and the targets that wait for an answer, oldest month first, then in the Budget's sequence. `answerTarget` adds an answer, also offline, and refuses an answer whose question does not wait now. The Log's "Went over" rows come from each head's months before and after each change. `budget`, `log` and `answerTarget` get today's date from the screen, so all screens agree on the month.
- **Screens,** as agreed in "Agreed in step 3, part 2" and in the part after it:
  - The Budget's month title and line, rows that show left or saved, the Over stamp on a laptop, and what repays a head that is over.
  - A head's page with its months, a yearly head's year, and a long-term head's progress.
  - The target form's "What counts toward the target".
  - The question that holds an earner.
  - The Log's rows for answers.
- **Found while building, and agreed (2026-12-18):**
  - **The question takes the screen's place,** in place of a sheet above the screen, so the switcher stays available. It ends with the "Signed in as … Sign out" line from the unlock.
  - **A target's form says what counts toward it,** "What it holds" or "What's been put in", in place of what occurs if money is spent from it early. Its help line gives the target: "If you spend from it, that's saved again, so it holds ₹1,20,000.00 by November 2027." or "If you spend from it, that's fine: it stops once ₹1,20,000.00 has gone in."
  - **A raise when a target asks a second time** must be more than the last answer given, also if that answer does not count now, as the rules tell.
  - **Wording:**
    - A yearly head's year has its first and last months above it ("March to February"), with "Given", then "Moved in", "Moved out", "Spent" and "Refunded", as a month has them.
    - The target form, when an item is missing: "Pick this month or a later one" and "Pick what counts toward the target".
    - The question's forms: "Make it more than ₹1,20,000.00" and "Pick a month after November 2027", with "Back".
    - The Log: "Given the rest now, by you", "Stopped until something is spent, by you", and "Target raised to ₹1,50,000.00, to March 2028, by you" when the raise has a new month. Each row shows the head's name above the other text, as other Log rows do.
    - The icons of the question for a reached target: a star, a plus and a tick.

**Verified (locally, in capped containers):**
- The typecheck of the app.
- 126 unit tests in 15 files, and all pass: the months' starts and names, the money of each head type, and a target's answers. The answers include the two counts (save again, or count the money put in), reached, short, raised, given more time, stopped, and asked again when an earlier entry moves its question. The tests also include the new fields of content rules version 7, and the Budget's wording. The 53 engine and lying-server tests must have the server, so they run in CI.

**Verified in CI,** on the pull request's last head (0fd57e3), and on main after the pull request merged: lint, the engine tests and the browser test. The engine tests are for the Budget's months, "Went over" by month, and an answer given offline. In the browser test, a target's question holds an earner on all screens until the earner answers it offline. Main's first run timed out one time on the accounts browser test, which passed when it ran again.

**Not yet verified:** on a real phone, the Budget's month line and rows, and the question.

### PR 3: income, the check and leftovers (as built)

- **Content rules version 8** (`client/src/content.ts`, protocol.md): the workspace's record gets `expected`, which is expected income from a month, set one time. Its main currency cannot change after it is set, because the check's amounts are in it. A head, a move between a head and "Not yet given to a budget head", and income get `amount_main`. It is necessary when their currency is not the main currency, and refused when it is. A new `leftover` tells which account holds the leftover of a month that ended: an open account in the main currency, not a card or a loan. There is one for each month, so the second of two answers sent at the same time is refused (`already_answered`). The server accepts version 8.
- **Months** (`client/src/months.ts`): `incomeMonths`, month by month from the first month of expected income. It gives the expected amount, the money that budget heads get (each head's month, plus moves from "Not yet given to a budget head", less moves back), the income that came in, and the days on which it came in. A head in a different currency counts at the rate that its two amounts give, and a target at the rate of its first target.
- **Engine:** `setExpected` must have a connection. `answerLeftovers` works offline, and it refuses a month that does not wait now. `budget` gives `income`: the numbers for this month, and the months that ended and whose leftover waits, oldest first. A leftover's Log row has the name of its month.
- **Screens,** as agreed in "Agreed in step 3, part 3" and in the part after it:
  - The check below the month's line.
  - Expected income's form and its confirm step.
  - A second amount in the main currency on the forms for a head, a move and income.
  - The leftovers' sheet when Budget opens.
  - The Log's rows.

- **Found while building, and agreed (2026-12-18):**
  - **The second amount's label** comes from the main currency's name: "In Indian rupees", "Your income check counts it in Indian rupees." and, when the field is empty, "Add its amount in Indian rupees".
  - **A first budget head asks for the main currency first,** with the same sheet as a first account, and then for the month's day. This is because its form must know the main currency to know if it asks for a second amount.
  - **Several leftovers with no account to hold them:** "Add an account to say where they are."
  - **A leftover's Log row** is under the Log's "Accounts" filter, with the workspace's own rows.
  - **In Home, a head in another currency** asks for its amount in the main currency without a help line, until PR 4 adds "Home's income check counts it in Indian rupees."
  - **"Changes that didn't count"** gives a refused leftover the name "A month's leftover". It gives a refused change to the workspace's record the name of the setting that it changed: "An edit to your expected income", "… to the month's day", "… to Home's ratio", "… to the main currency" or "… to the name". Before, all of them showed "An edit to the household's name".
  - **Changed from the plan:** the record's field is `expected`. A leftover's ID is random, and not made from the month, because a create for an ID that exists is ignored, not refused. As an alternative, the rules refuse a second leftover for a month. Rule vectors do not change. The main currency cannot change after it is set.

**Verified (locally, in capped containers):**
- The typecheck of the app.
- 133 unit tests in 15 files, and all pass: content rules version 8 (expected income set one time, the main currency fixed, the amounts in the main currency, leftovers), the income check's months (heads in two currencies, moves, the income that came in, a month before it was set), its wording, and the titles of changes that did not count. The 54 engine and lying-server tests must have the server, so they run in CI.

**Verified in CI,** on the pull request's last head (a56c97d): lint, the engine test for income, and the browser test for income. The engine test answers a leftover offline, and a second answer is refused. The browser test starts when a person sets expected income, and ends with a leftover answered in the next month.

**Not yet verified:** on a real phone, the check and the leftovers' sheet.

### PR 4: Home and its members (as built)

- **Content rules version 9** (`client/src/content.ts`, protocol.md): the server accepts version 9. Version 9 has these items:
  - Your Home head: a head of the kind `home`, with a fixed `household`. There is one for each household and currency, and it is never deleted. It has no amount fields and no plan fields, and it does not need the month's day.
  - `share`: your share of the month of a household. Your own device writes it in your books. It has the amount for each head (`heads`), and the sum of these amounts is `amount`. When the head is not in your main currency, it also has `amount_main`, at the rate of the household.
  - Spends and refunds on an account that a member lets Home use.
  - The copy of the owner (`moved`) gets `kind`, `spent_on`, `head` (your Home head) and `amount_head`.
  - `reshared` on a head, when the members change. Its value can only increase.
- **The maths** (`client/src/home.ts`): the calculations for these items:
  - The parts that apply to a head in a month: its own reshared, its own shares, the ratio of Home, or the only member at 100%.
  - The division of an amount by the largest remainder.
  - The share of each member, for each month and currency.
  - The check of Home for each member: the share for this month and the money from previous months. It also has the money that the member gave and the remaining money to give. The check shows the current members first, then the members that left.
  - `months.ts` uses the share as the "given" amount for the month of a Home head. Then it subtracts the money that you gave to Home.
- **Engine:**
  - When your device syncs a household, it makes your Home head for each currency, in a "Households" group. It also writes, changes and deletes your share of each month. Your Home head and your shares have IDs that come from the household (protocol D3).
  - Then the device makes the copies, each one out of your Home head (D2). The copies now also include spends and refunds.
  - `budget` gives a household its own income check, a line for each member, and the ratio question when a member joined or left. In this income check, the shares of the members are the expected income. The money that they gave, and the income marked as their income, is the income that came in.
  - `setShares` saves the answer from the next month: first the ratio of Home, then each head that has its own shares.
- **The alert** (protocol, Push notifications):
  - A different person can add, change or delete a spend, refund or transfer with your account. In this condition, the device of that person seals the alert to your notification key. That device also signs the alert with the identity key of that person.
  - When the alert gets to the server, the server puts it in the queue.
  - The background worker holds no keys. Thus it tells an open tab to open the alert and examine it. When no tab is open, it shows "Someone in one of your households paid from one of your accounts. Open Tallybound to see which."
  - Notifications lists the alert from your own copy of the log.
- **The day you left:** the server records the day when a membership ended, and if it was a removal. The server gives this information only to the member that left, together with the account of that member. A migration adds the two fields.
- **Screens,** which follow "Agreed in step 3, part 4" and its continuation:
  - The row and the page of your Home head.
  - The two checks of Home, with a line for each member.
  - The ratio question, which holds the screen of an earner, and the notice for spenders.
  - Add spend from the account of a member.
  - The copy and its sheet.
  - The Notifications row.
  - The leftovers of Home.
  - The text in the head form: "Home's income check counts it in Indian rupees."
- **Found while building, and agreed (2026-12-18):**
  - **Your Home head needs no month's day** (17a): your device makes it immediately. Before your Budget shows the months of your Home head, it tells you to set the day. If there is no main currency, it tells you to set the main currency first.
  - **Income in Home always names whose it is** (18a). Thus all this income counts as money that the named member gave.
  - **A Home head in another currency** (19b): when the main currency of Home is the same as your main currency, each share also has its amount in your main currency. This amount uses the rate of Home. Your income check counts this amount.
  - **The day you left** (20, 24a): the screen shows the real day, from the server, in the two conditions: "You left Home on 10 Dec." or "You were removed from Home on 10 Dec."
  - **The push with no tab open** (21a) cannot show the name of the household. Thus it shows "one of your households".
  - **Wording** (22a): these are the texts:
    - "Partner moved ₹340.00 to your Credit card, a refund for Cabs"
    - "Partner changed Cabs, paid from your Credit card" ("refunded to" for a refund)
    - "Partner deleted Cabs, paid from your Credit card".
  - **Transfers alert you too** (23b): "Partner moved ₹35,000.00 from your Savings to Joint savings".
  - **Changed from the plan:** your device makes your Home head when it first runs this version. It also makes it when Home gets its first head, or when you join a Home that has heads. The plan made it only with the first head of Home. Rule vectors include only control entries. Thus version 9 adds no rule vectors.
- **Chosen while building, not drawn:**
  - Home does not record the type of the account of a member. Thus the spend form shows "Partner's own account", not "card".
  - A copied refund shows "Cabs, refunded in Home".
  - The check of Home calculates the percentage of each member from the share of that member. Thus, with heads that have their own shares, the percentage is the part of that member in all the money.
  - The ratio question saves all the steps at the same time, at the last "Save from January".

**Verified (locally, in capped containers):**
- The typecheck of the app, and lint.
- 200 unit tests: 145 pass, and 55 are skipped because they need the server. They include content rules version 9, the math of the shares and of the check, and the months of a Home head. They also include a Home share counted in your main currency, and a sealed alert that the device opens and examines.
- The workspaces and accounts tests of the server (99). In one test, the server tells a removed member the day of the removal, and tells no other person.

**Verified in CI,** on d6a1ad6: lint, the engine tests (55) and the browser test. The engine tests include the tests of Home: the share of your Home head and the money that you give, the check of Home, and spends and refunds from your account. They also include the ratio question again, your Notifications row, and the day of your removal. The browser test in Chromium, Firefox and WebKit includes a spend from your account in Home, and your Budget, which tells you to set the month's day first. It also includes your Home head, its page, the copy and its sheet, and the check of Home.

**Seen in the gallery** (phone and laptop, light and dark): the rows of your Home head, the lines of the members and the ratio question. The ratio question put the "%" of each member on a different line, below the number. The sheet for the first ratio, the own shares of a head and "Every … years" use the same markup. Thus all four now keep the unit on the same line as the number, as other fields with a unit do.

**Not yet verified:** on a real phone, all the screens above. Also a push that gets to a phone, with a tab open and with no tab open.

### PR 5: where long-term money sits (as built)

- **Content rules version 10** (`client/src/content.ts`, protocol.md): version 10 has these rules:
  - A transfer can give the name of the long-term head that it is for.
  - `held`: the money that an account had for a head before Tallybound. Earners write it. It is fixed, and there is one for each head and account. Earners can delete it and add it again.
  - Spends and refunds on a long-term head change the money that the account holds for that head.
  - An account cannot close while it holds money of a head, or while a head owes it money (`holds_money`).
  - A head cannot go, or become monthly, while entries name some money for that head.
  - All devices calculate the money that accounts hold (`heldEffects`). It is never written.
- **The maths** (`client/src/holdings.ts`): the calculations for these items:
  - The gap of a head: the money saved, less the money held.
  - The amount to move this month: the money that got to the head this month, less the money moved for it since then. It is never more than the gap.
  - The account that the money of the head goes into. This is an account that the head owes. If there is none, it is the account of the last transfer. If there is none, it is the account that holds the most money. If there is none, the app tells the user to select an account.
- **Engine:**
  - `budget` gives the holding of each long-term head, the list for the month and the heads that do not agree.
  - The holding has each account and the money that it holds, the gap and the amount for this month. It also has the accounts that Record transfer fills in, the accounts that can hold the money, and the starting amounts.
  - `addHeld` and `deleteHeld` are now in the calls of the worker.
- **Screens,** which follow "Agreed in step 3, part 5" and its continuation:
  - "Held in" on the page of a long-term head, with Record transfer and "Add an account".
  - "Long-term money to move" on the Budget, with Not now.
  - The row of a head, which shows the remaining money to move.
  - The "For" line of Transfer. The first time, the sides are not selected, and the user selects them.
  - The rows of the Log.
  - The line of Books and its list.
  - The close sheet of the account, which shows the money that the account holds, with Record transfer. When the money of the account left without the name of the head, the sheet shows "Open that transfer".
- **Agreed while drawing (2026-12-18):**
  - The link is "Add an account", also on the agreed board of part 5 (16a b).
  - When a head owes an account, the screen shows "Laptop owes Laptop deposit ₹6,000.00" below that account, which shows ₹0.00 (16b).
  - When a user closes an account and its money left before without the name of the head, the app shows that transfer. There, an earner adds the head (16c).
- **Changed from the plan:** a head that owes an account (13b) was not in round 1. An account that the head owes gets its money first, before the account of the last transfer.
- **Found while building:** a transfer for a head, from an account that held no money for that head, made the head owe that account. An example is the salary account. As a result, the transfer added nothing in total (the engine test in CI found this). Now, from the account that a transfer comes from, the transfer removes at most the money that this account holds for the head. Only a spend can make an account go below zero (13b).
- **Chosen while building, not drawn:**
  - A starting amount shows below "Held in" as "Liquid fund had ₹40,000.00 for it before tallybound". It has Delete for earners, with its own confirm.
  - The transfer row of the Log keeps its usual title, "To Liquid fund", and adds "For Emergency fund" to its line. The drawing put the two accounts in the title.
  - When a user closes an account that holds money for two or more heads, the sheet shows the names of all these heads. It also shows the transfer of the first head.
  - A user can change the head of a transfer, but cannot remove it, because a field stays after it is set.

**Verified (locally, in capped containers):**
- The typecheck of the app, and lint.
- 210 unit tests: 155 pass, and 55 are skipped because they need the server. They include content rules version 10 and the money that each entry adds to the held money. They also include the gap, the amount for this month, and the account that the money goes into.
- The workspaces and accounts tests of the server (99).

**Seen in the gallery** (phone, light and dark): the list for the month and "Held in". In the list, "Record transfer" went onto two lines. It now stays on one line.

**Verified in CI,** on dd84046: lint, the engine tests and the browser test. The engine tests include the tests of long-term money: the accounts that hold it, the list for this month, and a head that owes an account. They also include a refused close, and a transfer that gets its head at a subsequent time. The browser test in Chromium, Firefox and WebKit includes the money for this month in the list, and Record transfer filled from the list with the two accounts selected. It also includes the empty list, "Held in" that agrees, no line in Books, and the "For" line of the Log. The first run found the transfer problem above. The second run found an incorrect address in the browser test.

**Not yet verified:** on a real phone, all the screens above.

### PR 6: recording EMIs (as built)

- **Content rules version 11** (`client/src/content.ts`, protocol.md): version 11 has these items:
  - `emi` is one entry. It has the loan and the EMI that it pays (these are fixed), the account, the amount and the principal.
  - On a loan taken, it also has a budget head. When the currency of the head is different, it also has the amount of the head.
  - On a loan given, it also tells whose income its interest is. When the currency of the account is different from the main currency, it also has the interest in the main currency.
  - There is one for each loan and due day. An EMI cannot come from a card, a loan or the account of a member. It cannot be in a currency that is different from the currency of the loan.
  - The preset of Spender and the alerts of the server get `emi`. This is the same on the server (`projection.py`) and on all devices. The rule vectors have a spender who records one.
- **The maths** (`client/src/loan.ts`): `emiSplit` calculates two items:
  - The interest of an EMI: the interest on the remaining money (not the figure of the plan) before the day of the payment, at the terms for the EMI that it pays.
  - The amount: the EMI of the plan. For the last EMI, or when it is less, the amount is the remaining money, plus its interest.
- **Engine:**
  - The sum of Books does not include the loan side of an EMI on a loan taken. Thus "Not yet given to a budget head" does not increase by its principal.
  - The income check, and the income check of Home, count the interest of a received EMI as income.
  - A loan lists the days of its EMIs (`emiDues`).
  - `emiFromTransfer` records the EMI, then deletes the transfer. It reports if it could not delete the transfer.
- **Screens,** which follow "Agreed in step 3, part 6" and its continuation:
  - The EMI form (`client/src/ui/screens/emis.ts`), with Which EMI, Budget head, the line of the split and Change split. Also the form for a received EMI, and the form for a loan with no schedule.
  - The page of the loan, with Record an EMI, one notice for each EMI that is not recorded, and "11 of 60 EMIs paid" with ahead or behind the plan. The page also shows the split of the next EMI, from the remaining money.
  - The line of Books, "11 of 60 EMIs paid".
  - The rows on accounts, on the page of a head and in the Log. The Kind filter of the Log has EMIs.
  - "This was an EMI" on a transfer.
  - EMIs in Make a role and in the description of Spender.
- **Agreed while drawing (2026-12-19):**
  - One amount on one budget head. The app stores the split and shows it small, with Change split (follow-up 1b).
  - The ticks of a role are the same as the scopes that the role has. Thus a custom role that a user made before does not get EMIs (follow-up 11a).
  - One notice for each EMI that is not recorded (5b).
  - A loan with no schedule records EMIs, and the user types the split (12b).
- **Asked while building (2026-12-19):** without a change, the principal of an EMI increases "Not yet given to a budget head" each month. But this money is not cash in any place. Now the sum of Books counts an EMI on a loan taken as money that went out.
- **Changed from the plan:** ₹3,362.00 in the drawings was a placeholder. The interest for December is ₹3,429.00 after the part-payment in June, and the plan has ₹3,819.00. The agreed "puts you ₹51,903.00 ahead of plan" replaces "A ₹50,000.00 part-payment in June brings the last EMI to Jul 2030, five months early" from step 2. The chart does not have the line "EMIs can't be recorded yet" now.
- **Found while building:** when a user added a loan, the app calculated "Owed on the day you start" only when it drew the form. The save used that value. Thus, when a user changed the start day immediately before the save, the loan kept the amount owed on the start day from before the change. The browser test in CI found this: it saved a loan that started two months before, with the amount owed today. Now the save calculates the amount again.
- **Chosen while building, not drawn:**
  - An EMI on a long-term head, from an account that holds money for that head, decreases the money that the account holds, as a spend does.
  - When you change an EMI, you cannot change "Which EMI".
  - After "This was an EMI", if the app cannot delete the transfer, a sheet tells you that the money counts two times until the transfer is deleted. The sheet has "Delete the transfer".
  - The row of the Log shows "EMI for Car loan" with "From Savings, on Car loan. Principal …, interest …".
  - The app shows refused EMIs and long-term starting amounts below "Changes that didn't count".

**Verified (locally, in capped containers):**
- The typecheck of the app, and lint.
- 217 unit tests: 160 pass, and 57 are skipped because they need the server. They include content rules version 11, and the split of an EMI against the plan with the part-payment in June.
- The workspaces and accounts tests of the server (99). In one test, a spender records an EMI and a different person deletes it, and the server sends an alert to the person who added it. The rule vectors were made again.

**Verified in CI,** on 8d58f97: lint, the engine tests and the browser tests. The engine tests include the tests of EMIs: each EMI counts against its due EMI one time, and an EMI cannot come from a card. They also include the sum of Books, which the principal does not change, the split of the lender, a received EMI as income, and "This was an EMI". The browser tests in Chromium, Firefox and WebKit include the loans test with its new words, and the EMIs test. The EMIs test includes the notices, Record an EMI with its calculated split, Change split, and the rows on Savings and in the Log. The first run found a browser test that counted before the page opened. The second run found the problem with the starting amount of the loan form above.

**Not yet verified:** on a real phone, all the screens above.

### PR 7: import (as built)

- **Timed first (13a):**
  - An engine test (`client/test/timing.test.ts`) puts 3,000 entries, of the kinds that an import adds, into one workspace. Then it measures the time of the first sign-in of a new device, less the time of a sign-in with an account that is almost empty. The difference is the replay. `bin/e2e` runs the test alone in a container that has a quarter of a CPU, which makes the CPU four times slower.
  - In CI on 55e16ee, the result was 11.8 s with 3,000 entries and 0.8 s with no entries. Thus the replay of the entries used **11.0 s**, which is less than the limit of 15 s. As a result, import continued without snapshots.
  - The data of the test is in memory, as in the engine tests. The storage of a phone is slower. Thus this result is the minimum time, not the maximum time.
- **Content rules version 12** (`client/src/content.ts`, protocol.md): the server takes version 12. Version 12 has these items:
  - `import`, with its accounts and the number of rows that it saved. `undone` can be set only one time.
  - `import` on entries.
  - An imported spend can wait for its budget head.
  - `columns`: how the app reads the bank files of an account. There is one for each account.
  - The preset of Spender gets `import:create`, `columns:create` and `columns:update`, on the server and on all devices.
  - The rule vectors have a spender who imports, and an undo by a spender that the rules refuse.
- **Reading files** (`client/src/statement.ts`, plain functions):
  - CSV with quotes, a BOM, and commas, semicolons or tabs.
  - The table, below the lines that a bank puts above it.
  - A first estimate of the columns, from the headings that banks use.
  - Dates in all sequences, with the name of a month or with a time.
  - Amounts with Dr/Cr, brackets, symbols and Indian grouping.
  - The currency that the amounts of a file show.
  - Possible duplicates that are not more than 3 days apart.
  - The two halves of a transfer, not more than 5 days apart.
  - The template.
- **Engine:**
  - The entries of an import wait in a different table on the device (`import_queue`). They go into the outbox 500 at a time, because each lookup reads the full outbox.
  - A request sends at most 500 changes, which is below the 5 MB of the server.
  - If the connection stops, the remaining entries stay in the queue, also when the user closes the app. Resume (`resumeImport`) continues the import.
  - The engine has these calls: `importView`, `saveColumns`, `saveImport` (joins replace a previous entry with the transfer), `imports`, `undoView`, `undoImport`, `headless`.
  - The Log puts the entries of an import, and the deletes of its undo, into the row of the import. Imported entries do not cause an alert for each entry.
  - The server now sends the alert of each owner one time for each batch.
- **Screens,** which follow "Agreed in step 3, part 7" and its continuation (`client/src/ui/screens/imports.ts`):
  - Import from Books and from the page of an account.
  - Matching, with the formats of amounts and dates.
  - The check. Each row opens, and you can change its kind, its head, or if the import keeps it.
  - "The import stopped", with Resume.
  - The row of the Log: "Imported 42 entries into Joint savings", "Undone, 40 of 42", the row of the undo, Imports in its Kind filter, and "Saved 1,200 of 4,000 rows" with Resume.
  - Undo this import?
  - "12 imported spends need a budget head" on the Budget, and its list with chips.
- **Agreed while drawing (2026-12-19):**
  - All persons who record spends can import. The import does not include the rows that their role cannot record (1b).
  - The app does not keep the name of the file (3b).
  - The app always tells the user to select how the file writes dates, and selects the format that agrees most with the file (6a, with the note).
- **Chosen while building, not drawn:**
  - The file of a bank is for one account at a time. The template is for more than one account.
  - The import does not include money that comes in on an account that is not in the main currency, and the check tells this. The cause is that income on that account must have its amount in the main currency, and a user must type it.
  - The import fills in the head of a row only when the head is in the currency of the account.
  - The import joins a pair only in one currency.
  - When you undo an import, the undo keeps a transfer that the import joined with an entry recorded before. The cause is that the entry is not there now ("Joined with an entry recorded before").
  - The "No budget head yet" filter of the Log was not built, because the entries of an import go into its row. The list in the Budget does that work.
- **Found while building:**
  - The log of the timing test showed that the time to write 500 changes on the slowed CPU was 70 s. The cause was that each lookup read the full outbox and sent a query to the log for each change. At that speed, the calculation gave 9 minutes for an import of 4,000 rows on a slow phone.
  - A workspace now keeps its unsent changes until the outbox changes or the log moves.
  - A browser test had income dated last month. This income left a leftover, and Budget shows a question about the leftover first. The income is now dated today.
  - With the cache, the time to write 500 changes on the slowed CPU was 13 s, not 70 s.
  - The timing test failed two times as "offline". On a CPU with very little capacity, the fetch of Node uses a kept-alive connection again. But the server closed that connection immediately before (uvicorn closes idle connections after 5 s). In this condition, browsers try again. The fetch of the tests now tries again one time.
  - The browser test found that Budget did not load when a spend had no head. Three places looked for its head: your recent heads, the check of Home and the copy of a member. They now skip it, and the engine test opens Budget after an import.
- **Not built:** drag and drop onto Import. Select the file as an alternative.

**Verified (locally, in capped containers):**
- The typecheck of the app, and lint.
- 229 unit tests: 170 pass, and 59 are skipped because they need the server. They include content rules version 12, and how the app reads files: CSV files of banks, columns, dates, amounts, duplicates, pairs and the template.
- The workspaces and accounts tests of the server. They include a batch that sends one alert to each owner. The rule vectors were made again.

**Verified in CI,** on 71efbc3: lint, the engine tests, the timing test and the browser tests. The engine tests include the tests of import: an import by a spender, the one row in the Log, heads given and a joined pair. They also include Budget with a spend that has no head, and undo. The engine tests also include 1,200 entries in batches, with a connection that stops, and Resume. The timing test ran again: 10.0 s to replay 3,000 entries (10.8 s against 0.8 s). The browser tests in Chromium, Firefox and WebKit include matching, the check, the list in Budget, the row in the Log and undo.

**Not yet verified:** on a real phone, all the screens above.

### PR 8: stickers (as built)

- **Content rules version 13** (`client/src/content.ts`, protocol.md): the `workspace` record gets `stickers` (true or false, and if it is not there, stickers are on). It is permitted only on the record of a personal workspace, which is the record without a name (1a). The server takes version 13.
- **Earning** (`client/src/stickers.ts`, plain functions on the months that Budget calculates):
  - On track: for the monthly heads in each currency, and never on the first day of a month (3a).
  - Came in under: for the last month that ended for a monthly head, when the head had remaining money and stayed in the money that it got. 3, 6 or 12 in a row comes in its place, and a month that went over starts the count again (5a).
  - The quarter, halfway, three-quarters and Goal reached of a target, in the month when the target went past the mark. If the target refills, the count uses the money that it holds. If not, the count uses all the money put in (6a).
  - The paid-off day of a loan, when the money owed gets to zero and stays at zero (9).
  - The app stores no sticker (2a). If you delete the item that earned a sticker, the app removes the sticker.
- **Engine:** `stickers()` gives each screen its stickers: the stickers of the heads, the loans paid off this month, Fresh page! on the first day of the month (7a), the first spend of the workspace that is not deleted, if it came this month (8), and On track. `stickersOn()` and `setStickers()` read and write the switch on the record of the personal workspace. Thus all the devices of the user follow it.
- **Screens,** which follow "Agreed in step 3, part 8" and its continuation (`client/src/ui/stickers.ts`):
  - On track or First entry, near the title of the Log. First entry is also on its row.
  - Fresh page!, near the month of the Budget on the 1st, and on the empty Log of a new workspace.
  - The sticker of a head, near its name.
  - Loan paid off, on the page of the loan and on its row in Books.
  - The switch in Settings, below Appearance.
  - Each sticker is in the line, near the item that earned it. Thus it never covers text or a button. It is smaller on a screen that is less than 380 px wide (11b).
  - The first time that each device shows a sticker in a place in a month, the sticker presses on with a tilt. With reduced motion, it does not press on (10a). It reads as "Sticker: On track" (12a).
- **Agreed while drawing (2026-12-20):** milestones go on the row of the head, not in the corner of the group (6a). First entry is also on its row (8b), and Loan paid off is also on the row in Books (9b).

**Verified (locally, in capped containers):**
- The typecheck of the app, and lint.
- 235 unit tests: 175 pass, and 60 are skipped because they need the server. They include the switch of content rules version 13, and the rule of each sticker.

**Verified in CI,** on 138b342: lint, the engine tests and the browser tests. The engine tests include the tests of stickers: each sticker calculated from the records (Came in under, On track and past the pace, First entry until its month ends, Fresh page! on the 1st, a loan paid off). They also include the switch, which gets to the other device of the user in the two directions. The browser tests in Chromium, Firefox and WebKit include First entry near the title of the Log and on its row. They also include the switch in Settings that sets the stickers off. In the first run, the engine test had no On track as the correct result when nothing is spent. But when nothing is spent, the spend is not more than the pace. Thus the test was incorrect.

**Not yet verified:** on a real phone, all the screens above, the press-on motion and the size on a narrow screen.

## The third review

This is an external review of `main` at `e44baff` (2026-12-20), which comes from a read of the code. As for the second review, there are three pull requests, one after the other: first fixes, then efficiency, then structure. The checklist of step 4 comes after them.

### Decisions

| Topic | Decision |
|---|---|
| Alerts' words (Q1a) | The sealed message has the data about the change (the workspace, the type and ID of the record, the action), not text. The device of the recipient writes the words from its own copy |
| Decimal commas (Q2a) | Matching tells the user to select how the file writes amounts. It first selects the format that agrees most with the file. It keeps this format with the columns (`columns.decimal`, rules version 14) |
| v1 (Q3a) | v1 changes in place again, because there is no real data. The changes are the alert format, and `keep` in `replace-keys`. Before there is real data, v1 becomes frozen, and each change after that is a new version |
| Holdings' same-day order (Q4a) | The fold moves into `content.ts`. From rules version 14, it puts the changes in sequence by date, then by the first accepted `create` of the record. Changes with a previous rules version keep the sequence by kind |
| Caps (Q5a) | 1,000 queued changes for each member and workspace, and 30 alerts for each sender in an hour. Imports put nothing in the queue. Thus the first cap does not apply to them |
| A planted certificate (Q6c) | `replace-keys` revokes all the other certificates that the previous key signed. When the other devices of the user unlock, they certify again with the new key. Settings → Devices also lists certificates that are in the logs but that the server did not list |
| Sign-in limit and usernames (Q7a) | The limit for each username counts only incorrect passwords. The limit does not apply to the devices that the account has (asked for after 7a). Sign-up tells that a name is taken only after the slow hash, at 10 an hour for each address. This was the same before |
| Import progress (Q8a) | "Importing… n of N" shows only while this device has rows in the queue or rows that it did not send. Undo is hidden during that time |

### Fixed here (the first pull request)

- **Data loss and money:**
  - The device stops its sends after a pull, if the workspace is in the stopped state or the batch is not sent. Thus the numbers of the next batch are not refused (A.12).
  - The app examines the transfer of an import before it saves anything. The app sends the two halves together, or removes them together (A.3).
  - The app finds your Home head and its shares by the type of item that they are, not by IDs made from your keys. Thus "Report lost" does not add a second Home head. The app writes a deleted share again (A.6, A.16).
  - When a copy moves to a Home head in its own currency, the copy removes its second amount (A.19).
- **Import:**
  - The app reads each row with the decimals of the account of that row (A.13).
  - Decimal commas (A.14).
  - Pairs now work for bank files (A.15).
  - Undo waits until the app sends the rows. The changes of the undo get numbers that come after the changes in the queue (A.17).
  - Income rows get the same checks as the check step (A.20).
  - A line with two cells is not read as a header (A.21).
  - A "Total" line does not hide the format of the dates (A.22).
  - The progress counts the remaining items to send (A.23).
- **Stickers:**
  - You can set the stickers off before there is a main currency (A.1).
  - The switch moves only after the app saves the value (A.2).
  - "paid off" has one meaning (C.3.4).
  - The app clears the keys of previous months (C.4.12).
- **Home:** the ratio question shows the names of the current members (A.18).
- **Security:**
  - Alerts have no text. They are refused after two days, and there is a limit for each sender (A.7).
  - The other settings of the app lock need the password (A.8).
  - A PIN try that a different tab used counts (A.9).
  - The append of the server needs `reauthed`, given clearly (A.5).
  - The caps (A.10).
  - Releases are selected for each workspace, and the server leaves a damaged workspace for an hour (B.1.1).
  - "Report lost" revokes the certificates that a stolen key planted, and the device list shows them (B.1.2).
  - The sign-in limit (B.1.3).
- **Rules version 14:** `columns.decimal`, the sequence of holdings on the same day, and a leftover cannot have an account that is marked as owed (C.1.5).

### Efficiency (the third review's second pull request)

- **The Log's "went over" rows** (C.4.1): `headMonths` puts each flow into its month one time. Before, it compared each flow with each month. The Log uses the last result of a head again, as the "before" of the next change. For one head with 1,000 spends in 3 years, the time was about 39 s before and 0.6 s after, in a capped container. The months are the same as before.
- **One budget per load** (C.4.2):
  - `entities()` keeps its result until the records or the outbox of the workspace change. A counter shows this, and each write, rollback and outbox change increases the counter.
  - `budget()` keeps its result until the records or the outbox of an open workspace change. Thus a screen, its question and its stickers use one budget, and two calls at the same time share the work.
  - Stored fields decode without the canonical check again, because the app did that check when they came.
  - The app finds who added each spend, the currency of each account and each head one time for each pass, not one time for each entry.
- **A pull reloads the screen once** (C.4.3), after its last page, not one time for each page.
- **Copies into your books** (C.4.4): the lookups occur one time for each pass. The ID of a copy replays the history of the entry and derives keys. The app calculates it only for a copy that it will make immediately. The copies find your Home head by the type of item that it is, as the shares do after the first pull request (A.6).
- **Imports** (C.4.5, C.4.7, C.4.9):
  - When the app writes a change, it adds the change to the kept list of unsent changes. It does not read the change again with the other changes.
  - The "Needs a budget head" sheet loads one time. It removes a row when the row gets its head. It also shows the same head for the other rows that have the same note.
  - The app finds duplicates and pairs by account and amount, in the same sequence as a scan finds them.
- **The head check while applying** (C.4.6) scans for entries that refer to the head only when its result is important, in the same sequence as before. The raw entities also stay between checks.
- **The Log's unsent rows** (C.4.10) find who you are one time.
- **The server** (C.4.11): an append reads the stored change IDs with one query, and the first entry of each entity with one query. It inserts its rows together.
- **Kept as it is:** C.4.8, the round trips of an edit (answer 11a, 2026-12-20). The sheet closes after the edit gets to the server. Thus, if the edit is refused, the sheet shows this. If the app sends before it reads, it does not do the checks that the read does first (the role, a due rotation, if the copy is kept).

### Structure (the third review's third pull request)

Before, the screens and the engine each wrote some rules in a different way, and these rules did not agree. Now these rules come from one place:

- **Refusals carry a code** (C.1.1): when this device refuses to write a change, the code throws `Refused` with the code of the rule. An import removes a row by its class, not by its words. The app reads "already set by another earner" and "this invite was used" by code.
- **Two currencies, two amounts** (C.1.2, C.2.5): the rule is one `pair()` check. The sheets use `needsSecond` and `needsMain` from `content.ts`. Thus the sheets tell the user to give the amounts that the rules make necessary.
- **A loan's next EMI** (C.1.3): the page divides it as the EMI sheet does, on the money owed before the day of the payment. The app calculates "not recorded yet" in one place.
- **A head's month** (C.1.4, C.3.2): the "a month" of the head form comes from `months.ts`. When you edit a ₹12,000 target that is not used, with 12 remaining months, the form now shows ₹1,000, which the month gets, not ₹917.
- **Months and targets** (C.3.5, C.3.6, C.2.4): one rule puts an entry into a month, and one fold finds the last amount and month of a target. The rule and the question both use them. The code for month arithmetic (`monthIndex`, `addMonths`, `monthEnd`), for the money that a month got, and for the rate of a head to the main currency is each written one time.
- **The ratio preview** (C.3.7) divides with `split()`. Thus its amounts give the correct sum.
- **Who did it** (C.3.8): one `byLine()`. It keeps the Username tag on a name that came from the server.
- **Shared constants** (C.3.9) are in `limits.ts`, which imports nothing. The app cuts an imported note by code points, as the rule counts them. Thus an emoji near the limit is not refused now.
- **Push alerts** (C.1.6): the push and the Notifications screen write "paid from your account" with one `paidFromText()`. One list has the entry kinds that can refer to the account of a member.
- **No ratio** (C.2.11): when a household had no ratio, your Home page showed that you had 100% of it, but the shares give it to the first member. Now the page shows the same as the shares.
- **Pinned** (C.1.7, C.1.8): the derived IDs of your Home head, the "Households" group and the shares are in protocol.md and in a test. The test compares them with a second BLAKE2b. The scopes of each preset role are in `rules-v1.json`, and the tests of the two sides compare them.

These changes removed copies and dead code:
- One deep equality (`wire.same`, C.2.2).
- The list of the worker of calls that are safe to run two times gets the six reads that were not in it. `resumeImport` is now `drain` (C.2.3).
- One list of the plan fields of a head (C.2.7).
- The keyboard finds if there is a question, but does not fetch the question (C.2.9).
- One diff of changed fields. The filters and the search of the Log read the same accounts and heads (C.2.12).
- The amount of a transfer on each side, a month's day and an amount in the main currency are each written one time. A loan sticker reads the entries one time (C.2.13, C.3.1, C.3.4).
- The dead filters, the alias, the copied helpers and the stale comments that the review found. `NO_CONTEXT` is now in the one test that used it (C.2.14, C.3.10).

- **Held out, 2026-12-20: each item changes the functions that an API or a screen gives, thus each one is better in its own pull request:**
  - Stickers calculated in `budget()` (C.2.1). After the second pull request, the stickers share one budget. Thus this change removes only the three merge loops.
  - Generic `add`/`edit`/`remove` engine calls with a table for each type (C.2.3). This change renames all the write calls that the page makes.
  - Pure field builders for the sheets, and `amountOr()`/`textOr()` (C.2.8), and the repeated panels and sheets of the budget screen (C.2.10). This is a rewrite of the sheets. It is better to do it with screenshots for comparison.
  - `question()` divided into a part that loads and a part that draws (the remaining part of C.2.9).
- **Held out, 2026-12-20: a verdict can change, and content rules have no shared vectors:**
  - One field rule for `ratio` and `reshared`, and "only appended to" written one time (C.2.6).
- **Held out, 2026-12-20: not a copy, or the copy costs less:**
  - The holdings of the close sheet (C.3.10). The sheet needs the amount of each head, but `Context.holds` tells only if there is an amount.
  - The plan "left today" in `loans.ts` (C.3.10) counts the EMI of today, and this is correct, because the amount that it is compared with counts the entries of today.
  - `readAmount` and `parseAmount` (C.3.10). "1,234.50" in a bank file and a typed amount follow different rules.
  - The `holdings()` keys, the head case of `ID_FIELDS`, the sums for each account, `{from, shares}` and `Workspace.record()` (C.2.13, C.3.10). Each change has an effect on all the readers, but removes only one or two lines.
  - The exports that only their own file uses (C.2.14). They cause no problem, and possibly a test can use one in the future.

## Step 4: history, debts, recurring entries, reminders and cards

This step has five pull requests: history and the restore action, debts between members, recurring entries, reminders, and the dates of credit cards. Each pull request merges before the next one starts. The questions were asked in two rounds on 2026-12-20.

### Decisions

| Topic | Decision |
|---|---|
| Pull requests | 1. History and the restore action. 2. Debts between members. 3. Recurring entries. 4. Reminders. 5. The dates of cards, and reminders for due dates. History is first, because debts and recurring entries show their history in it. Reminders come after recurring entries, because most reminders are about recurring entries. Cards are last, because they use reminders |
| History | The own sheet or page of a record shows "History" next to who added the record. "History" opens each change in sequence, with the oldest first. For each change, it shows who made it, when, and the value before and after the change ("Amount ₹340.00 → ₹430.00, by Partner, 3 Dec"). Names (accounts, budget heads, groups, persons) show as they were at that change. History is for entries, budget heads and groups. It is also for accounts, but only to read: renames, and when an account closes and opens again (asked 2026-12-20) |
| Restoring | A deleted entry, budget head or group comes back as the same record. It gets the same checks as a new record, so its history shows as one record: added, changed, deleted, restored. `restore` is a new action in content rules version 15. The record comes back as it was when it was deleted, and it shows the names of today. A budget head starts again with no money: its money starts with the month after the restore, not from the month when it was first added (asked 2026-12-20). A member who may add that type of record may restore it, with a connection. The row of a delete in the Log opens the history of the record, and the history ends with Restore. Rows for budget heads and groups do the same. If the group of a budget head is also deleted, the restore also restores the group first. A refusal tells what to do first: "Its account is closed. Reopen it in Books, then restore this spend." If a different person restores your entry, you get an alert, as for a change or a delete. The copy of a household entry and the holdings of a long-term head also come back with the record. An entry from an undone import cannot be restored, because its import is undone (asked 2026-12-20) |
| Debts | A debt is money that one member pays for a different member, outside the budget of Home: a haircut, concert tickets, money lent. The debt is recorded in Home, where the two members see it. The books of the members do not change. Home's spends continue to count as the Home income check of step 3 tells, with no split. "Paid for someone" in Home's Add records who paid, for whom, the amount, the date and a note. For whom: one or more members at the same time, divided equally or by amounts, and each part is its own debt. The payer can be one of them, and the own part of the payer is not recorded. The amount is in Home's main currency, unless a different currency is selected. Home's Books shows the net amount for each pair and currency under "Between members", with each debt and settling under it. All square shows when each pair is at zero. Personal books do not show debts. "Settle up" offers a transfer between accounts that Home can use, or from an account of your own in Home's books, which includes Home's own accounts. It offers "Outside tallybound" only when no account is applicable. The two choices both mark the debt Settled, and part-payments count. Spenders and earners record a debt between any two members, and settle a debt that includes them. The member that the debt names gets an alert, unless that member made the debt (asked 2026-12-20) |
| Recurring entries | Spends, income and transfers can recur. The EMIs of a loan can also recur, from "Repeats" on the EMI sheet. They follow the schedule of the loan, and the split is calculated on the day. Refunds and debts do not recur. A new rule posts by itself, unless a member changes it to wait for a yes. A rule repeats after a number of days, weeks, months or years from a first date. The 29th to 31st go to the last day of a shorter month, and a rule can say "last day of the month". For each rule, weekends stay, or move earlier or later. A rule repeats until a member stops it, and the EMIs of a loan end with its schedule. "Repeats" is on the sheets of Add, and "Repeating" in More lists each rule with its next entry. A change or stop applies from now on, or to this entry only. An entry that waits for a yes stays at the top of the Log until a member confirms or skips it, with one reminder on its day. Each device that may add that type of entry fills the queue of each rule when it syncs. It signs as itself, with the author of the rule inside (asked 2026-12-20) |
| Reminders | Reminders are for entries that wait for a yes, and for a notice on the day before each entry that posts by itself. They are also for the due dates of cards and EMIs, on the day and 3 days before. They come at a time that you select in Settings, 9:00 until you change it. In Home, the reminder of a rule goes to the member who made the rule, while that person is a member. You can set each type to off in Settings, for all your devices (asked 2026-12-20) |
| Cards | A card has a statement day and a due day. The page of the card shows the statement balance (what was owed at the statement day), the minimum due when you type it from the statement, and when the card is due. A payment of the card is a transfer. Its reminder: "Credit card is due in 3 days: ₹23,450.00, minimum ₹1,200.00". The reminder shows the minimum only when you typed it (asked 2026-12-20) |
| Screens | Drawn on 2026-12-20 and agreed on the same day. Each pull request adds its part to `design/mockups/` as "Agreed in step 4" |

### Changes to the plan

- **Restore is its own action,** and not a second `create` with the same ID, which round 1 first selected. The reason: a `create` for a record that is already there is accepted and ignored, and recurring occurrences and copies depend on this. Thus, a create could not also mean "bring it back" (asked 2026-12-20).
- **Reminders come at a time that you select,** in place of the fixed 9:00 of round 1.
- **You can settle from your own account,** and not only from accounts that members let Home use (round 2).

### PR 1: history and restoring (as built)

- **Content rules version 15** (`client/src/content.ts`, `client/src/rules.ts`, `server/workspaces/projection.py`, protocol.md): this version adds a new action, `restore`, with no fields. It is for transfers, income, spends, refunds, EMIs, budget heads and groups. The record must be deleted. Its fields must pass the create checks of the type, as those checks are at that time (`not_restorable`, `not_deleted`, and the own codes of the create checks). These are the fields as they were after the last change. The device and the server both accept `restore` as an action, and examine it against the create scope of the role. Thus, roles get no new scope. The rule vectors pin three cases: a spender restores a spend, the same restore is refused for income, and an unknown action.
- **Server:** the server sends a new alert, `entry-restored`, to the member who added the entry, when a different person restores it. It sends this alert as it sends `entry-changed` and `entry-deleted`.
- **Engine:** `history(workspace, type, id)` gives each accepted change from the log, oldest first, without the ignored creates. For each change, it gives who, when, and the value of each changed field before and after the change, in words, with the names as they were at that change. It also gives the record as it will be after a restore, with the names of today. `restore(workspace, type, id)` restores a deleted group first, for a budget head. It also gives the restore of a head the first day of the next month. The rows of the Log say "restored by", and the Log does not show a restored entry as deleted any more.
- **Screens,** as in "Agreed in step 4, part 1":
  - History on its own screen.
  - "History" next to who added the record, on the entry sheets, on the page of a budget head and on the group sheet.
  - "Account history" at the bottom of the page of an account.
  - The Log row of a delete opens the history, and shows "Restore" to a member who may restore.
  - Restore, with what it restores, and the words of a refusal.
- **Found while building:**
  - **The line on the sheet shows who added the record, and History.** It does not show "Changed twice since", as in the drawing. The reason: a sheet holds the data that the Log gave it when it opened, and that data does not count changes.
  - **A restored budget head starts again from the next month,** as in the drawing (asked 2026-12-20). The first month of a head is set when the head is added. Thus, its restore has a new first day, and this is the only change that may have a field. A target whose month comes before that day cannot be restored, because a new target with that month also cannot be added.

**Verified (locally, in capped containers):** we ran the typecheck of the app and lint. We ran 185 unit tests, which include the rules for the restore action and the new first day of a head. We ran the 75 tests of the server, which include the new alert, and we ran the two sides against the rule vectors (17 scenarios, 193 entries). The engine and browser tests must have the server, so they run in CI.

### PR 2: debts between members (as built)

Its checklist asked the questions on 2026-12-20, and each recommendation was accepted. A member who leaves keeps their own name on their debts (answer 7, with that note).

- **Content rules version 16** (`client/src/content.ts`, protocol.md): this version adds two new types. `debt` is one record for the part of each person, and the records share a `batch` when they are recorded together. `settle` holds the transfer that it names, if there is one. The content rules now see the author of a change. Thus, only one of its two persons or an earner can make a settling. Only its persons, the member who recorded it, or an earner can change or delete a debt or settling. A member who may add a debt can record one between any two current members. Nobody can delete a transfer that a settling names, or change its money or accounts, until the settling is deleted. Debts and settlings can be restored. The spender preset gets `debt` and `settle`, on the server and on devices, and the rule vectors pin this.
- **Netting** (`client/src/debts.ts`): the app calculates the net amount for each pair and currency, oldest first (date, then log order). Each debt or settling first clears what the other person still owes. A debt with nothing left is Settled, and a debt with a part left stays open. All square shows when there was a debt and each pair is at zero. An equal split gives the extra smallest units to the first persons named.
- **Engine:** the engine has `addDebt` (it records a split as its parts, without the own part of the payer), `editDebt`, `deleteDebt`, `settleUp`, `deleteSettle` and `debts`. `settleUp` writes the transfer first, then the settling. If the settling is refused, `settleUp` undoes the transfer. The two persons that a debt or settling names get an alert, which the device that writes it seals. The Log shows a batch as one row. History shows the persons of a debt by name.
- **Screens,** as in "Agreed in step 4, part 2":
  - Paid for someone in Home's Add (amount and currency, Paid by, For, Evenly or By amounts, and the split before you save).
  - Between members on Home's Books: the line of each pair with Settle up, and its debts and settlings under it, the Settled stamp and the All square sticker.
  - Settle up, by transfer (one side is always one of Home's own accounts, in the currency of the debt) or outside Tallybound. It shows a part-payment as a part-payment.
  - The sheet of a debt (change, delete, History) and the sheet of a settling (delete, History).
  - The rows of the Log, and its Debts filter.
  - The notification.
- **Found while building:**
  - **All square** shows as the "are square" line of each pair and the Settled stamps on its debts. It does not show as cards for each month, as in the drawing.
  - **The second line of the notification** is "In Home.", as for other alerts. It is not the note and day of the debt.
  - **The accounts in Settle up** are only those in the currency of the debt, because a settling moves exactly the amount that its transfer moved. If there are fewer than two such accounts, Settle up offers only outside Tallybound.
  - **When you delete a settling,** its transfer stays, because the money did move. If the money did not move, the sheet of the settling tells you to delete the transfer also.

**Verified (locally, in capped containers):** we ran the typecheck of the app and lint. We ran 194 unit tests, which include the new rules, the netting and the words of the alerts. We ran the 104 tests of the server, and we ran the two sides against the rule vectors (17 scenarios, 195 entries). The engine and browser tests must have the server, so they run in CI.

### PR 3: recurring entries (as built)

Its checklist asked the questions on 2026-12-21. Answers 2a, 3a, 4a, 5a, 6a, 9a and 10a were as recommended. Answer 1 was "a + b, use a pointer for history". Thus, the entry of a rule and how frequently it repeats do not change. A change from now on ends the rule and starts a new rule that points to it, so History and Repeating show them as one. Answer 7b: an EMI rule always asks first, and the member who records the EMI calculates its split. Answer 8b: if a date cannot post, its rule stops until a member starts it again.

- **Content rules version 17** (`client/src/content.ts`, protocol.md): this version adds a new `rule` type, and `due` for a rule that asks first. An entry that a rule makes has `rule` and `rule_due`, and its ID comes from these two. The entry counts only if its rule, as it is when the entry arrives, still makes that date with exactly those fields. If an old queued copy is released after a change or a stop, that copy does not count, on all devices. One-offs (`once`) skip a date, or change its amounts, day or note. The control rules let `rule` and `due` through for each member whose role may add an entry that a rule can make. This is the same on the server and on devices, and the rule vectors pin it. The content rules examine the type of entry.
- **Dates** (`client/src/repeat.ts`): a rule repeats after a number of days, weeks, months or years from the first date. The 29th to 31st go to the last day of a shorter month, or a rule can always use the last day. A rule keeps weekend dates, or moves them to the Friday before or the Monday after. An entry posts at 00:05 on its day, in the time zone of the rule.
- **Engine:** the engine has `addRule` (the entry that the member adds is the first entry of the rule), `changeRule` (from a date on), `ruleOnce`, `stopRule`, `deleteRule`, `confirmDue`, `skipDue`, `repeating`, `rulePage` and `waitingDues`. At each sync, each device whose member may add that type of entry queues the next 60 days on the server. It also removes the copies written before the last change of the rule (its own copies, or all copies if the member is an earner), and queues them again. The alerts that a queued entry must send to a member are sealed with it, and are sent on its day. If a date passed and nothing posted, the device writes the entry then, if it still can. If it cannot, the rule stops, with the date and the reason.
- **Screens,** as in "Agreed in step 4, part 3":
  - Repeats on Add spend, income and transfer (every, the last day, weekends, ask me first), and on the EMI sheet.
  - Repeating in More, with each rule and its next date.
  - The page of a rule: the entries that come next (change or skip each one), the entries that it already made, Change from now on, Stop, Start again and Delete, and its History.
  - The entries that wait for a yes, at the top of the Log, with Confirm, Change first and Skip. An EMI opens its sheet.
  - The rows of the Log for entries that a rule made ("repeating: Rent. Posted by itself", or "Confirmed by Partner"), and for the changes of the rule itself.
- **Found while building:**
  - **Repeats is inline on Add,** under When, and not on a sheet of its own as in the drawing. Thus, the entry and how it repeats save together.
  - **A rule with a first date in the past** catches up: the dates between its first date and today are written when the rule is saved.
  - **A one-off or a change from now on** of an entry in two currencies changes only its note or day. A new amount must have the two amounts, so the entry is added again.
  - **The member who made a rule that stops** sees the stop on the page of the rule, in Repeating and in the Log. They do not see it in "Changes that didn't count", which lists only the refused changes of a device itself.
  - **Queued alerts** count in the limit of the server, which is 30 an hour for each sender. Above that limit, the member gets the information from their copy, as with each alert that cannot be sent.
  - **The test server does not run a scheduler,** so the engine test examines what is in the queue and the catch-up path, not a release. The release worker has its own server tests.

**Verified (locally, in capped containers):** we ran the typecheck of the app and lint. We ran 198 unit tests, which include the new rules, occurrences against their rules, and the dates. We ran the 104 tests of the server, and we ran the two sides against the rule vectors (17 scenarios, 198 entries). The engine and browser tests must have the server, so they run in CI.

### PR 4: reminders (as built)

Its checklist asked the questions on 2026-12-21. Answers 1a, 3a, 4a, 5a, 6a and 8a were as recommended. 2b: reminders go 60 days forward, as recurring entries go into the queue. The hourly limit of the server does not apply any more to reminders that you send to yourself. 7b: if the time of a reminder is already past when it is written, it is sent immediately. 9b: the card reminder, with its switch, comes fully with PR 5.

- **Content rules version 18** (`client/src/content.ts`, protocol.md): this version adds `remind_at` and `remind_off` to the record of your personal workspace. Thus, your time and switches go to all your devices, and to no other person.
- **Server:** a reminder that you send to yourself is not in the limit of 30 an hour. As an alternative, at most 2,000 reminders can wait unsent for each member (`too_many_reminders`).
- **Engine:** at each sync, for each workspace, the engine finds the reminders for you in the next 60 days. These are: waiting for you (a rule that asks first, on its day), the day before (a rule that posts by itself, and in a household only for rules that you made), and EMIs due (a loan with a schedule that no repeating EMI pays, 3 days before and on the day, and in a household only for earners). The engine seals each reminder to yourself, with an ID that comes from its subject. Thus, it is sent one time, and again only if its time moves, and the engine removes it when it is not due any more. A local table keeps a record of the sent reminders. The device that opens a reminder writes its words from its own copy, as the data is at that time. When the time of a reminder comes, it goes into Notifications, and it opens the Log, the page of the rule or the page of the loan.
- **Screens,** as in "Agreed in step 4, part 4": Settings gets Reminders, with the time and a switch for each of Waiting for you, The day before and EMIs due. This PR also adds the words of the notification.
- **Found while building:**
  - **A reminder goes into Notifications** when its time comes and the app syncs, and also when you open the push. Thus, it is there also when notifications are off on that device.
  - **The service worker**, when no Tallybound tab is open, still shows the general line, as for each sealed alert. The reason is that only an open tab holds the keys to write the words.

**Verified (locally, in capped containers):** we ran the typecheck of the app and lint. We ran 199 unit tests, which include the new settings fields. We ran the 111 tests of the server, which include the count of reminders to yourself. The engine and browser tests must have the server, so they run in CI.

### PR 5: cards' dates (as built)

Its checklist asked the questions on 2026-12-21. Answers 1a, 3a, 4a, 6a and 7a were as recommended. 2b: each statement has a record of its own, with its minimum typed into it, and the page of the card lists the earlier statements. 5b: in a household, the reminders of a card go to each member who may record transfers.

- **Content rules version 19** (`client/src/content.ts`, protocol.md): this version adds `statement_day` and `due_day` to a card, both or neither. It adds the `statement` record, one for each card and statement date, with an ID that comes from these two. The record holds the minimum due (0 for none). It also adds `card` to the reminder kinds. The control rules let a member who may record transfers write a statement (5b), in `client/src/rules.ts` and the projection of the server, with two new vectors.
- **Dates** (`client/src/card.ts`): if a month does not have a day, the last day of that month is used. A statement is due on the first due day after it (1a). Thus, "statement 15th, due 5th" is due in the next month, and "statement 1st, due 20th" is due in the same month.
- **Engine:** the engine calculates the most recent statement of each card from the log. It gives what the card owed (the balance at the end of its day), what was paid in after that (transfers into it), what is left (3a), its minimum, when it is due, the next statement, and up to 11 earlier statements (2b). The card reminders join the reminders of PR 4. They come 3 days before and on the due day, while a part of the statement is left (4a). In Home, they go to each member who may record transfers (5b). A reminder that arrives after the payment says "Credit card: paid".
- **Screens,** as in "Agreed in step 4, part 5":
  - The two days, when you add or change a card, with a line that tells where they come from.
  - The page of the card: the statement, minimum due, due date, what was paid and what is left, Pay it, the sheet of the minimum, and earlier statements.
  - "Due 5 Jan" in Books (7a).
  - "Cards due" in Settings.
- **Differs from the drawing:** the due day is not always in the next month (1a). The page also shows what was paid and what is left (3a), and earlier statements (2b).
- **Found while building:**
  - **The days can change, but you cannot clear them** after they are set, because an update cannot remove a field. Thus, the sheet does not offer "None" then.
  - **"Pay it" fills the amount with what is left, in the currency of the card.** A payment from an account in a different currency shows fields for the two amounts, as each transfer does.
  - **A payment with the date of the statement day counts in that statement,** as the statement of a bank includes that day. Thus, the statement owes less, and does not show the payment as paid after the statement.

**Verified (locally, in capped containers):** we ran the typecheck and lint. We ran 205 unit tests, which include the dates and the new rules. We ran the regenerated rule vectors (200 entries) on the two sides, and the workspace tests of the server (75). We also ran the cards and reminders engine tests against a real server. The browser test runs in CI.

## Step 5: budget models

This step has four pull requests: drafts and the copies of the budget, how to merge and split budget heads, the projection and what-if, and the month's day. Each pull request merges before the next one starts. The questions were asked in two rounds on 2026-12-22.

### Decisions

| Topic | Decision |
|---|---|
| Pull requests | 1. Drafts: the copies of the budget, how to compare them and make them live, with amounts, shares, targets, Home's ratio and expected income. 2. Merge, split, pause and close. 3. The projection and what-if. 4. The month's day. |
| Drafts | Each change to the money of the budget goes through a draft: amounts, shares, targets, Home's ratio and expected income (1b, 3b). When a member adds a budget head, or changes its name, group and color, the change is immediate. A member can still change or delete a head immediately if nothing names it yet (17a). The workspace keeps drafts, for earners. Spenders do not see them (4a). |
| Copies | When a draft becomes live, the app saves a full copy of the budget from the month of the draft. This copy is a model. The months before keep their own copies (2b). |
| A draft's screen | The full budget by group, with each head. A changed head shows the old amount with a line through it. The check at the top (expected income, what heads get, what is left) changes after each change. "Changes only" is a switch, off at first (asked for in round 2). A reason for each draft, and a note for each head (10a). |
| Plan next month | Always on the Budget, as "Plan January", and as `P` (11b). |
| Comparing | Against what is live, or against a different draft (12a). A table on a laptop, and one column on a phone, as for the draft (5a, round 2). |
| Making live | An earner does it, online, with a confirm, for a month that did not start yet. If a different draft became live before this draft, this draft is behind, and it is brought up to date first. Its own changes stay (13a, and 2a in the checklist). Everyone sees a row in the Log, and the app tells the other earners (2a, round 2). |
| Home's ratio and targets | When a person joins or leaves, Home's ratio goes into a draft. The answer for a target also goes into a draft (18b). The answer for a target counts from the next month, and the month of the question gets nothing (1b, round 2). The app still shows earners the question when they open the workspace. The answer starts the draft of the next month, or goes into it, and the question stops (1a in the checklist). |
| Merging and closing (PR 2) | A head that stops keeps its entries and its page (5a, 6a). A paused head keeps what it has (7a). A head must be at zero before it can close (8b). The type and currency of a head never change: close it and add a new head (9b). |
| Projection (PR 3) | Twelve months forward, with live and a draft next to each other (14a). What-if: up to three scenarios, kept with the drafts, and one of them can become a draft (15a). |
| The month's day (PR 4) | It can change from a month. A rule (the last working day: pay on that day starts the next budget month) can replace it (3a, round 2). An earner can start the next month up to 7 days early, only from the menu of the Budget (16a, and 4b, round 2). |
| Screens | Drawn on 2026-12-22 and agreed on the same day. Each pull request adds its part to `design/mockups/` as "Agreed in step 5" |

### PR 1: drafts and the budget's copies (as built)

Its checklist asked the questions on 2026-12-22. Answers 1a, 2a, 3a and 4a were all as recommended.

- **Content rules version 20** (`client/src/content.ts`, `client/src/rules.ts`, `server/workspaces/projection.py`, protocol.md): this version adds three new types. `draft` holds its month (the first day of a month), its reason, and the model that it was planned from. It also holds expected income or Home's ratio when it changes them. It can be deleted only while it is not live. `draft_head` holds what a draft plans for one budget head, with an ID that comes from the draft and the head. Thus, when two earners change different heads, they do not write over the changes of each other. `model` is a draft that became live: the full budget from its month. Nobody can change or delete it. The three types are for members who may update budget heads. The name of a used head may change (4a).
- **Reading a month** (`client/src/models.ts`, `client/src/months.ts`): a month uses the most recent model that starts on or before the start of the month. Before the first model, a month uses the own fields of the heads and of the workspace, so data that is already recorded does not change. The ratio, own shares and expected income of a model join the existing lists from its month. The answer for a target in a model counts from its month, and lets a head that waits from that month continue.
- **Engine:** the engine adds drafts (start, change, compare with live or with a different draft, bring up to date, make live, delete), and the "From January" marker of each head. It puts the answers to the questions for the target and the ratio into the draft of the next month. It also adds the row in the Log, and the alert and notification for the other earners.
- **Screens,** as in "Agreed in step 5, part 1":
  - Plan January and Drafts on the Budget.
  - The list of drafts.
  - A draft with each head.
  - The sheet of a head in a draft (its amount or target and month, its own shares in Home, a note, As live).
  - Expected income and Home's ratio in a draft.
  - The screen that compares drafts.
  - The make-live confirm.
  - "From January" on the Budget and on the page of the head.
  - Rename and "Change its amount in a draft" on the page of a used head.
  - The "Budget changes" filter of the Log.
- **Differs from the drawing:** a draft that is behind offers only "Bring it up to date" (2a). Its own changes stay, and they are read against the newer model.
- **Found while building:**
  - **The first expected income and the first ratio are still set directly,** as when a member adds a head. The reason is that nothing is live yet to change. Each change after that goes through a draft.
  - **A model for a later month applies from its month.** If a draft becomes live for January while February already has a model, the draft changes only January. The draft tells this.
  - **A field cannot be removed after it is set.** Thus, when a head in a draft is "As live" again, it is written with the live values. The answer for a target is written with an empty answer.

**Verified (locally, in capped containers):** we ran the typecheck, lint, 205 unit tests and the regenerated rule vectors (202 entries). We also ran the drafts, target, Home and budget heads engine tests against a server. The browser test runs in CI, because the Playwright image on this machine is older than the image of main.

### PR 2: merging, splitting, pausing and closing (as built)

Its checklist asked the questions on 2026-12-22. Answers 1a, 2a, 3a and 6a were as recommended. 4: when an earner resumes a paused target, the earner selects one of two options: keep its month, or move it to a later month by the number of months that it was paused. 5: both. A head must be at zero before the draft can become live, and the app examines it again on the first day of its month. If it is not at zero then, it stays open, and the Log row of the draft tells this.

- **Content rules version 21** (`client/src/content.ts`, protocol.md): a head in a draft or model may have `stop` and `paused`. `stop` merges into one head, splits among heads by parts of 10,000, or closes. In a draft, {} means none. The heads that a stop names must be live, must not be Home heads or the head itself, and must be in its currency.
- **Months** (`client/src/months.ts`, `client/src/engine.ts`, `allMonths`): a head that stops has no months from the month of its model. What it had at the end of the month before goes into the heads that replace it, by their parts. The last head gets what is left after rounding (1a). Its entries with dates from then count in the first of these heads (3a). The entries of a closed head go to "needs a head", as an imported spend without a head does. A paused head gets nothing. When a target resumes and keeps its month, it divides what it must still save over the remaining months, as before. The sum of Books, Home's shares and long-term money do not count a stopped head any more.
- **Splitting** adds the new heads immediately, in the group and currency of the head (also its own shares and its rupee rate). Each new head has its amount from the month of the draft (17a). "All to the first" gives all that is left to the first head, and nothing to the others (2a).
- **Screens,** as in "Agreed in step 5, part 2":
  - The sheet of a head in a draft offers Merge into…, Split…, Pause or Resume, and Close, each with its sheet.
  - The draft, the comparison and the confirm each show the change in words ("Merges into Groceries").
  - The Budget lists stopped heads under Stopped.
  - The page of a head tells where it went. The head that replaces it tells what came in, and its entries from the stopped head show "(was Vegetables)".
- **Differs from the drawing:** a split of what is left is all to the first head or by %, not by amounts (2a).
- **Found while building:**
  - **New heads from a split stay if the draft is deleted.** Nothing names them yet, so they can be deleted from their pages.
  - **A head cannot merge into a head that stops** in the same draft or in an earlier draft. When you try to make the draft live, the app tells which head.

**Verified (locally, in capped containers):** we ran the typecheck, lint, and 206 unit tests, which include the new stop rules. We ran the rule vectors (unchanged), and 17 engine tests that touch the budget, which include the new test. We also ran the drafts and merging browser tests in Chromium.

### PR 3: the projection and what-if (as built)

Its checklist asked the questions on 2026-12-22. The answers were 1a to 8a, as recommended.

- **Content rules version 22** (`client/src/content.ts`, protocol.md): this version adds a `scenario` record for earners, like a draft. It has a name, an income in the main currency, and its places. Each place is a head, group or account, with an amount, a part of the income in 10,000ths, or the rest. A place occurs one time only, and the rest at most one time. Each place must be live and must not be a Home head. A scenario can be changed or deleted freely, and it is never in the Log.
- **The projection** (`projection()` in `client/src/engine.ts`): the projection shows twelve months from the month of a draft, with live next to the draft, as if the draft became live. Or, it shows twelve months from this month, with live only, from the Budget, for everyone (1a, 2a). It calculates the months forward with the models applied, which includes merges and the other changes. From the next month, a monthly head spends what it gets, and long-term heads save (14a). Each month has expected income, what heads get and what is left. In a household, a month has only what heads get. The projection gives the balance of each head at the end of a month, for "Show a head" (3a). For each target, it finds the month when the target is reached, up to ten years forward, or when the target falls short or stops.
- **What-if** (`scenarios()`, `newScenario()`, `saveScenario()`, `deleteScenario()`, `draftFromScenario()`): "Now" is first, from the expected income of this month and what each head and group gets (5a). A new scenario is a copy of it, with one place for each group. There are three scenarios at most. The amount of a place is as given, a part of the income, or what is left after the other places (6a). All amounts are in the main currency, and a head in a different currency uses its rate (8a).
- **Making a draft from one** (7a): this makes the draft of the next month, with the name of the scenario. The income of the scenario becomes the expected income of the draft. The amount of a group divides among its heads as they get now, unless the scenario names a head on its own. Long-term heads get their amount for a year, or for every few years.
- **Screens,** as in "Agreed in step 5, part 3":
  - "The next 12 months" from the Budget and from a draft (a table on a laptop, and one month for each row on a phone, with its heads when you tap it: 4a).
  - The targets below it.
  - What-if from Drafts, with Edit, Make a draft from each, and Add a scenario.
- **Found while building:**
  - **A target that a scenario names does not go into the draft either,** as an account does not. A target saves by its amount and month, not by an amount for each month. The draft tells which places did not go into it, one time, when it is made, and not in its reason (60 characters).
  - **The what-if table on a phone** scrolls to the side, as the table on a laptop does (not asked for, and the drawing showed only a laptop).

**Verified (locally, in capped containers):** we ran the typecheck, lint, and 207 unit tests, which include the scenario rules. We ran the rule vectors (two new entries: a spender cannot keep a what-if, and an earner can), and the workspace, accounts and push tests of the server. We ran 18 engine tests that touch the budget, which include the new test. We also ran the drafts, merging and what-if browser tests in Chromium.

### PR 4: the month's day (as built)

Its checklist asked the questions on 2026-12-22. Answers 1a, 2a, 3a and 5a were as recommended. 4b: it is possible to undo an early start on the same day, if nobody spent money from the new month yet. 6b: drafts and targets keep their dates. If the date of a draft does not start a month any more, the draft must move before it becomes live.

- **Content rules version 23** (`client/src/content.ts`, protocol.md): the record of the workspace gets two fields. `days` is the day that applies from a given month and after it (a day of the month, or the last working day). `early` holds the months that started early. Each month must start after the month before it, and an early start is at most 7 days before the planned start of its month.
- **Months** (`client/src/months.ts`): the single day became a schedule. `monthStart`, `nextStart`, `monthName`, `namedStart` and `dayOf` use the schedule in place of the number, and all other code counts as before. Months keep their names: with the last working day, February starts on Fri 29 Jan. The month before a change is shorter or longer, so that it ends where the change starts. Monthly heads get their full amount in that month (2a).
- **Changing the day** (`setDay`): earners change it, from a month that did not start yet, on its own sheet and not in a draft (1a). The change shows in the Log for everyone, and the app tells the other earners. If a different change is planned from that month or a month after it, the new change replaces it.
- **Starting early and undoing** (`startEarly`, `undoEarly`): an earner can start the next month up to 7 days before its planned start, for that month only. The month gets its money then. It is possible to undo the early start on the same day, if nobody spent money after it (4b). The app tells the other earners about the two actions.
- **Drafts and targets** (6b): if the date of a draft does not start a month any more, the draft tells this, with "Move it to …". It cannot become live until it moves. The month of a target is still the month that its date names.
- **Households** (5a): a household has its own day and early starts. The Home head of each member follows the day of their own books, as before.
- **Screens,** as in "Agreed in step 5, part 4": a More button on the Budget, next to Plan January, holds Month's day, Start February early (only in the last 7 days), Undo it (the same day), The next 12 months, Drafts and What-if (3a). The Month's day sheet shows a preview of where the next two months start, and if the month before is shorter or longer.
- **Found while building:**
  - **A live budget model keeps its month:** the day cannot change from a month at or before the month of a model, because the month of the model then moves. The sheet tells which model, and tells you to change the day from a month after it.
  - **A month that started early takes its model with it:** a model counts from the first day of its month, as that day is now. Thus, the model of March counts from an early start on 22 Feb.
  - **The sheet for the first day does not say any more that the day cannot change.** It says that an earner can change it at a later time, from More on the Budget.

**Verified (locally, in capped containers):** we ran the typecheck and lint. We ran 210 unit tests, which include the schedule (the last working day over a year, a short month, a long month, an early start) and its rules. We ran the rule vectors (unchanged), and the workspace, accounts and push tests of the server. We ran 21 engine tests that touch the budget, which include the new test, and the drafts test now examines that the other earner gets a message. We also ran the month's day, drafts, merging and what-if browser tests in Chromium.

## Step 6: views, analysis, exports and the SQL console

This step has five pull requests: Analytics and its views, tags and pivots with saved views, exports and the monthly reminder, the SQL console, and the command palette. Each pull request merges before the next one starts. The questions were asked in two rounds on 2026-12-22.

### Decisions

| Topic | Decision |
|---|---|
| Pull requests | 1. Analytics: the wide view, over and under, and trends. 2. Tags, custom pivots and saved views. 3. Exports and the monthly reminder. 4. The SQL console. 5. The command palette (1a). |
| Analytics | A tab of its own, between Budget and Books, on a phone and on a laptop (2a, and 1a, round 2). The number keys follow the tabs: Log 1, Budget 2, Analytics 3, Books 4, Members 5 (8a in the checklist of PR 1). |
| The wide view | Budget heads by group on the side, months across the top, and one figure in each cell (spent, with a switch for got or left). The total of each month, and over or under, at the bottom. One month at a time on a phone (3b). A cell opens the month of the head, with "Open in the Log" (17a). |
| Ranges | Last 12 months (the default), This year, Last year, Last 6 months, or months that you select. A saved view keeps a preset, so it moves forward with time (2b, 7a, round 2). |
| Over and under | Monthly heads: what they got minus what they spent. Long-term heads next to it: what they saved against their plan. A year adds its months together (4a). Got is only what the month gave, not what came from earlier months (3a, round 2). |
| Trends | The spends of a head or group for each month, with what it got as a second line. Small trends next to each other (5a). |
| Pivots and saved views | You select the rows, the columns and a figure, and you can keep the result as a saved view (6a). The maker selects who sees a saved view (only the maker, everyone, by role, or named members). Each earner can change or delete a shared view (8, 18b). |
| Currencies | By currency at first. "In your main currency" adds together the main-currency amount of each entry. It does not include the entries without one, but it counts them (7a). |
| Tags | One or more on each spend, refund, transfer and income. You type tags freely, and the app suggests tags (9b). Pivots get "Came in" and "Moved", so their tags count (4a, round 2). |
| Exports | CSV, JSON and a copy of the database of the device, made on the device (10a). Everyone can export what they can see. A chart exports as SVG, with its numbers as CSV (11a). Exports are in the settings of the workspace, and Export is on each view (5a, round 2). |
| The reminder | On the first day of the month of each workspace, to its earners. Each person can snooze it to a time that they select, or select "Don't remind me again", for each workspace. They can set it to on again in its settings (12a, 20a). Automated exports keep their settings for a future version (13b). |
| The SQL console | A read-only copy in plain tables. The app makes it when the console opens, only in memory, and removes it when you leave the console (14a, and 6a, 8a, round 2). A query can be kept as a saved view (15a). A person without the console sees its result (19a) and, after 11a of PR 4, its SQL, read-only. The layout is as in Metabase (PR 4). |
| The command palette | `⌘K`: actions, places, views and saved views. On a phone, a search button (16a). Entries through a search of the Log, recent choices by ID, and a sidebar row (PR 5). |
| Screens | Drawn on 2026-12-22 and agreed on the same day. Each pull request adds its part to `design/mockups/` as "Agreed in step 6" |

### PR 1: Analytics, the wide view, over and under, and trends (as built)

Its checklist asked the questions on 2026-12-22. The answers were 1a to 8a, as recommended.

- **No new content rules** (the version stays 23): the app stores nothing. The address of the page keeps the range and the currency (`?range=`, `?in=`), so a link or Back keeps them.
- **Sums** (`client/src/analytics.ts`): this module calculates ranges (the presets, or "YYYY-MM..YYYY-MM", ten years at most), the totals of each month and over or under, and a long-term head over a range.
- **Engine** (`analytics()`, `headMonth()` in `client/src/engine.ts`): the engine gives the months of each head in the range, as the Budget already calculates them, with the models applied. Got is what the month gave, plus moves in, minus moves out, and never what came from earlier months (1a). Spent is spends minus refunds (2a). For your share of Home, spent is what you gave (3a). The plan of a long-term head is its amount for each month, as its model had it, so a paused month counts as behind (4a). In the main currency, got uses the own rate of the head (5a), and spends use their own main-currency amount. A head shows only for the months when it was there, and a stopped head shows with its month (6a). `headMonth` gives the figures of a cell and the entries that it counts.
- **Screens** (`client/src/ui/screens/analytics.ts`), as in "Agreed in step 6, part 1":
  - The Analytics tab, with a line chart icon, and its list.
  - The wide view (a table on a laptop, one month at a time on a phone).
  - The sheet of a cell, with "Open in the Log".
  - Over and under, by month or by year, with long-term heads below.
  - Trends: small trends for each group on one scale. The chart of each trend is drawn as the chart of the loan is, with arrow keys and "Show the numbers".
  - The range chips with Pick months…, and the currency chips when there is more than one currency.
- **The Log** gets a Month filter, by budget month. "Open in the Log" sets this filter and the budget head (7a). A link in the app now keeps its `?` part.
- **Differs from the drawing:**
  - **Long-term heads have their own table** under over and under (got, spent, holds at the end, against plan). They do not have a column (4a).
  - **The Analytics list has only the three views** until saved views come in PR 2.
- **Found while building:**
  - **A spend has a main-currency amount only when its account is in the main currency.** Spends do not record one of their own (only income does). Thus, "In ₹, added up" does not include a dollar spend from a dollar account, but it counts it.
  - **The range starts at the first month that has data,** so "Last 12 months" in a new workspace does not show eleven empty columns.
  - **The wide table opens scrolled to its most recent month.**

**Verified (locally, in capped containers):** we ran the typecheck and lint. We ran 214 unit tests, which include ranges, totals in a currency and added together, and a long-term head behind its plan. We ran 10 engine tests that touch the budget, which include the new test (a move, a refund, a model from January, a dollar head added up in rupees, the entries of a month). In Chromium, we ran the Analytics, month's day and import browser tests, and the two tests that push the number key of Members.

### PR 2: tags, custom pivots and saved views (as built)

Its checklist asked the questions on 2026-12-23. The answers were 1a, 2b, 3b, 4b, 5b, 6 (both), 7b, 8a, 9b, 10a and 11c. The answers to the follow-up questions were 12b, 13a, 14a, 15b (filled from the amount of the head when the head is in the main currency, and must be the same), 16a and 17b.

- **Content rules version 24** (`client/src/content.ts`, protocol.md, and the server accepts it): this version adds these items:
  - `tags` on spends, refunds, transfers and income: lower-case words with hyphens between them, 50 characters and 30 for each entry (1a, 12b).
  - `amount_main` on a spend or refund from an account that is not in the main currency. It is equal to the amount of its head when the head is in the main currency (11c, 15b). A transfer also has it when no side is in the main currency (16a).
  - A `tags` column in the columns of an import (14a).
  - `view`, a saved view that the workspace it is about keeps, with who sees it (2b, 8, 18b).
  - The spender preset gets `view:create`, `view:update` and `view:delete` (3b), on the server and on each device. Viewers cannot save views (17b).
- **Engine** (`client/src/engine.ts`):
  - `tags()`, `tagEntries()` and `retag()`. `retag()` renames or removes a tag on each entry that you may change, and merges it with a tag that is already there. The other entries keep the tag (9b).
  - `pivot()`, from the same months and entries as part 1 (pure sums in `client/src/analytics.ts`). Rows are by group, budget head, account, who recorded it, whose account, or tag (13a). Columns are by month, quarter, year or none. The figure is spent, got, left, over or under, how many, came in or moved. An entry under two rows counts under each row, and one time in the totals. Got, left and over or under come from the months of the budget head. Thus, they are blank for other rows (7b), and only the group and head filters apply to them.
  - `views()`, `saveView()` and `deleteView()`.
  - A spend from an account that is not in the main currency, on a head that is in the main currency, gets its main-currency amount from the amount of its head.
- **Screens:**
  - Tags on the spend, refund, transfer and income sheets. You type a tag or select a suggested tag, and each tag opens its page (`client/src/ui/tags.ts`).
  - A field for the main-currency amount on spends, refunds and transfers that must have one.
  - The Tag filter of the Log, with its filters kept in the address, and tags under each row (8a).
  - The pivot (`/analytics/pivot`), the Tags list, and the page of a tag with Rename and "Remove from every entry" (`client/src/ui/screens/pivot.ts`).
  - Save view on the Log, the wide view, over and under, trends and pivots. Each one keeps its range, currency and switch in the address (4b, `client/src/ui/views.ts`).
  - The bar of a saved view, with Save changes, "Name and who sees it", and "Copy as mine".
  - Saved views only in the list of Analytics: yours first, then those shared with you (5b).
  - The Tags column of an import, split at ";" or ",", and "Tag every row with" (14a).
- **Differs from the drawing:**
  - **Filters are in a Filters fold** under the range, not in fields next to the rows.
  - **Export is not on the pivot yet:** it comes with part 3.
- **Found while building:**
  - **An import does not get main-currency amounts.** The file of a bank has none. Thus, the spends and transfers of an import, and an imported spend that gets its first head, save without one. Main-currency sums do not include them, but count them, as for entries from before version 24. If you change the account, head or amounts of one of them, the sheet shows the field for it.
  - **When you add a tag to an entry from before version 24, the sheet shows no more fields.** It shows the field for its main-currency amount only when its account, head or amounts change.
  - **A tag that is still in the field saves too,** so when you leave the field, you do not lose it.

**Verified (locally, in capped containers):** we ran the typecheck and lint. We ran 223 unit tests, which include the version 24 rules (tags, main-currency amounts, views and who changes them), typed tags, quarters, and the totals of a pivot. We ran the workspace, accounts and push tests of the server. We ran 8 engine tests, which include the new test (two tags counted one time, rupees filled from a head, tags renamed and merged, a view saved, changed and deleted) and the test of part 1. In Chromium, we ran the new browser test (a spend with a tag, the Log filtered by tag, a pivot saved for everyone, then opened and copied by a spender). We also ran the Analytics, import, income, budget heads and repeating browser tests in Chromium.

### PR 3: exports and the monthly reminder (as built)

Its checklist asked the questions on 2026-12-23. The answers were 1a, 2a, 3b, 4b, 5 (a and c: an export is recorded in the workspace, where an export by any earner ends the reminder of the month for all earners, and in your own list across workspaces), 6a, 7a, 8a, 9b, 10b, 11 (a and b, kept apart: the settings of the workspace, which earners set, and your own settings for it) and 12a.

- **Content rules version 25** (`client/src/content.ts`, protocol.md, and the server accepts it): this version adds these items:
  - An `export` record (kind, day, who), which everyone may write, also viewers (5a).
  - On your personal record: your exports, the snooze or "off" of each workspace, and the settings of your automated exports (5c, 7a, 11b).
  - The `auto_export` of the workspace (11a).
  - `export` in the reminder kinds that you can set to off (8a).
  - Each preset gets `export:create`, on the server and on each device. The rule vectors have a viewer who records an export, and who is refused when they try to delete it.
- **The files** (`client/src/exports.ts`, pure): this module makes CSV with a byte-order mark and amounts as decimals, a zip that only stores, with CRC-32 (2a), file names `tallybound-<name>-<day>.<ext>` (12a), and the plain tables of the database (1a).
- **Engine:** `exportData()` makes the zip (entries, accounts, budget heads, months, and `import.csv` in the template columns of Import, 3b), the JSON (each live record, and the history of accepted changes, 4b) or a database made in memory (accounts, entries, entry tags, groups, budget heads, months, members, but no keys and no history). Then it records the export. `viewExport()` gives the name of the CSV of a view. The engine also has `exportStatus()`, `setExportRemind()` and `setAutoExport()`. The reminder is a new type. It goes on the first day of each month at your time, to earners (to you, in your personal workspace). It does not go if the export is done, if it is off for that workspace, or if it is off in Settings. A snooze sends it at its time, in that month (7a, 8a). Backed up means an export in this month.
- **Screens** (`client/src/ui/screens/backups.ts`):
  - Settings gets Export and Backups for the workspace.
  - Export lists the three kinds, with the reminder of this month ("Snooze a week", "Snooze until…", "Don't remind me again") while it is due.
  - Backups has the reminder, the last export and who made it, and automated exports, of the workspace and yours, marked "Not yet".
  - Reminders in Settings gets "Export reminder".
  - The bar of each view gets Export (CSV of what it shows), which is a "…" on a phone (9b). A trend adds its picture as SVG.
  - Backed up shows on Export, on Backups and next to the title of the Log (10b).
- **Differs from the drawing:**
  - **The choices of the reminder are on the Export page,** where the reminder opens, not in a sheet over Notifications.
- **Found while building:**
  - **Import did not accept its own template with a Tags column** (since #59). It now accepts it, so `import.csv` goes into Import again.
  - **A cell that a spreadsheet can run as a formula** (it starts with `=`, `+`, `-` or `@`, and it is not a number) gets a `'` at its start, as OWASP recommends. A note of that type keeps the `'` when it goes through Import again.
  - **The amounts in the database are decimals** (`real`), as in the CSV, so sums show as money.
  - **A custom role without `export:create` still gets its file.** Only the record is not written.
  - **The export of the Log is its rows as the Log shows them** (when, date, what, details, amount, note, tags).
  - **A workspace with no account or budget head does not get a reminder:** there is no data to back up yet.

**Verified (locally, in capped containers):** we ran the typecheck and lint. We ran 229 unit tests, which include the version 25 rules, the quotes in CSV, decimals, file names and the zip. We ran the regenerated rule vectors (206 entries), and the workspace, accounts and push tests of the server. We ran 9 engine tests that touch step 6, reminders, stickers, cards and import, which include the new test (the three files, recorded, the reminder snoozed, removed when done, set to off, the switch in Settings). In Chromium, we ran the new browser test (the workspace as CSV and a database, Backups, Backed up next to the title of the Log, the numbers and picture of a trend, the reminder of next month snoozed). We also ran the reminders, entries, import, stickers, Analytics and tags browser tests in Chromium.

### PR 4: the SQL console (as built)

Its checklist asked the questions on 2026-12-23. The answers were 1a, 2a, 5a, 6b (only on a laptop, and a phone shows the results of saved queries), 8a and 9b. For 3, 4 and 7, the answer was "see how Metabase does it". Thus, the follow-up answers were 10a, 11a, and 12 b and c with saved snippets: the full console has the layout of Metabase, built in Tallybound (Metabase is a server, and it cannot run on a copy that never leaves the device). Two dependencies were approved for it: CodeMirror 6 and sql-formatter. The console is optional in two ways. An install setting keeps it out, and where it is on, its editor loads only when the console opens.

- **Content rules version 26** (`client/src/content.ts`, protocol.md, and the server accepts it): a saved query is a `view` whose page is `/analytics/sql`. Its SQL is in `query` (up to 8,000 characters, and other views keep 2,000), with `vars`, its variables (5a, 12b). To save or change one, a member must have `console:create` (2a). `snippet` is a saved part of SQL, for each member who has the console. Earners have the scope `console:create` (through their `*`), and a custom role has it when it is ticked. The server examines it for snippets. The rule vectors have a custom role with the console that saves a snippet, and a spender and an income-only role that are refused one (211 entries).
- **The tables** (1a, 9b): the console uses the tables of the database export. Amounts are now in whole minor units, with `minor` next to the own currency of each table, and `main_currency` next to `main_amount`. There are two more tables: `currencies` (the minor of each currency) and `changes` (when, who, which type of record, the action, its ID). The database export changes with them. CSV still shows decimals (`asDecimals()` in `client/src/exports.ts`), and entries get `main_currency`.
- **Text** (`client/src/sql.ts`, pure): the module accepts one statement at a time (10a). It binds `{{variables}}` as values, and never pastes them into the SQL. It keeps `[[optional parts]]` only when their variables have values. It puts in `{{snippet: name}}`, with snippets in snippets up to five levels deep. It does not change strings, quoted names and comments.
- **The copy** (`client/src/sqlcopy.ts`, `client/src/sqlrun.ts`): `consoleCopy()` of the engine builds the tables into a database file in memory (14a). The page gives the file to the console's own worker. The worker opens it read-only (the file itself, and `query_only`), lets no other file attach, and runs only the statements that SQLite identifies as reads. The first 2,000 rows show, with the count. Export CSV runs the query again for all rows. Stop ends the worker, and a new worker opens the same bytes (10a). The copy goes when you leave the console or lock Tallybound (8a, `app.letGo()`). The text that you typed stays until you lock Tallybound.
- **Engine:** the engine has `consoleCopy()`, `saveSnippet()` (names are unique) and `deleteSnippet()`. `views()` gives the variables of a saved query, and lets only members with the console change one. `saveView()` keeps the variables.
- **Screens** (`client/src/ui/screens/sqlpage.ts`, and the editor in `console.ts`, which loads when the console opens for the first time):
  - The list of Analytics gets SQL console, for members who have it, where the install has it.
  - The box (CodeMirror: it colors the words of SQLite, completes tables and columns, and ⌘ Enter runs the highlighted part or all). Run or Stop. Format (sql-formatter, which keeps `{{ }}` and `[[ ]]`). Each variable as a box, with its type (text, number, date) next to it. The result. Export CSV, Save as a view, and Save changes.
  - Next to the box: three examples to start from (12a), and the tables with what each one holds and their columns. Each column has its type, what it holds and up to three of its values (asked for after the checklist, as Metabase's data reference, `client/src/sqldocs.ts`, and a click puts the name in).
  - The snippets: a click puts `{{snippet: name}}` in, and New snippet makes one from the highlighted text.
  - A saved query opens as its result, and runs immediately, with the boxes of its variables, Export CSV and "Show the SQL" (11a). A phone and each person without the console see this (6b).
  - Custom roles get a "SQL console" tick.
- **The install setting** `TALLYBOUND_SQL_CONSOLE` (README) is off unless it is `true`, as asked. When it is off, the app does not offer the console or saved queries, and the server refuses the file of the editor (`tallybound.middleware.LeaveOutConsole`). The service worker does not keep the file of the editor in its cache before use, so an install without it still caches. The app keeps the setting for when it is offline. `bin/e2e` sets it to on.
- **Differs from the drawing:**
  - **The layout is as in Metabase** (the follow-ups): the tables and snippets are in a side panel, variables are boxes above the result, and there is Format. The drawing did not show these items.
  - **A saved query shows its SQL** under its result, folded (11a). The drawing did not show it (19a).
- **Found while building:**
  - **SQLite counts `ATTACH` as a read**, so the console also limits attached databases to zero.
  - **A browser can type non-breaking spaces into the editor.** The console reads them as spaces outside strings. If not, SQLite sees `select name` as one word.
  - **The variables of a snippet** get their boxes too.
  - **The app's CSP blocks the `<style>` tag that CodeMirror writes its styles into.** The same text goes into a constructed stylesheet, which the CSP permits, so the CSP did not become less strict. A nonce does not work, because the service worker keeps one copy of the page. A shadow root can also work, but the selection in Firefox does not operate correctly in a shadow root. The browser test makes sure that the styles of the editor apply.
- **Choices made while building** (flagged for review):
  - **Snippets are shared in the workspace,** and each member with the console can add, change or delete them, as in Metabase.
  - **The value of a variable at the time of the save is its default.**
  - **A maker who loses the console can still delete their saved query,** but cannot change it.
  - **sql-formatter adds 8 packages** (for its parser and its command line). The approval knew about this.

**Verified (locally, in capped containers):** we ran the typecheck and lint. We ran 237 unit tests, which include the version 26 rules (saved queries, variables, snippets), one statement, variables and optional parts, snippets, the read-only copy (a delete, an attach and a write refused), and the tables in minor units. We ran the regenerated rule vectors (211 entries). We ran the workspace, accounts, app and push tests of the server (the install setting, and the file of the editor refused without it). We ran 9 engine tests that touch step 6, which include the new test (the tables of the copy in minor units, currencies and changes, each table and column described, the values of a column, snippets, the variables of a saved query). In Chromium, Firefox and WebKit, we ran the new browser test (the styles of the editor applied, a query run, the description and values of a column, an example, a delete and two statements refused, a snippet with a variable, saved for everyone, opened on a phone as its result and SQL). We also ran the exports browser test in Firefox and WebKit.

### PR 5: the command palette (as built)

Its checklist asked the questions on 2026-12-23. The answers were 1a, 2a, 3a, 4a, 5a, 6a and 7a. There is no new content rules version, and there are no new dependencies.

- **Finding** (`client/src/palette.ts`, pure): each word that you type must match the name, by `matchRank()` (exact, then word starts, then the rest, in any script). Or, it must match the words of its type ("budget head", "account"), with a rank that is one lower. The best results are first in each section, and shorter names are first when two are equal. The palette shows up to 5 actions, 8 places and 5 views, with "and 4 more", which shows the remaining items of that section (5a). The matched spans are underlined in the accent, and spans that touch become one span.
- **What it finds** (`client/src/ui/palette.ts`, read from the existing calls of the engine when it opens):
  - Actions that your role may use: Add spend, "Add spend to <head>" for each live budget head, Add refund, Move between budget heads, Add transfer, Paid for someone, Add income, Add account, Add budget head, Plan next month, Invite someone, Export this workspace, Make a new view (a pivot), Lock Tallybound (with an app lock), "Switch to <workspace>", and, while you type, "Search the Log for "…"" (1a, 3a).
  - Places: each screen and Settings page, budget heads (with their group), groups, accounts, members and tags (2a).
  - Views: the Analytics views, the SQL console where you have it, "Trends: <head>", and your saved views and those shared with you.
- **Before you type:** the palette shows your 5 most recent choices that are still there, then Add spend (or Add) and Search the Log (4a). `localStorage` keeps them by ID only (`head:<id>`, `screen:/budget`). A tag is its name, and the typed text is the search, so the palette keeps neither of them.
- **Keys and buttons:** `⌘K` (`Ctrl K`) opens the palette at all places after you unlock Tallybound, also in fields, but not over a sheet or the question of a target (6a). Use `↑` `↓` to select, Enter to run, and Esc to close. An action with a key shows the key. The sidebar has a "Search… ⌘K" row at its top (7a). A phone has a search button next to notifications, which opens the palette full screen, with Cancel.
- **Differs from the drawing:**
  - **"Search the Log for "…""** is the last action, which the drawing did not show.
- **Found while building:**
  - **Esc and then a quick ⌘K closed the new palette:** the dialog's `close` event for the sheet that Esc closed came after the palette opened. Now a `close` does not change an open dialog.
- **Choices made while building** (flagged for review):
  - **"Make a new view" opens a pivot,** because a new view starts from a pivot.
  - **A group opens the Budget,** which has no page for each group.
  - **The palette has no engine call of its own,** but the checklist planned `paletteItems()`. The reason: the budget, accounts, members, tags and saved views that it needs each have an engine call.

**Verified (locally, in capped containers):** we ran the typecheck and lint. We ran 240 unit tests, which include the matching, underlines, limits and recent choices of the palette. In Chromium, Firefox and WebKit, we ran the new browser test (⌘K in a field, "Add spend to Groceries" by Enter with its head selected, an account by ↓ and Enter, ⌘K refused over a sheet, the recent choice first and kept by its ID, the Log searched, and the button of the phone full screen).

## The fourth review

This is an external review of `main` at `6f50292` (2026-12-23). The reviewer read the code. As for the last two reviews, there are three pull requests, one after the other: the corrections, then efficiency, then structure. Snapshots come after them.

### Decisions

| Topic | Decision |
|---|---|
| Sign-in limit (Q1a) | A device can go above the limit for each username only after it shows that it has its key. `/salt` gives a challenge that the device can use one time, and `/signin` accepts the signature of the device key on that challenge. This adds no round trip, because sign-in gets the salt first, as before |
| Alerts' words (Q2b) | The alert keeps the name of the sender, in quotes, but cuts the name at its first punctuation mark. The alert shows the action that the log has from that sender. Until the log has that action, the alert shows general words. A `remind` alert can come only from you. A device shows an alert one time, and keeps its hash for 2 days |
| Occurrence alerts and the cap (Q3b) | An alert for a queued occurrence names its change, and it does not count in the limit of 30 alerts in one hour. If the device cannot send this alert, its occurrence is withdrawn. Thus, the next sync queues the occurrence and the alert again |
| A copy never released (Q4a) | If a copy is on the list 2 hours after its release time, the device withdraws the copy and writes it, as the fallback in protocol.md tells |
| The console's switch (Q5a) | When the switch is off, the app does not show the console, and the server refuses snippets (`not_allowed`). It is not possible to tell the difference between saved queries and other views. Thus, saved queries show no data without the console |
| v1 (Q6a) | v1 stays as it is, and we erase the test instances and start them again. Before there is real data, v1 does not change again, and each change after that is a new version |
| Console schema (Q7a) | One table of tables and columns in `exports.ts`, "console schema 1", in the third pull request |
| The order (Q8a) | The corrections, efficiency and structure, and each pull request merges before the next one. Then snapshots |

### Fixed here (the first pull request)

- **Fix first:**
  - A `/*` that has no end does not make the SQL console hang after this change (A.20).
  - Sign-in gets its device proof (A.13, above).
  - Viewers keep no saved copy, and they cannot upload a snapshot. On the device and on the server, "can write" does not include `export:create` (A.14).
  - The app saves the decimal-comma setting of the column match with the columns. Thus, the next import also reads it (A.1).
  - It is possible again to import a bank file that is 3 cells wide and has 2 filled cells (A.21).
  - protocol.md gives the hash of the derived record IDs as the code has it, with known-answer tests (A.8).
  - JSON exports, the changes in the CSV and the copy for the console read the same records and history as the screens. They include the changes that the device did not send, and they do not include ignored duplicate creates (A.9).
- **Recurring entries and reminders:**
  - If the app did not withdraw a reminder, it tries again (A.22).
  - "Change from now on" keeps "the month's last day" only from the end of a month. In other conditions, content rules version 27 refuses it (A.23).
  - On the server, when a queued occurrence is withdrawn, its alerts are also withdrawn. If the release drops an occurrence, its alerts go too (A.24).
  - The occurrence alerts (A.25, above). A copy that the server did not release (A.18, above).
  - An EMI rule that has an end date does not make two of each reminder after this change (A.26).
  - The app counts the 60 days that it queues in UTC. Thus, devices in different time zones agree (A.19).
- **Money:**
  - The Drafts list counts the changes of a draft as the page of the draft does, and it includes stops (A.2).
  - The leftover picker does not show the items that the rule refuses (A.3).
  - One part of the code calculates where an entry counts after its head stops, and it follows a sequence of stops. The pivot uses this part and its months, as Budget does (A.5, A.11).
  - The app divides the leftover of a stopped head by the largest remainder, and the result is not −1 at any time (A.6). When the app divides a head that has no amount, it does not divide by 0 (A.7).
  - Home's check and the pivot use one main-currency rule, and this rule includes the `amount_main` of version 24 (A.10).
  - The app writes the main-currency amount of version 24 on each write path: a rule changed from now on, a one-off date and a confirmed occurrence (A.12).
- **Sync and import:**
  - The app deletes the joined entry of an import only after its transfer is in the log. If the transfer is refused, the joined entry stays (A.16).
  - If a change is refused as `device_not_current` or `device_seq_gap`, the app tries it one more time after a pull. It does not drop the change (A.17).
- **Security, lower:** The words of alerts (A.15, above). When a saved view is saved again, it drops the members who left (A.27). The limit of 30 alerts in one hour counts only the alerts that the checks accept (A.19). The server refuses snippets when the console is off (C.3.6).

Selections that we made during the build, for review:

- **The challenge comes with `/salt`,** but the checklist had a different request for it.
- **"First punctuation" includes hyphens and apostrophes.** Thus, "Mary-Jane" shows as “Mary”.
- **The app does not try `stale_epoch` again:** a change keeps the epoch and the `seen_seq` that it had when the device wrote it. Thus, a pull cannot correct it.
- **If the transfers of an import do not go, the import stops** after two rounds. Then, Resume can try again.
- **The Drafts list does not include heads that were added for a subsequent month,** as the page of the draft does.

### Efficiency (the fourth review's second pull request)

C.4. We measured the changes where it was possible:

- **A save does not wait for the top-ups (C.4.1).**
  - The sync of a save is complete when the device sent its change.
  - After that, the app does the top-ups of the recurring entries that it queues ahead, and of your own reminders. It does them only if a value that they read changed: the versions of their record types, your role and devices, or the hour.
  - When you open the app, and in other syncs, the app waits for the top-ups as before.
  - `queue/list` gives the IDs, the `seen_seq` and the release time of each queued change, but not its envelope, ciphertext and signature.
  - The app finds queued copies by entity, and it makes the time-zone formatter one time for each zone.
- **The "went over" rows of the Log (C.4.2)** keep the total of the flows of each head for each month, and the app updates these totals entry by entry. Thus, a change makes the app go through the months, not through all the entries. The app calculates the start and the name of each month of a schedule one time. For one head that has 1,000 spends in 3 years, with a last-working-day schedule: 3.0 s before, 0.15 s after, with the same 36 rows.
- **Analytics and the pivot (C.4.3, C.4.4):**
  - The app keeps the account currencies until the next change to accounts or profiles.
  - It reads the heads from the list that it keeps.
  - It does not do the main-currency work when all the heads are in the main currency.
  - It keeps the analytics for each range until there is a change.
  - It finds the owner of each account one time.
  - It selects the rows of a cell by month before it builds them.
- **Caches by type (C.4.5):** Each record type has its own version. Thus, a spend does not erase the data that the app keeps for rules. The app indexes the accounts of members one time for each change to a profile.
- **The rest:**
  - The app calculates the months of the Log one time for each load (C.4.6).
  - It calculates the summary of a rule one time for each Log (C.4.7).
  - It keeps the live entries and the status of a card for Notifications (C.4.8).
  - After a save, it reads only the snippets list. It writes the copy for the console in one transaction, with one statement for each table (C.4.9).
  - `repeating()` looks one month ahead before it looks 400 days ahead (C.4.10).
  - It groups the tables of the pivot one time (C.4.11).
  - It keeps `accounts()` until there is a change (C.4.12).
  - `my_exports` keeps only the latest entry of each workspace, because the app reads only that entry (C.4.13).
  - One query gets the authors of debts. `netDebts` makes no copies. One loop gets the last amounts of the dues that wait. The app keeps `headFlows`. On the server, a query reads only the first entry of each entity. The server finds the members and IDs of the reminders one time for each request (C.4.14).
- **C.4.8 of the last review** (round trips for each change) stays as we selected it then (11a). The only change is the work that C.4.1 moves out of the save.

Selections that we made during the build, for review:

- **The top-ups also compare the hour.** Thus, if there is no other change, a queued copy can stay on the list after its release time. It can wait up to one more hour before the app sees it (the 2 hours of A.18 become up to 3).
- **`my_exports` keeps one entry for each workspace.** Before, it kept the last 400. No code reads the other entries.
- **A save of a rule is complete before the app queues its dates.** The app queues them a short time after, or at the next sync if the app cannot queue them.

### Structure (the fourth review's third pull request)

First come the parts of the code where two copies did not agree. Then come duplicates and dead code, in the sequence of the review's ranking:

- **Who may write what (C.2.1):** The records that a different scope controls are in one table, `DERIVED`, on the device and on the server. For a rule or a due, the scope of any entry that it can make controls it. `transfer:create` controls a statement, `head:update` controls models, and `console:create` controls a snippet. The table goes into `rules-v1.json`, and a test compares the table with that file. The screens use `allows()`, which is the test that the rules use. Before, the screens had a third copy, and it did not have `due`, `snippet` and restore-as-create.
- **Console schema 1 (C.3.1, Q7a):** One table of tables and columns in `exports.ts` has types, currency pairs and words. This table makes the export, the copy for the console, the docs panel of the console and the CSV. The app builds rows by column name, and it refuses a name that is not in the schema. protocol.md names the schema, and a test pins it. After this change, the words for the entries table tell that it holds `moved` copies, not moves between heads.
- **One of each (C.2.4, C.2.6, C.2.7, C.2.9, C.2.10):**
  - Plan keys come from `PLAN`.
  - The app cuts draft names with `clip()`. Thus, it does not divide an emoji at the limit.
  - The "due" of Backups and the reminder use the same `exportReminded()`, and "exported since" is one function.
  - The alphabet of tags, `normTag` and `splitTags` are next to `isTag`. A test makes sure that the rule always accepts a tag that a user types.
  - The app compares values with `wire.same`, not with JSON and its key sequence.
- **Refusal words (C.3.5):** All content types, workspace settings and content codes have words. A test reads `content.ts` to find them and examines their words.
- **What a rule posts (A.4):** `ruleEntry`, `onceFor` and `ruleLoan` are in `repeat.ts`, and the engine and the content rules use them. After this change, the copy of the loan check in the engine makes sure that the account is a loan, as the rules do. The keys of the EMI rule and "every 1 to 999" also have their names in one place only.
- **Duplicates and dead code:**
  - `Workspace.record()` gives the record of the workspace itself, and there is no `monthDayOf` (C.1.5, C.1.7).
  - `Touched` has a `kind` (C.1.8).
  - `loadKeyed()` does "load when the key changes" for five screens (C.1.6, part).
  - A custom role in the "seen by" of a view shows its name, not its ID.
  - `likelyDuplicate` moved into its test. The `text()` and `focus()` of the console editor, which the code did not use, are removed. `matchRank` moved into `palette.ts`, which is pure.
  - We corrected out-of-date comments (C.1.22, C.1.23).
  - The sign-in limiter of the server uses the counter of `rate_limit`, and `append` decodes each change body or control body one time less (C.1.24).

We did not do these items, on 2026-12-24, because they are refactors and we found no copies that did not agree on that day: C.1.1 (budget math into `months.ts`), C.1.2 (one split rule), C.1.3 (one save path for the entry sheet), C.1.4 (date arithmetic), C.1.9 (alert loops), C.1.10 to C.1.14, C.1.16 to C.1.21, C.1.25, C.2.3, C.2.5, C.2.8 (beyond the schema), C.2.11, C.2.12, C.3.2 to C.3.4, C.3.6, and the remaining part of C.1.6.

Selections that we made during the build, for review:

- **Console schema 1 lets you add a new column** without a new number. If you change the name of a column, remove it, or change its type, that is schema 2.
- **The JSON comparisons of the screens stay** (the variables of a view, the schedule of a loan, the names of an import). Some of their values are not wire values, for example a decimal rate. Thus, `wire.same` cannot encode them.
- **For the "due" of Backups, the workspace must have data for a backup after this change,** as for the reminder. An empty workspace is not due.
- **New words** for the 12 types, 8 settings and 16 codes that had no words. For example, "Its recurring entry was gone by then" and "It didn't match its recurring entry".

## Step 7: snapshots

A new device, and the device of a viewer at each open, starts from a saved copy of the workspace. Thus, it does not replay all the changes. The questions were in two rounds on 2026-12-23, and the checklist of PR 1 was on 2026-12-24. There are two pull requests. The first makes, examines and uses snapshots. The second adds the section in Backups, and Check this workspace.

### Decisions

| Topic | Decision |
|---|---|
| When | The device of each earner or spender, one time each week (1c, 12b) and immediately after the key is rotated (11b). It makes the snapshot at the end of a sync that had no problem, in the background (Q2a) |
| What | The full workspace file, with the key of each epoch (3a) |
| Who starts from one | A new device, and the device of a viewer at each open, if the latest snapshot removes 500 changes or more from the replay (4a) |
| Checking | First against the control entries only, then the signature, the hash and the control entries in the file (5a). The server adds a filter to the log read, `?kind=control` (Q1a) |
| Too big | More than 200 MB: the device does not upload it, records it in Status, and tries again after 7 days (Q3a) |
| A wrong one | The device replays the log. Status shows which snapshot and the cause, and all earners get an alert immediately (Q4b) |
| Checking a workspace | "Check this workspace" in Backups, and the devices of earners one time each month. If there is a difference, all earners get an alert (6b, 13b). In PR 2 |
| Timing | A test measures the first sync from a snapshot, and the time must be less than 15 s. The test prints the time of the full replay, without a limit (8a, Q5a) |
| Versions | There is no change to the content rules. The Snapshots section of protocol.md tells when, who and how (Q6a) |
| Screens | "Downloading a saved copy" on a new device (PR 1). The Saved copy section of Backups, the check, a difference, and a message to all earners (PR 2). No Reminders switch, and the alert is always on (2026-12-24). The mock-ups of these screens are from 2026-12-23, and the owner agreed to them as they were. They are in `design/mockups/index.html` since 2026-12-25 ("Agreed in step 7: snapshots"), without the switch |

### PR 1: making, checking and using snapshots (as built)

- **Server:** `GET …/log?kind=control` gives only the control entries, with the same paging and the keys of the caller. The details of the latest snapshot include `made_at`, which is the time when the server received it.
- **`client/src/snapshot.ts`:** It seals the snapshot (with secretstream, in pieces of 64 KiB, and the first piece names the workspace, the `seq` and the epoch). It also signs the snapshot and does these checks:
  - The control entries and the state at `seq`.
  - The maker: a current device, with a member who is active and can write, and an epoch that the log has.
  - The hash and the signature on the bytes as they came.
  - The opened file: its `seq`, its control entries and its keys.
- **Making:** After each sync that had no problem, the device of a member who can write makes a snapshot in the background. It does this only if the log has more than 500 changes. It makes one snapshot at a time. It makes one only if it made its last snapshot 7 or more days before, or if the epoch changed. The table of the device records when and with which epoch. A device that started from a snapshot counts that snapshot as its last. Thus, it does not upload one immediately.
- **Using:** An empty copy (`appliedSeq` 0) gets the latest snapshot, but not if the list of the account shows that the log has less than 500 changes. The device examines the snapshot, downloads it and shows how much it downloaded, examines it again, opens it in memory and examines it one more time. Then it keeps the snapshot: in the private file system for a saved copy, and in memory for the copy of a viewer. The device applies the log from the `seq` of the snapshot.
- **Falling back:** The device records a problem in its `snapshot_notes`, and shows it in the Status details of the workspace. After the replay, all the other earners get an alert, if the device knows who they are. The device tries again until the alert goes, one time for each snapshot.
- **Screens:** The notice "Downloading a saved copy of Home: 3.2 of 8.4 MB" while the snapshot comes. The notification to earners, "Home's saved copy didn't check out", which opens Backups. The lines in Status.
- **Tests:**
  - Unit tests: sealing, a changed piece, a cut, an added part and other details. The maker as a viewer, a revoked device, a member who left, and an unknown epoch. The incorrect signer and a changed file. The `seq`, the control entries and the keys of the file.
  - Engine tests: A device makes a snapshot after 500 changes, and a new device uses it, gets the changes after it, and does not upload one. The device of a viewer uses one when it opens, but not when the viewer was away from a time before the snapshot. A changed piece and changed control entries from the device of a member: the device replays the log and shows it in Status. Then the other earner gets one alert and opens it. After the key is rotated, a snapshot with the new key. "verify this workspace" does not use a snapshot at any time.
  - The timing test.
  - A browser test for the download line.
- **Timing:** With one CPU and 3,000 entries: 0.1 s from a snapshot, and 3.0 s to replay the log.

Selections that we made during the build, for review:

- **A device makes no snapshot before the log holds 500 changes,** because devices do not use a smaller snapshot (4a). Then a new device makes its first snapshot immediately, and one each week after that.
- **If a viewer last opened a device before the `seq` of the snapshot, that device replays the log.** Thus, its notifications also count the events while it was away.
- **The alert for earners goes to all earners, but not to the earner whose device found the problem.** That device records it in Status. The alert names the device of the maker only by its member (“Partner”'s device), as all alerts put names in quotes.
- **The text of the worker for a sealed alert when no tab is open** is general after this change ("There's news from one of your workspaces"). This is because a snapshot alert is not a payment, and your own reminders are also not payments.
- **On a new device, "Changes that didn't count" does not include its refused changes from before the snapshot.** They were on that list on the devices that made them.
- **The "Saved copy checks" switch** (in the mock-ups for PR 2) is not built. The device of a different member cannot read your Reminders settings. Thus, it cannot stop an alert that it sends to you. How to keep the switch is a topic for PR 2.

### PR 2: Backups' saved copy, and Check this workspace (as built)

- **Backups, Saved copy** (7a, and 2a and 3a of round 2): It shows the latest snapshot on the server (when the server received it, and which member's device made it). It shows where the copy on this device started ("Started from the one of 12 Dec", or "Built from the log"). For earners and spenders, it also shows the last check and Check this workspace. All members see it.
- **Checking** (6a): This device syncs to the head. Then it replays the full log into a second copy in memory, and it shows "Checking Home: 1,240 of 3,000 changes replayed" and Stop. It compares the two copies with a hash of each table, read in sequence. The tables are the control entries, the changes and their verdicts, the records, the fields and the device sequences. The keys are not included, because each copy opens its keys when necessary. It also downloads the latest snapshot, examines it as a new device does, updates it to the same `seq` and compares it.
- **A difference** (13a and 13b, and 4a of round 2): If a copy is different, the copy that the device built again replaces it. If a snapshot is different, this device immediately replaces it with a snapshot that it uploads from the log. Thus, new devices do not start from the different snapshot. The app shows each of the two at the top of all screens until you select Dismiss. The notice gives the name of the member of the device that made the snapshot. The app also keeps it in the Status details, and tells all the other earners (`snapshot`, with an `action` that ends in `:differed`). If a copy that the device built from the log is different, the device has no person to tell.
- **Once a month** (6b): The device of an earner examines each workspace that has more than 500 changes, in the background after a sync. No person has to start the check. The first check is one month after the device got its copy.
- **Tests:**
  - Engine tests: Two copies that agree. A copy that started from a snapshot with one changed amount in it, which all the checks accept before use. The device builds the copy again and replaces the snapshot. It shows the difference until you select Dismiss, records it in Status and tells the other earner. The monthly check.
  - Tests of the words.
  - A browser test of the section in Backups and of a check.

Selections that we made during the build, for review:

- **If a snapshot is different, the device that does the check replaces it immediately** with its own snapshot, which it uploads from the copy that it built again.
- **The monthly check starts one month after the device got its copy.** It does not run immediately after the first sync, because that sync replayed or examined the copy before.
- **The notice has Dismiss next to Backups.** The mock-up of round 2 had only Backups.
- **There is no notice on other screens during a check:** the remaining parts of the app continue to operate, and Backups shows how much of the check is complete.
- **There is no "Saved copy checks" switch** (the owner, 2026-12-24): the alert is always on. The alert does not occur frequently, and it tells about tampering or a broken device. A switch to stop it was not possible without a change to the content rules.


## Verifiable builds

The topic on 2026-12-24 was: is it possible to see the deployed version, and to verify the build? The owner selected four parts, in three PRs. These are the version that runs and signed provenance (PR 1), and reproducible images (PR 2). The last part comes after a design note: the service worker examines the app's files at each update.

### Decisions

| Topic | Decision |
|---|---|
| Who sees what is running | A signed-in device: `/api/v1/status`. `/api/v1/health` stays public and gives only ok |
| The image's digest | A container cannot know its own digest. Thus, the endpoint reports the commit, and gives the commands to find the digest and to examine it |
| Deployments | The database keeps each version that the server runs, with the time when the server first started on it. There is also the time when this server started, and its uptime |
| Provenance | Each pushed image, and the index of the tag for the two architectures, gets a signed build-provenance attestation (from GitHub, with Sigstore). Each image also gets an SBOM attestation (SPDX, made by Syft) |
| Reproducible images | Base images pinned by digest, and a tool opens PRs for updates. `SOURCE_DATE_EPOCH` and rewritten timestamps. CI builds two times and compares. In PR 2 |
| The app's files | A release publishes their hash, and the service worker compares each update with it. After a design note |

### PR 1: what the server runs, and signed provenance (as built)

- **The build's facts:** The release gives the version, the commit, the time of the commit, the image and the repository as build arguments. A small stage of the Dockerfile writes them to `/app/build.json`. The runtime image also has them as OCI labels, at the end, thus a new commit changes only those labels. A build from a checkout shows `"dev"`.
- **The server** (`server/tallybound/about.py`):
  - It reads the build file.
  - It records when it started (`serve()` sets `TALLYBOUND_STARTED`, which the child process of Litestream and the workers inherit).
  - It records each new version when it starts, in `ServerVersion` (migration `accounts/0002`).
  - It calculates the hash of the app's files one time.
  - It reads the last migration of each part.
- **`/api/v1/status`:** It is only for a signed-in, registered device, and it gives 401 to other requests. It gives the build, the name and commands of the image, `started` and `uptime_s`, the last 20 deployments, `client_sha256` and the migrations.
- **The release** (`.github/workflows/release.yml`): The image for each architecture gets a provenance attestation, and an SBOM that `anchore/sbom-action` makes and the release attests. The index of the joined tag gets its own provenance attestation. Thus, `gh attestation verify oci://…:1.4.0` works on the tag. The release pushes all of them to the registry, next to the image. New permissions: `id-token`, `attestations` and `artifact-metadata`, all `write`.
- **Defaults chosen:**
  - The last 20 deployments.
  - Only the migrations of the parts of Tallybound.
  - The build time is the time of the commit. Thus, the second builds of PR 2 are the same.
  - The image name has no `v` from the tag, because the release gives the image a tag without it.
- **Not run before merging:** The release workflow runs only on a tag. We compared its steps with the inputs of each action, and we parsed them. We built the image locally with the arguments of the release and ran it. It recorded its version when it started.
- **Tests:**
  - Server tests: the server refuses a signed-out device and a revoked device. The fields and commands of a release. A local build. Each version one time. `serve()` records the version. The hash of the files.
  - A browser test in all three browsers, through the real server.

### PR 2: reproducible images (as built)

- **Pinned:**
  - All base images in the Dockerfile, and Valkey in `compose.yaml`, by digest.
  - Before this PR, Dependabot opened a PR for image updates each week. After this PR, it also opens PRs for digest changes.
- **Timestamps:**
  - The release builds with `SOURCE_DATE_EPOCH` (the time of the commit) and the `rewrite-timestamp` of BuildKit.
  - Python writes its bytecode in the hash-checked form (`SOURCE_DATE_EPOCH` is set for `uv sync`). Thus, the bytecode contains no times.
  - In PR 3, CI found two versions of the `.pyc` of one dependency (the `multipart` of aiohttp).
    - The cause: `marshal` writes a constant as a back-reference only when its reference count is more than one. This count changes with the modules that the process that compiles loaded before. uv compiles in parallel workers, thus the result changes from one run to the next.
    - The correction: after this change, one process compiles the bytecode after `uv sync` (`python -m compileall`, which goes in the sequence of the paths), with `PYTHONHASHSEED=0`.
    - We did this three times on the full venv. The result was the same each time, and the same as when we compile only that file. The time is approximately 3 s.
- **The release** does not use the provenance and SBOM of BuildKit. They are not signed. Also, they put each image in an index of its own, thus a second build cannot have the same digest as the pushed image. The signed attestations of PR 1 replace them.
- **`bin/reproduce`:**
  - It builds only the files of the commit (`git archive`), with the arguments of the release.
  - It prints the digests of the manifest and of the config.
  - With `--compare` on a tag, it fetches the digests of the release for that platform and compares them, the config first. The config identifies layers by their uncompressed contents. Thus, the compression of a different BuildKit does not count as a difference.
  - It must have a builder that writes OCI images (`docker buildx create --use`). The default Docker builder on a Mac cannot do this, thus it runs in CI.
- **CI's `reproducible` job:** It runs `bin/reproduce` two times, the second time with no cache. It fails if the digests are different. Then `.github/scripts/compare_images.py` prints the config fields and the files that are different, layer by layer.

### PR 3: the app checks each update (as built)

The decisions on the design note (the owner, 2026-12-24): the list is on GitHub Pages (1a). A warning has "Use it anyway" and "Not now" (2a). If the check is not possible, Reload works as usual (3a). Each device has a switch, and the build sets the address of the list (4c). The result shows in Settings › About (5a). The owner told us to build it, as a warning and not a lock (6a).

- **One hash stands for a version:** `sw.js`. The service worker of each build names the SHA-256 of each file that it gives to the app ("/" is the page). If a file does not agree with its hash, the service worker refuses it with a 502, at install and at first use, and the install stops. A release build (`STRICT`) also refuses the files that it has no hash for. The test build accepts them, for the gallery and the iPhone tests. Thus, the published `sw_sha256` includes all the files that the app runs, and the device examines one file.
  - This is a change from the design note, which had a hash for each file of a waiting version. The result is the same, but it gives more safety, because the service worker also refuses a file that changes subsequently.
- **The check** (`client/src/appcheck.ts`, `ui/updates.ts`):
  - The version that runs fetches the script of the waiting worker, not from the cache, and calculates its hash.
  - It fetches the list without cookies or a referrer, with a total of 10 seconds.
  - It finds the hash in the list. The result is a release with its version, not a release, could not check, or off.
  - It keeps the results for each version id, the last 5 (the worker gives a response to "version"). Thus, Settings can show how the app examined the version that runs.
  - It examines the first install when that install runs.
- **Screens:**
  - The notice: "Checking it…", then a release, could not check, or the warning.
  - Settings › About: "This version", the "Check updates" switch, and the day of the last warning.
  - If the build has no list: "Not checked: this build has no list of releases", and no switch.
- **The list's address:** `TALLYBOUND_RELEASE_LIST` at build time (a Docker build argument). Its default is the Pages address of the project. "off" removes the check. The test build gets `releases.example.test`, and the browser tests give the responses for that address. The build writes the address to `dist/release-list.txt`, and the server adds its origin to the `connect-src` of the CSP, with https only.
- **The release** (`release.yml`):
  - The build for each architecture calculates the hash of the app's files in the image that it pushed (`python3 -m tallybound.treehash`).
  - A new `list` job makes sure that the two hashes agree. It adds the release to `releases.json` on the `gh-pages` branch, writes its entry to `releases/<version>.json`, and attests that file.
  - `/api/v1/status` also reports `sw_sha256`.
- **Before the first release:** GitHub Pages must serve the `gh-pages` branch. This is a repository setting. The first tag makes the branch. Thus, until the first release, the branch and the list do not exist. The owner wants us to get approval before the first tag, and before we publish the list.
- **Tests:**
  - Unit: the hash, the lookup, the states of the check, and how the app fetches the list.
  - Server: `sw_sha256`, and the origin of the list for the CSP.
  - Browser, all three: this version as a release, as not a release, and as could not check. The switch. The CSP. The states and the buttons of the notice.
  - Chromium only: the worker refuses a changed file. A browser test cannot simulate a real update, because the browser itself fetches the script of the worker.

## The landing page, brought up to date (as built)

The landing page got its approval in step 1, when the app had sign-up and almost no other function. On 2026-12-24, the owner wanted a page with more parts, and with information about the app as it is at that time.

- **Kept as approved:** the headline, the sample sheet, the last line about who owns the server, and the switch that removes the page.
- **Added:**
  - "What it does": six cards, one for each task that persons come to do (plan the month, log it, share it with the household, accounts, see where it went, reminders). Each card has the icon of its screen.
  - "Yours, and only yours": the three points from the first page, and three more ("No reset that opens your data", "Take it all with you", "Check what's running").
  - Two more links at the end: "Start your money diary" (only when sign-ups are open) and "I already have an account". Their names are different from the names of the links at the top, thus each name is different from all the other names.
- **The lede** also tells about a budget that you share with the persons that you live with.
- **Choices made:** the words, which features come first, and the groups. All the claims agree with the CHANGELOG. "Check what's running" uses the update check (#72), thus this change merges after it.
- **The mock-up page** (`design/mockups/index.html`) continues to show the landing page of step 1. For the screens that we built, the gallery and the app show the correct form.

## Comments, docs and copy

On 2026-12-24, an inspection of the code comments and the product copy found these problems:
- There were almost no doc comments. In Python, 161 of the 248 functions that are not in tests had no docstring. In TypeScript, approximately 1,100 of the 1,700 functions in the app had no comment.
- The comments were correct, but they were too short to be clear.
- The copy was short, but it had contractions, "-ing" forms and the passive voice.

### Decisions

These are the decisions of the owner (2026-12-24):
1. **Comments:** Tallybound has many comments.
2. **Contractions:** friendly copy (empty states, celebrations) can have contractions. Instructions and errors do not have contractions.
3. **Boilerplate:** these items do not have a doc comment:
   - Migrations and code that a tool writes.
   - Django `Meta`, `__str__` and the app config.
   - Settings constants.
   - Callbacks that have no name, for example handlers in templates.
   - Test cases.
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
  - The technical nouns and technical verbs of Tallybound (rules 1.5 and 1.12).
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
  - Function declarations, methods, constructors and accessors.
  - Functions that a `const`, a class field, or a member of an object in a `const` holds.
  - The check does not examine callbacks that have no name.
  - For a function with overloads, the doc comment of the first overload is the doc comment of the function.
- **`bin/docs`** runs the two checks. `--list` shows each problem. With `--strict`, the exit status is 1 if there is a problem.
- **CI:** a `docs` job runs `bin/docs --list`. It shows the totals in the summary of the run. It does not stop the build until PR 7.
- **The first totals** (main 39eae4e and this PR). These include the test helpers.
  - Python: 293 functions. 191 have no doc comment, and 90 do not have all the fields.
  - TypeScript: 2,148 functions. 2,134 have no doc comment.
- **Tests:** 5 server tests and 7 client tests for the checks, for each rule and each exception. The code of the checks agrees with the checks.

## The code style guides (as built)

The owner's rule: the code follows PEP 8 and the Django coding style for Python, and the Google TypeScript style guide for TypeScript, with Oxlint. There are no exceptions. Ruff uses the 18 rule groups that `server/pyproject.toml` selects. STYLE.md, "Code style", gives the rules.

### Decisions

- **The length of a line:** 88 characters in Python code and 79 in comments and docstrings, from the Django guide. PEP 8 lets other style guides replace its limits. In TypeScript, 80 characters, from gts.
- **The TypeScript formatter:** oxfmt, with the settings of gts. oxfmt does not change the text in Lit templates (`embeddedLanguageFormatting: off`), because a change in its spaces can show on the screen.
- **`any` and type assertions:** the owner selected to type the UI and to remove all type assertions that make a type narrower, in this PR. Data that comes from sources other than the code is read with the checked readers in `client/src/check.ts`.
- **`unicorn/require-post-message-target-origin`:** a BroadcastChannel has no target origin. The owner selected a disable comment, with this cause, on each of its 6 calls. The rule stays on for all other code.
- **Imports for side effects:** the Google guide lets you use `import './x';`. The 3 modules that the app imports in this form are in the `allow` list of `import/no-unassigned-import`.
- **The default export of `playwright.config.ts`:** Playwright reads its settings from the default export. A disable comment in the file gives this cause.

### As built

- **Python:** `server/pyproject.toml` selects E, W, F, I, B, UP, S, SIM, C4, PIE, RET, PERF, DTZ, DJ, RUF, ERA, BLE and PTH. `ruff format` formats the code. Each model has a `__str__` that shows only IDs, numbers and status. The indexes and constraints in `Meta` are tuples. `makemigrations --check` finds no changes.
- **TypeScript:**
  - `client/.oxlintrc.json`: the correctness and suspicious categories, the rules of the Google guide, and type-aware rules (`oxlint-tsgolint`).
  - `client/.oxfmtrc.json`: the settings of gts.
  - `client/tools/check_names.ts`: the case of names, and no private fields (`#name`). Oxlint does not have these rules.
  - The names of files use snake_case. Exports are named.
- **The checked readers:** `str`, `num`, `bool`, `bytes`, `rec`, `listOf`, `opt`, `nullable` and `elementOf`. `readers.definedOnly` is a helper, not a reader: it removes the keys whose values are undefined. `opt` reads undefined and null as missing, as `??` does.
- **The engine and the UI:** The result of `tallybound.call` has the type of the result of the engine method. The engine methods give their types, not `Json`, and the UI uses these types (`Result<K>`).
- **Problems that the work found:**
  - The test build for the phone did not build after the update check, because 2 tests used Node modules.
  - The copies of the browser tests for the phone found their imports and titles by text between the symbols ".
  - The common field handlers of the sheets did not accept a `<select>`.
- **Editors:** `.vscode/extensions.json`, `.vscode/settings.json` and `.editorconfig`.
- **`bin/lint`** (and CI): `ruff check`, `ruff format --check`, Oxlint, `oxfmt --check` and the name check.

## The new name: Tallybound (as built)

On 2026-12-26, the owner changed the name of the app from ironbank to Tallybound.

- **Changed:** each "ironbank" in the repository became "tallybound", each "IRONBANK" became "TALLYBOUND" and each "Ironbank" became "Tallybound". These items have the new name:
  - The app, the docs and the headers of the requests.
  - The settings, the Python package `server/tallybound/` and `client/src/tallybound.ts`.
  - The names of the Docker images and volumes.
  - The labels of the signatures, for example `tallybound/change/v1`. The test vectors in `spec/vectors/` were made again.
- **The name has a capital T** ("Tallybound") where persons read it: the app, the docs and the user guide. The names in the code (the Python package, the labels, the volumes and the addresses) stay in lowercase.
- **Not changed:**
  - The contexts of the key derivation: `ib_auth_`, `ib_unlck`, `ib_recov`, `ib_copy_` and `ib_home_`.
  - The names of the custom elements, for example `ib-app` and `ib-icon`.
  - `init_prompt.md` and the notes in `tool_spec/`. They do not contain the name.
- **The repository:** the owner also changed the name of the GitHub repository to `tallybound`. A second PR changed the links to the repository, to GitHub Pages (`https://akshaybhalotia.github.io/tallybound/`) and to the image (`ghcr.io/akshaybhalotia/tallybound`). The previous address of the user guide does not open now. GitHub sends the other previous links to the new repository.
- **Data:** no copy of the app is in use. Thus the labels and the names changed with no migration. On a computer that ran the stack before, the volume `ironbank_data` stays until you remove it.

## The logo (as built)

On 2026-12-26, the owner chose the logo: the "sealed ledger", with the wax red seal on a cream disc. The owner asked for the logo in all the places where it is necessary. design.md, "The logo", gives the rules.

- **Where it shows:**
  - The wordmark of the screens for sign-in, sign-up, unlock and loading (`<ib-logo>`), in the colors of the accent.
  - The icons for the Home Screen and the install, and the icon of the browser tab.
  - The icon of the notifications.
  - The logo and the icon of the user guide, and the top of the README.
  - The gallery, in its own section.
- **Choices made:**
  - The icons that cannot change with the accent use marigold.
  - The tab icon is a simple shape of the mark, because the full seal is only a dot at 16 px.
  - The signed-in screens have no wordmark at this time, thus they have no logo. A change to their layout needs a mock-up first.
  - The logo has no image for link previews, because the app is private to each household.
- **Not changed:** the image of the GitHub repository for social media. It is a setting of the repository, not a file.

