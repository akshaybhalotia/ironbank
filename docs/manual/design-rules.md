# The rules that a change must keep

This page lists the design rules of tallybound. A change that breaks one of these rules is not correct, also if all the tests pass. Each rule gives the cause in one line and a link to the doc that gives the full decision. Use this page when you plan a change and when you examine one ([Examine a pull request](code-review.md)).

- [Privacy and trust](#privacy-and-trust)
- [Crypto](#crypto)
- [The log and the rules](#the-log-and-the-rules)
- [Data and formats over time](#data-and-formats-over-time)
- [The app on the device](#the-app-on-the-device)
- [The server and the image](#the-server-and-the-image)
- [Code and text](#code-and-text)

## Privacy and trust

1. **The server never gets content or keys.** Amounts, names, notes, currencies and balances are encrypted on the device. The server reads only the envelope of a change and the control entries. Do not add a server field, a log message or a response that holds content. [protocol.md, "What the server admin can still see and do"](../../protocol.md#what-the-server-admin-can-still-see-and-do) lists the metadata that the server can see. A change that adds to that list must also change that list.
2. **Devices do not trust the server about who is who** (D1). Each device examines each control entry from `create` on. A member, a device or a key that the server adds without a valid signature has no effect. [protocol.md, "D1"](../../protocol.md#d1-an-admin-who-edits-the-database-cannot-read-a-workspace).
3. **The server cannot read content, thus it does not examine content.** Only devices apply the content rules (rule 4). Do not move a content rule to the server. [protocol.md, "Validity"](../../protocol.md#validity-the-same-answer-on-every-device).
4. **Sensitive actions must have the password or a passkey in the last 5 minutes** (D6). The server enforces this (`REAUTH_WINDOW_SECONDS` in `server/tallybound/settings.py`, `SENSITIVE_CONTROL` in `server/workspaces/log.py`). The app asks for it first. A new sensitive action must have the two parts. [protocol.md, "D6"](../../protocol.md#d6-sensitive-actions-need-the-password-or-a-passkey-again).
5. **Push messages hold no text.** A notification from the server holds only its type. A sealed notification from a device holds what occurred, and the device of the recipient writes the words. The service worker holds no keys. [protocol.md, "Push notifications"](../../protocol.md#push-notifications).
6. **HTTPS is necessary, except on `localhost`.** The server refuses to start with an `http://` address that is not local (`server/tallybound/settings.py`). [README.md, "Serving over HTTPS"](../../README.md#serving-over-https).
7. **The threat model sets the limits.** Read [protocol.md, "Threat model"](../../protocol.md#threat-model) and [SECURITY.md](../../SECURITY.md) before a change to keys, sessions, devices or the served code. Do not claim a protection that the threat model does not give.

## Crypto

1. **Use libsodium only,** through `client/src/wire.ts` in the app and PyNaCl in `server/tallybound/wire.py`. The app lock uses WebCrypto (`client/src/ui/pin.ts`). Never write crypto code of your own ([CONTRIBUTING.md, "Code Styleguide"](../../CONTRIBUTING.md#code-styleguide)). [protocol.md, "Building blocks"](../../protocol.md#building-blocks) lists each primitive.
2. **Each signature and each MAC starts with a domain label** that has a version, for example `tallybound/change/v1`. A new purpose gets a new label. A new format for the same purpose gets a new version of its label.
3. **Each box has a label with a version in its associated data.** Thus a box for one purpose never opens as a box for a different purpose. [protocol.md, "Formats only devices read"](../../protocol.md#formats-only-devices-read).
4. **Nonces are random,** 24 bytes for XChaCha20.
5. **Signed bytes stay as they came.** The code examines a signature on the bytes that it received. It never decodes and encodes them again first.
6. **Structured data is canonical CBOR** with no floats. Amounts are integers in the smallest unit of the currency.
7. **The Argon2id minimum is the same on the two sides.** A device refuses settings below the minimum. [protocol.md, "The password, split in two"](../../protocol.md#the-password-split-in-two) and [RELEASING.md, "After the first deployment"](../../RELEASING.md#after-the-first-deployment).

## The log and the rules

1. **One log, in one order, for each workspace.** The server gives each entry its `seq`. All checks of validity use only the entries before a change. They never use a clock or local data. `client_time` is only for the history screen. [protocol.md, "The workspace log"](../../protocol.md#the-workspace-log).
2. **The server and each device give the same verdict.** `client/src/rules.ts` is a port of `server/workspaces/projection.py`. The two files do the same checks in the same order, and they give the same error codes. A change to one file must have the same change in the other file and in `spec/vectors/rules-v1.json`.
3. **The vectors are the contract.** The server tests and the app tests read the same files in `spec/vectors/`. A change to a vector file is a protocol change. Generate the vectors again only for a protocol change, never to correct a test that fails. [protocol.md, "Formats only devices read"](../../protocol.md#formats-only-devices-read) and [Changes to data and formats](data-changes.md).
4. **A change to the content rules gets a new rules version.** `RULES_VERSION` in `client/src/content.ts` and `MAX_RULES_VERSION` in `server/tallybound/settings.py` change together. A change keeps the verdict of its own rules version on all devices. Thus the new rule applies only to changes that have the new version. [protocol.md, "Validity"](../../protocol.md#validity-the-same-answer-on-every-device) ("Rules versions").
5. **The text of protocol.md changes with the rules.** Each rules version has its paragraph in [protocol.md, "Validity"](../../protocol.md#validity-the-same-answer-on-every-device).
6. **Derived IDs are deterministic.** Recurring occurrences, copies in a personal workspace, statements and the heads of drafts have IDs that each device calculates the same. Thus two copies of one record are one record. [protocol.md, "Byte layouts"](../../protocol.md#byte-layouts).
7. **A `create` for a record that exists has no effect.** Recurring entries and copies use this. To bring back a deleted record, use `restore`.

## Data and formats over time

1. **Changes to data go only forward.** A server model changes with a Django migration. The server applies the migrations when it starts. [DEPLOYING.md, "Go back to an older release"](../../DEPLOYING.md#go-back-to-an-older-release).
2. **A schema on the device grows only at its end.** `DEVICE_SCHEMA` and `WORKSPACE_SCHEMA` in `client/src/storage.ts` are lists of steps. Add a step at the end. Never change or remove a step that a release had.
3. **After the first deployment, each change keeps the data of persons.** [RELEASING.md, "After the first deployment"](../../RELEASING.md#after-the-first-deployment) gives the rules, and [RELEASING.md, "Choose the version"](../../RELEASING.md#choose-the-version) tells when a change must have a major version.
4. **The tables of the console are a contract.** Saved queries run on them. You can add a column. A new name, a removed column or a changed type is schema 2. `SCHEMA` and `SCHEMA_VERSION` are in `client/src/exports.ts`.

## The app on the device

1. **Read data from outside the code with the checked readers** of `client/src/check.ts`. Do not use a type assertion. [STYLE.md, "Data that the compiler cannot see"](../../STYLE.md#data-that-the-compiler-cannot-see).
2. **The page has no keys.** The engine runs in the database worker. A page can use only the methods in `CALLS` (`client/src/worker.ts`).
3. **One tab has the lock.** Only the worker of the tab that has the Web Lock writes to the databases and talks to the server. [protocol.md, "The device's own storage"](../../protocol.md#the-devices-own-storage).
4. **Spends and refunds work offline.** The other forms must have a connection, and the screen tells this. A change waits in the outbox until the device sends it.
5. **The calculations have no side effects.** The modules that calculate months, loans, shares and other values get plain values. Keep them so. Then the unit tests can run them in Node.
6. **The service worker never touches `/api/`.** It refuses each file that does not agree with the hash of its version (`client/src/sw.ts`).
7. **The CSP stays strict.** Scripts come only from the server, plus `wasm-unsafe-eval` for WebAssembly. There are no inline styles and no `data:` URLs. `client/e2e/gallery.spec.ts` examines this. The CSP is `SECURE_CSP` in `server/tallybound/settings.py`.
8. **The design system holds all colors and fonts.** Use the tokens and the components of [design.md](../../design.md).

## The server and the image

1. **The image of a release has no shell and no package manager,** and it runs as user 65532 (`Dockerfile`, stage `runtime`). Thus a command in the image uses Python, not a shell.
2. **Each base image has a fixed digest,** and the same commit builds the same image. [Dependencies and images, "Reproducible builds"](dependencies.md#reproducible-builds).
3. **Builds and tests run in containers.** A developer installs only Docker on the host. The only exception is the test on a real iPhone ([TESTING.md, "Overview"](../../TESTING.md#overview)).
4. **Use few dependencies.** Use Django, the standard library and the browser first ([CONTRIBUTING.md, "Code Styleguide"](../../CONTRIBUTING.md#code-styleguide), [architecture.md](../../architecture.md)).
5. **Valkey holds no data that you must keep.** The backup includes only the SQLite file (`compose.yaml`, service `redis`).
6. **Each setting of a server owner has a safe default.** The server reads it from the environment in `server/tallybound/settings.py`, and the README lists it ([README.md, "Settings"](../../README.md#settings)).

## Code and text

1. **The code follows the style guides,** and `bin/lint` finds no problems. Do not turn off a rule ([STYLE.md, "Code style"](../../STYLE.md#code-style)).
2. **Each function that STYLE.md names has a doc comment,** and `bin/docs --strict` passes ([STYLE.md, "Doc comments"](../../STYLE.md#doc-comments)).
3. **All text follows STE,** with the exceptions in STYLE.md ([STYLE.md, "Simplified Technical English"](../../STYLE.md#simplified-technical-english)).
4. **The owner approves a change to approved copy,** and the tests that find that text change in the same pull request ([STYLE.md, "Product copy"](../../STYLE.md#product-copy)).
5. **The repository is public.** Use roles and placeholders. Do not write names of persons, host names, private addresses or secrets ([AGENTS.md, "Public repository"](../../AGENTS.md#public-repository)). A model's `__str__` shows only IDs, numbers and status ([STYLE.md, "Python: PEP 8 and the Django guide"](../../STYLE.md#python-pep-8-and-the-django-guide)).
