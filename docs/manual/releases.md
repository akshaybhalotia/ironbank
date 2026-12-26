# Releases

This page gives the work around a release: the checks before it, the steps of the release, and the checks after it. [RELEASING.md](../../RELEASING.md) gives the procedure and the steps of the workflow. This page gives links to its steps, and adds the checks that RELEASING.md and CI do not do.

## Before a release

### Prepare a release

**Goal:** make sure that `main` is complete for a release, and select the version.

**Before you start:** maintainer access to the repository, and a checkout of the last `main`: `git switch main && git pull --ff-only`.

**Steps:**
1. If this is the first release, do the items in [Before the first release](#before-the-first-release).
2. Make sure that CI passed on the last commit of `main`: `gh run list -b main -w CI -L 1`.
3. Make sure that the jobs `docs` and `reproducible` passed in that run. The branch ruleset does not make them necessary ([`todo.md`](../../todo.md), "CI").
4. Make sure that no pull request that must go into the release is open: `gh pr list`.
5. Do the checks in [The checks that CI does not do](#the-checks-that-ci-does-not-do).
6. Read the "Unreleased" section of [`CHANGELOG.md`](../../CHANGELOG.md). Make sure that it has a line for each change that users can see.
7. If a server owner must do a step for this release, make sure that the step is the first line of the entry.
8. Select the version ([RELEASING.md, "Choose the version"](../../RELEASING.md#choose-the-version)). Use [Select the version](#select-the-version).

**Result:** CI passed, the checks by hand passed, the CHANGELOG is complete, and you have a version number.

**If it fails:** if a check fails, correct the cause in a pull request. Then start again at step 2.

### The checks that CI does not do

[TESTING.md, "What CI runs"](../../TESTING.md#what-ci-runs) gives the jobs of CI. Do these checks too:

| Check | When | How |
| --- | --- | --- |
| The tests on a real iPhone | The release has changes to the service worker, notifications, storage or passkeys | [TESTING.md, "Tests on a real iPhone"](../../TESTING.md#tests-on-a-real-iphone): `bin/device tests` and `bin/device browser` |
| The checks by hand on a phone | Same as above | [TESTING.md, "Checks by hand on a phone"](../../TESTING.md#checks-by-hand-on-a-phone) |
| The time of Argon2id | The release changes the Argon2id settings (`KDF` in `client/src/engine.ts`, `MIN_OPSLIMIT` and `MIN_MEMLIMIT` in `server/accounts/views.py`) | `bin/device check argon`, and [TESTING.md, "Argon2id on slower devices"](../../TESTING.md#argon2id-on-slower-devices) |
| The migrations | Each release | `bin/run python3 manage.py makemigrations --check --dry-run` must tell that there are no changes |
| The rules version | The release changes the content rules | `git grep -n 'RULES_VERSION = ' -- client/src/content.ts server/tallybound/settings.py` must show the same number for `RULES_VERSION` and `MAX_RULES_VERSION` |
| `MIN_RULES_VERSION` | Earlier apps must not write changes again | Read [Changes to data and formats, "The content rules"](data-changes.md#the-content-rules) |
| The docs of a change to `compose.yaml`, the settings or the release workflow | The release has such a change | README "Settings", DEPLOYING.md and RELEASING.md tell about it ([Work on the docs, "Which docs to change"](docs-work.md#which-docs-to-change)) |

### Select the version

Use [RELEASING.md, "Choose the version"](../../RELEASING.md#choose-the-version). These questions help you find the version:

| Question | If yes |
| --- | --- |
| Must a server owner do a step to update? | Major |
| Does the release change the wire format, the encryption or the content rules, and earlier devices cannot read the new data? | Major |
| Is a setting not compatible with the earlier settings? | Major |
| Does the release add a new function, and earlier devices and new devices operate together? | Minor |
| Does the release only correct bugs? | Patch |

The version must be higher than all earlier versions, because the workflow moves `:latest` to each new release. After the first deployment, also obey [RELEASING.md, "After the first deployment"](../../RELEASING.md#after-the-first-deployment).

### Before the first release

Do these items one time, before the first tag:
1. Do the steps in [RELEASING.md, "Before the first release"](../../RELEASING.md#before-the-first-release).
2. Do the open items in [protocol.md, "To verify during the build"](../../protocol.md#to-verify-during-the-build):
   - The time of Argon2id on a real Android phone (also in [protocol.md, "Also agreed"](../../protocol.md#also-agreed)).
   - The size of a push payload in Chrome, Firefox and Safari.
   - The private file system in real Safari, on a Mac and on an iPhone.
3. Read [`todo.md`](../../todo.md). Make sure that each item that v1 must have is not in it.
4. Read the status note in [README, "About The Project"](../../README.md#about-the-project). Change it to tell the condition of the release.

## Make the release

**Goal:** publish the images and the entry in the list of releases for a new version.

**Before you start:** [Prepare a release](#prepare-a-release) is complete. You can make signed tags (`git tag -s`).

**Steps:**
1. Write the CHANGELOG in a pull request, and merge it ([RELEASING.md, "Make a release"](../../RELEASING.md#make-a-release), step 2).
2. Wait for CI on `main`: `gh run watch "$(gh run list -b main -w CI -L 1 --json databaseId --jq '.[0].databaseId')"`.
3. Tag that commit, and push the tag (step 3 of RELEASING.md).
4. Monitor the release workflow (step 4 of RELEASING.md).
5. Do the checks in [After a release](#after-a-release).
6. Make the GitHub release with the CHANGELOG entry as its notes (step 6 of RELEASING.md).
7. If this is the first release, make the image public ([RELEASING.md, "Before the first release"](../../RELEASING.md#before-the-first-release), step 3). GitHub Pages is on already.

**Result:** the workflow `Release` passed its three jobs: `build`, `publish` and `list` ([RELEASING.md, "What the workflow does"](../../RELEASING.md#what-the-workflow-does)).

**If it fails:** do the step for your problem in [RELEASING.md, "If a step fails"](../../RELEASING.md#if-a-step-fails).

## After a release

**Goal:** make sure that the published release is correct, and that a server and a device accept it.

**Before you start:** the workflow `Release` passed. You have a test machine with Docker, and a device that has the earlier release open.

**Steps:**
1. Do the checks in [RELEASING.md, "Check the release"](../../RELEASING.md#check-the-release).
2. On the test machine, download `compose.yaml` from the tag: `curl -fsSLO https://raw.githubusercontent.com/akshaybhalotia/tallybound/v<version>/compose.yaml`.
3. Set `TALLYBOUND_VERSION=<version>` in `.env`. Then start it: `docker compose up -d`.
4. Do the checks in [DEPLOYING.md, "Check that it works"](../../DEPLOYING.md#check-that-it-works).
5. Sign in. Then open `/api/v1/status` in the same browser.
6. On the device, wait until the app tells you about the new version. Then read the text of the update.
7. Open the About part of Settings on the device. Read how the app did a check of this version.
8. Monitor the workflow `Pages`, which starts when the release workflow stops: `gh run watch "$(gh run list -w Pages -L 1 --json databaseId --jq '.[0].databaseId')"`.
9. Open `https://akshaybhalotia.github.io/tallybound/`. Make sure that the version menu has `v<version> (newest)`, and that the root page goes to `v<version>/`.
10. Deploy the release to the servers that you run ([DEPLOYING.md, "Update to a new release"](../../DEPLOYING.md#update-to-a-new-release)).

**Result:**
- `gh attestation verify` passes, and `bin/reproduce --compare` tells "Same image." or "Same contents.".
- `releases.json` has an entry with `version` `v<version>`.
- The workflow `Pages` passed. The site has the folder `v<version>/`, and the version line of its pages names `v<version>`.
- `/api/v1/status` shows `version` `v<version>`, the commit of the tag, and the `image` of the release.
- The device tells you that the update is a published release, with its version.

**If it fails:**
- **The device tells that the update is not a published release:** the `list` job failed, or the workflow `Pages` did not publish the new list. See [RELEASING.md, "If a step fails"](../../RELEASING.md#if-a-step-fails). To publish the site again, run `gh workflow run pages.yml`.
- **The device tells that it could not do the check:** the device cannot get `releases.json`. Open the list in a browser. If it does not open, make sure that GitHub Pages is on with the source "GitHub Actions": `gh api repos/akshaybhalotia/tallybound/pages --jq .build_type` must show `workflow`.
- **The site has no folder for the new tag:** the workflow `Pages` failed, or it did not start. Read its log. Then run `gh workflow run pages.yml` ([Work on the docs, "The user guide on GitHub Pages"](docs-work.md#the-user-guide-on-github-pages)).
- **`bin/reproduce --compare` tells "Different contents.":** the release is not reproducible. Find the cause with [Dependencies and images, "Reproducible builds"](dependencies.md#reproducible-builds). Then release a patch.
- **The test server does not start:** see [Operate a server, "A database that does not start"](operations.md#a-database-that-does-not-start). If the release has the bug, see [Leaks, vulnerabilities and attacks, "A bad release"](security-response.md#a-bad-release).
