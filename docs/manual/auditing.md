# Examine the crypto, the protocol and a release

This page gives procedures to examine Tallybound with no help from its authors. Each procedure tells where the code is, which commands find it, and what to compare it with. The contract is [protocol.md](../../protocol.md). The threat model is in [protocol.md, "Threat model"](../../protocol.md#threat-model).

- [The crypto](#the-crypto)
- [The protocol](#the-protocol)
- [The trust boundaries](#the-trust-boundaries)
- [A release image](#a-release-image)
- [The dependencies](#the-dependencies)

Run the commands from the root of a checkout of the commit or the tag that you examine.

## The crypto

**Goal:** make sure that the code uses only libsodium for the protocol, with the primitives, labels and limits that protocol.md gives.

**Before you start:** a checkout, and [protocol.md, "Building blocks"](../../protocol.md#building-blocks), ["Byte layouts"](../../protocol.md#byte-layouts) and ["Formats only devices read"](../../protocol.md#formats-only-devices-read).

Where the primitives are:

| Side | File | What it does |
| --- | --- | --- |
| Device | [`client/src/wire.ts`](../../client/src/wire.ts) | Canonical CBOR, signatures, hashes, the key derivation, Argon2id, the recovery key and the labels of the signed bytes |
| Device | [`client/src/formats.ts`](../../client/src/formats.ts) | The boxes that only devices read (`aeadBox`), the sealed boxes, and `random` (`randombytes_buf`) |
| Device | [`client/src/snapshot.ts`](../../client/src/snapshot.ts) | The encrypted stream of a snapshot (`crypto_secretstream_xchacha20poly1305_*`) |
| Device | [`client/src/workspace.ts`](../../client/src/workspace.ts), [`client/src/engine.ts`](../../client/src/engine.ts) | The calls to the functions above, for changes, keys and accounts |
| Device | [`client/src/ui/pin.ts`](../../client/src/ui/pin.ts), [`client/src/integrity.ts`](../../client/src/integrity.ts) | WebCrypto only: the hash of the PIN of the app lock (PBKDF2), the passkey check of the app lock, and the SHA-256 of the app files. These are not part of the protocol |
| Server | [`server/tallybound/wire.py`](../../server/tallybound/wire.py) | PyNaCl (libsodium): canonical CBOR, signatures, hashes, the key derivation and Argon2id. The server signs and encrypts no data of persons |
| Server | [`server/push/vapid.py`](../../server/push/vapid.py), `pywebpush` | The VAPID key and the Web Push encryption around the sealed notification |

**Steps:**
1. List the libsodium functions that the app uses: `git grep -ohE "crypto_[a-z0-9_]+" -- client/src | sort | uniq -c`.
2. Compare each function with the table in [protocol.md, "Building blocks"](../../protocol.md#building-blocks).
3. List the other crypto of the app: `git grep -n "crypto\.subtle\|getRandomValues" -- client/src`.
4. List the crypto imports of the server: `git grep -n "^from nacl\|^import nacl\|^from cryptography" -- server`.
5. List the domain labels: `git grep -nE 'tallybound/[a-z${}-]+/v1' -- client/src server`.
6. Compare each label with [protocol.md, "Byte layouts"](../../protocol.md#byte-layouts) and ["Formats only devices read"](../../protocol.md#formats-only-devices-read).
7. List the contexts of the key derivation: `git grep -n "ib_auth_\|ib_unlck\|ib_recov" -- client/src server/tallybound`.
8. Find the Argon2id limits of the device: `KDF` and `KDF_MAX` in `client/src/engine.ts`.
9. Find the Argon2id minimums of the server: `MIN_OPSLIMIT` and `MIN_MEMLIMIT` in `server/accounts/views.py`.
10. Find each AEAD encryption: `git grep -n "xchacha20poly1305_ietf_encrypt\|aeadBox(" -- client/src`.
11. In `aeadBox`, make sure that the default nonce is `random(24)`. Make sure that only tests give a nonce to it or to its wrappers.

**Result:**
- Each function in step 1 is in the table of protocol.md, or it is a part of one (for example `crypto_scalarmult_base` for a public key).
- The labels are the same on the two sides, and protocol.md lists each one. `alert/v1` and `snapshot-file/v1` are only in the app, because the server does not open these items. The app makes the two `umk-by-…/v1` labels from one template in `formats.ts`.
- The device refuses Argon2id settings below 256 MiB and 3 passes, and above 1 GiB and 10 passes. The server refuses settings below 256 MiB and 3 passes when an account sets its password (`_kdf` in `server/accounts/views.py`, error code `weak_kdf`). These values agree with [protocol.md, "The password, split in two"](../../protocol.md#the-password-split-in-two).
- Each nonce comes from `randombytes_buf`. No code makes its own cipher, hash or signature ([CONTRIBUTING.md, "Code Styleguide"](../../CONTRIBUTING.md#code-styleguide)).

**If it fails:** a function, a label or a limit that protocol.md does not give is a problem to report. Report it as [Leaks, vulnerabilities and attacks, "A vulnerability report"](security-response.md#a-vulnerability-report) tells.

## The protocol

**Goal:** make sure that the server and the devices make the same bytes and give the same verdicts. Also make sure that devices find a server that lies.

**Before you start:** a computer that can run the tests ([Prepare a computer](setup.md#the-first-set-up)).

The test vectors in `spec/vectors/` are the contract between the server and the app:

| File | Made by | Tested by |
| --- | --- | --- |
| `spec/vectors/wire-v1.json`: canonical CBOR, keys, signatures, hashes and the formats that only devices read | [`server/tools/make_vectors.py`](../../server/tools/make_vectors.py) | [`server/tallybound/tests/test_wire.py`](../../server/tallybound/tests/test_wire.py), [`client/test/wire.test.ts`](../../client/test/wire.test.ts), [`client/test/formats.test.ts`](../../client/test/formats.test.ts) |
| `spec/vectors/rules-v1.json`: logs, with the verdict and the code for each entry | [`server/tools/make_rule_vectors.py`](../../server/tools/make_rule_vectors.py) | [`server/workspaces/test_rule_vectors.py`](../../server/workspaces/test_rule_vectors.py), [`client/test/rules.test.ts`](../../client/test/rules.test.ts) |

**Steps:**
1. Run the vector tests of the server: `bin/test tallybound.tests.test_wire workspaces.test_rule_vectors`.
2. Run the vector tests of the app: `bin/npm node --test test/wire.test.ts test/formats.test.ts test/rules.test.ts`.
3. Make the wire vectors again: `bin/run python3 -m tools.make_vectors`.
4. Make the rule vectors again: `bin/run python3 -m tools.make_rule_vectors`.
5. Show the differences: `git diff --stat spec/vectors`. Then examine each difference.
6. Put back the committed vectors: `git checkout -- spec/vectors`.
7. Run the tests with a server that lies, and the other engine tests: `bin/e2e --project=chromium`. The engine tests run before the browser tests ([TESTING.md, "End-to-end tests"](../../TESTING.md#end-to-end-tests)).
8. Read the names of the tests in [`client/test/lying_server.test.ts`](../../client/test/lying_server.test.ts). Compare them with [protocol.md, "Detecting tampering by the server"](../../protocol.md#detecting-tampering-by-the-server).
9. Compare [`client/src/rules.ts`](../../client/src/rules.ts) with [`server/workspaces/projection.py`](../../server/workspaces/projection.py), function by function: `applyControl` with `apply_control`, `checkChange` with `check_change`, and `evaluate` with `evaluate`.

**Result:**
- The tests pass on the two sides.
- In `wire-v1.json`, only the sealed box changes, because a sealed box is always random. The tests open it. Each other difference is a problem to report.
- The lying-server tests pass. Each line of the table in protocol.md that has "Yes" has a test.
- The checks in `rules.ts` and in `projection.py` occur in the same order, and they give the same codes. The header of `rules.ts` tells that it does the same checks in the same order. The content rules are only on the device, in [`client/src/content.ts`](../../client/src/content.ts).

**If it fails:** if a vector test fails, do not make the vectors again to correct it ([Changes to data and formats, "The wire format"](data-changes.md#the-wire-format)). The failure shows that one side does not agree with the contract.

## The trust boundaries

**Goal:** find what the server reads and enforces, what each device examines, and what the browser enforces.

**Before you start:** [protocol.md, "What the server admin can still see and do"](../../protocol.md#what-the-server-admin-can-still-see-and-do) and ["Limits we document instead of fixing"](../../protocol.md#limits-we-document-instead-of-fixing).

| Boundary | Where | What to examine |
| --- | --- | --- |
| The data that the server reads | [`server/workspaces/log.py`](../../server/workspaces/log.py) (`incoming`, `append`, `_check_rules_version`) and [`server/workspaces/projection.py`](../../server/workspaces/projection.py) | The server reads the control entries and the fields of each envelope ([protocol.md, "Data changes"](../../protocol.md#data-changes)). It cannot read a payload |
| What the server enforces | `projection.py` (`apply_control`, `check_change`), and `MIN_RULES_VERSION` and `MAX_RULES_VERSION` in [`server/tallybound/settings.py`](../../server/tallybound/settings.py) | Membership, roles, scopes, device certificates and the rules version |
| What each device examines | [`client/src/workspace.ts`](../../client/src/workspace.ts), [`client/src/rules.ts`](../../client/src/rules.ts), [`client/src/content.ts`](../../client/src/content.ts) | Each signature, each key commitment, the control rules and the content rules, from `create` on. A device does not trust the verdict of the server |
| Data from sources other than the code | [`client/src/check.ts`](../../client/src/check.ts) | The app reads JSON from the server, rows from SQLite and messages from other tabs only through the checked readers ([STYLE.md, "Data that the compiler cannot see"](../../STYLE.md#data-that-the-compiler-cannot-see)) |
| The content security policy | `SECURE_CSP` in `settings.py` | Only `'self'` and `'wasm-unsafe-eval'` for scripts. `connect-src` adds only the origin of the list of releases |
| The user guide at `/docs/` | `DOCS_CSP` and `docs_headers` in `settings.py`, `SendFiles` in `middleware.py`, and the `docs` stage of `Dockerfile` | The CSP starts with `sandbox allow-scripts`, with no `allow-same-origin`. Thus the guide has an origin of its own. Its scripts cannot read the storage of the app, and its requests send no session cookie. The service worker of the app does not answer for `/docs/` |
| Cookies and sessions | `settings.py`, "sign-in" part | `SESSION_COOKIE_HTTPONLY`, `SESSION_COOKIE_SAMESITE = "Lax"`, `SESSION_COOKIE_SECURE` and `CSRF_COOKIE_SECURE` with `https://`, and the age of a session ([protocol.md, "Sessions and sensitive actions"](../../protocol.md#sessions-and-sensitive-actions)) |
| Middleware | `MIDDLEWARE` in `settings.py`, and [`server/tallybound/middleware.py`](../../server/tallybound/middleware.py) | `RevokedDevice` ends the session of a revoked device. `RenewSession` extends a session. `LeaveOutConsole` does not send the SQL console when it is off. `SendFiles` sends the files of the app and of the user guide |
| Rate limits | `rate_limit` and `too_many` in [`server/tallybound/http.py`](../../server/tallybound/http.py) | Find each limit with `git grep -n "rate_limit(\|too_many(" -- server`. The counters are in the cache (Valkey). The address of the client comes from `X-Forwarded-For`, only from `TALLYBOUND_TRUSTED_PROXIES` |
| The service worker | [`client/src/sw.ts`](../../client/src/sw.ts) | It refuses each file whose hash is not in `HASHES`. It does not touch `/api/`. It holds no keys, and it shows built-in text for a notification |
| The check of updates | [`client/src/appcheck.ts`](../../client/src/appcheck.ts) | The version that runs finds the hash of the new service worker in `releases.json` ([README, "Checking the app's updates"](../../README.md#checking-the-apps-updates)) |
| The site of GitHub Pages | [`.github/workflows/pages.yml`](../../.github/workflows/pages.yml) and [`.github/scripts/build_pages.py`](../../.github/scripts/build_pages.py) | The same site holds the user guide and `releases.json`. Only the `deploy` job can publish, and only from `main` or after the release workflow. The packages of the guide build in a container, and their output goes only into the folder of its version. `build_pages.py` copies `releases.json` and `releases/` from the `gh-pages` branch. The attestation of each entry ([A release image](#a-release-image), step 5) does not come from Pages |

**Steps:**
1. For each row of the table, read the code that the row names.
2. Make sure that the code does what the last column tells.
3. Compare the data that the server reads with the "Can see" list in protocol.md.
4. Read the response headers of a server that operates: `curl -fsS -D - -o /dev/null https://<server>/`. Then read the headers of the guide: `curl -fsS -D - -o /dev/null https://<server>/docs/`.
5. Find the items that devices trust from the server in protocol.md, "Limits we document instead of fixing" (items 8 and 9). Make sure that the code trusts no other item.

**Result:** the server reads only the items that protocol.md lists. The headers include `Content-Security-Policy` with `wasm-unsafe-eval`, and HSTS for an `https://` address. The `Content-Security-Policy` of `/docs/` starts with `sandbox allow-scripts`.

**If it fails:** report each difference as a problem ([Leaks, vulnerabilities and attacks, "A vulnerability report"](security-response.md#a-vulnerability-report)).

## A release image

**Goal:** make sure that a published image came from the tagged commit, and that a server sends the app of that image.

**Before you start:** the GitHub CLI (`gh`), Docker with a buildx builder that writes OCI images (`docker buildx create --use`), and a sign-in to `dhi.io`.

**Steps:**
1. Make sure of the attestations of the image: `gh attestation verify oci://ghcr.io/akshaybhalotia/tallybound:<version> --repo akshaybhalotia/tallybound`.
2. Get the SBOM of the image: `gh attestation verify oci://ghcr.io/akshaybhalotia/tallybound:<version> --repo akshaybhalotia/tallybound --predicate-type https://spdx.dev/Document/v2.3 --format json`. The type comes from the `spdxVersion` field of the SBOM. Syft writes SPDX 2.3. If Syft writes a different version, change the end of the type to agree with it.
3. Build the image again from the tag: `git checkout v<version> && bin/reproduce --compare` ([README, "What the server runs"](../../README.md#what-the-server-runs)).
4. Get the entry of the release: `curl -fsSLO https://akshaybhalotia.github.io/tallybound/releases/v<version>.json`.
5. Make sure of the attestation of the entry: `gh attestation verify v<version>.json --repo akshaybhalotia/tallybound`.
6. Calculate the hashes of the app in the image:
   ```sh
   docker run --rm --entrypoint python3 ghcr.io/akshaybhalotia/tallybound:<version> -m tallybound.treehash /client/dist
   ```
7. Compare `client_sha256` and `sw_sha256` with the entry, and with `/api/v1/status` of a server that runs the release.
8. Calculate the hash of the service worker that a server sends: `curl -fsS https://<server>/sw.js | sha256sum`.

The image also has the user guide in `/docs-site/dist/`. The reproducible build covers it, thus step 3 also examines the guide. The hashes of step 6 do not include the guide.

[`server/tallybound/treehash.py`](../../server/tallybound/treehash.py) tells how the server calculates the two hashes. [RELEASING.md, "Check the release"](../../RELEASING.md#check-the-release) gives the checks of the maintainer.

**Result:**
- The attestations pass for the repository and the workflow `.github/workflows/release.yml`.
- `bin/reproduce --compare` tells "Same image." or "Same contents.".
- The hashes from the image, from the entry, from `/api/v1/status` and from `sw.js` are the same.

**If it fails:**
- **`bin/reproduce` tells "Different contents.":** the image is not the build of the tag. Keep the two `image.tar` files. `.github/scripts/compare_images.py` shows the files that are different.
- **The hash of `sw.js` is not the hash of the release:** the server sends a changed app (protocol.md, T3). See [Leaks, vulnerabilities and attacks, "An attacked server"](security-response.md#an-attacked-server).

## The dependencies

**Goal:** list each dependency that goes into the runtime image, and make sure that each one is pinned and has no known advisory.

**Before you start:** a computer that can run `bin/lint`.

| Dependency | Where it is pinned | In the runtime image |
| --- | --- | --- |
| Python packages: `dependencies` in [`server/pyproject.toml`](../../server/pyproject.toml) | `server/uv.lock` (`uv sync --locked --no-dev` in the `Dockerfile`) | Yes |
| Python checks: the `dev` group in `server/pyproject.toml` | `server/uv.lock` | No |
| npm packages: `dependencies` in [`client/package.json`](../../client/package.json) | `client/package-lock.json` (`npm ci --ignore-scripts` in the `Dockerfile`) | Yes, as the built app files |
| npm tools: `devDependencies` in `client/package.json` | `client/package-lock.json` | No. But `esbuild` builds the app files |
| The build of the user guide: `dependencies` in [`docs-site/package.json`](../../docs-site/package.json) (Astro and Starlight. Starlight includes Pagefind) | `docs-site/package-lock.json` (`npm ci --ignore-scripts` in the `docs` stage of the `Dockerfile`) | Only the built pages, in `/docs-site/dist/`. They run in the sandbox of `/docs/` |
| Base images in the `Dockerfile` | A digest (`@sha256:`) on each `FROM` line | The `runtime` stage, and the files that it copies |
| Valkey in `compose.yaml` | A digest | A different container |
| `bin/npm` | The tag `dhi.io/node:26-dev`, with no digest | No |
| GitHub Actions in `.github/workflows/` | A major version tag, for example `actions/checkout@v7` | No. They build and sign the release |

**Steps:**
1. List the runtime packages of the server: read `dependencies` in `server/pyproject.toml`. Each line has a comment that tells its use.
2. List the runtime packages of the app: `python3 -c "import json; print(json.load(open('client/package.json'))['dependencies'])"`.
3. List the image digests: `grep -n "@sha256" Dockerfile compose.yaml`.
4. Run the audits: `bin/lint`. It runs `uv audit --locked` and `npm audit --audit-level=low` ([TESTING.md, "Lint"](../../TESTING.md#lint)). For the packages of the guide, also run `DIR=docs-site bin/npm audit --audit-level=low`.
5. Read the SBOM of a release image ([A release image](#a-release-image), step 2) for the packages of the base image.

**Result:** each runtime package is in a lockfile, each base image has a digest, and `bin/lint` passes.

**If it fails:** see [Leaks, vulnerabilities and attacks, "An advisory for a dependency"](security-response.md#an-advisory-for-a-dependency) and [Dependencies and images](dependencies.md).
