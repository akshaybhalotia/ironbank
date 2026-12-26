# Leaks, vulnerabilities and attacks

This page is for maintainers and server owners. It tells what to do when a secret leaks, when a person reports a vulnerability, or when a dependency has an advisory. It also tells what to do for a lost device, a server that a person attacked, and a bad release. [SECURITY.md](../../SECURITY.md) tells reporters how to send a report. [protocol.md, "Threat model"](../../protocol.md#threat-model) tells what Tallybound protects.

- [A leaked secret](#a-leaked-secret)
- [A vulnerability report](#a-vulnerability-report)
- [An advisory for a dependency](#an-advisory-for-a-dependency)
- [A lost device](#a-lost-device)
- [An attacked server](#an-attacked-server)
- [A bad release](#a-bad-release)

## A leaked secret

The project and each server have these secrets:

| Secret | Where it is | Who uses it | What to do |
| --- | --- | --- | --- |
| `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` | Secrets of the repository for Actions, and for Dependabot | CI, the release workflow, the Security workflow and Dependabot, to get images from `dhi.io` | [A token of the repository](#a-token-of-the-repository) |
| `GITHUB_TOKEN` | Each run of a workflow gets a new one | The release workflow, to push images and the list of releases | [The token of a workflow run](#the-token-of-a-workflow-run) |
| `DJANGO_SECRET_KEY`, `VAPID_PRIVATE_KEY`, `salt_key` | `.env`, or the `secrets` folder in the data folder of a server | One server | [A key of a server](#a-key-of-a-server) |
| A secret in a commit | The history of the repository | Each person who has a clone or a fork | [A secret in a commit](#a-secret-in-a-commit) |

### A token of the repository

**Goal:** replace a Docker Hub token that leaked, and stop the leaked token.

**Before you start:** access to the Docker Hub account of the token, admin access to the repository, and the GitHub CLI (`gh`) with a sign-in.

**Steps:**
1. In Docker Hub, make a new personal access token with read access only.
2. Set the new token for Actions: `gh secret set DOCKERHUB_TOKEN --repo akshaybhalotia/tallybound`. Paste the token when `gh` asks.
3. Set the new token for Dependabot: `gh secret set DOCKERHUB_TOKEN --app dependabot --repo akshaybhalotia/tallybound`. `.github/dependabot.yml` uses it.
4. If the username changed, set `DOCKERHUB_USERNAME` in the same two locations.
5. In Docker Hub, delete the token that leaked.
6. Start the Security workflow, which pulls from `dhi.io`: `gh workflow run Security --repo akshaybhalotia/tallybound`.
7. Tell each developer who used the leaked token in `docker login dhi.io` to sign in again with a new token.

**Result:** `gh secret list` and `gh secret list --app dependabot` show a new date for the token. The `audit` job of the Security run passes the sign-in step.

**If it fails:**
- **The sign-in step fails with an error about the credentials:** the secret has a different value from the token. Do step 2 again.
- **Dependabot cannot get the images:** do step 3 again. Dependabot does not read the secrets of Actions.

### The token of a workflow run

**Goal:** limit the effect of a `GITHUB_TOKEN` that a log or an artifact showed.

**Before you start:** the ID of the workflow run.

GitHub makes a new `GITHUB_TOKEN` for each job, and the token stops at the end of the job. CI and the Security workflow have only `contents: read`. The release workflow can also write packages, attestations and the `gh-pages` branch. In the workflow `Pages`, only the `deploy` job can publish to GitHub Pages (`pages: write` and `id-token: write`). Its `build` job has only `contents: read`.

**Steps:**
1. If the run did not stop, cancel it: `gh run cancel <run id>`.
2. If it was a release run, examine the package versions of the image on GitHub, and the commits on `gh-pages`. If it was a run of `Pages`, open the site, and examine `releases.json` and the version menu.
3. Find the step that showed the token, and correct it in a pull request.

**Result:** the run stopped, and the package and `gh-pages` have only the items of the release. The site of GitHub Pages has only the guide and the list of releases.

**If it fails:** if the site of GitHub Pages is not correct, publish it again from `main`: `gh workflow run pages.yml`. If you find an image or a commit that the workflow did not make, do the steps in [A bad release](#a-bad-release). Then report it as in [A vulnerability report](#a-vulnerability-report).

### A key of a server

**Goal:** replace a key of a server that leaked.

**Before you start:** a shell on the server, and a message for the persons who use the server.

These are the effects of a new key ([`server/tallybound/instance_secrets.py`](../../server/tallybound/instance_secrets.py), [`server/push/vapid.py`](../../server/push/vapid.py)):
- **`DJANGO_SECRET_KEY`** (`django_secret_key`): all persons are signed out, and they sign in again. Each device keeps its data.
- **`VAPID_PRIVATE_KEY`** (`vapid_private.pem`): the push subscriptions do not operate. Each person turns notifications off and then on again, on each device.
- **`salt_key`:** persons see no change. With the leaked key, a person can find which usernames are not on the server.

**Steps:**
1. If `.env` sets the key, remove its line from `.env`. The server then makes a new key in the `secrets` folder.
2. If the key is in the `secrets` folder, remove its file. The image has no shell, thus use Python:
   ```sh
   docker compose run --rm --no-deps web \
     python3 -c "import pathlib; pathlib.Path('/data/secrets/<file name>').unlink()"
   ```
3. Start `web` and `worker` again, because each process keeps the key in memory: `docker compose restart web worker`.
4. Keep a copy of the new `secrets` folder ([Operate a server, "Keep a copy of the secrets folder"](operations.md#keep-a-copy-of-the-secrets-folder)).
5. Tell the persons the effects in the list above.

**Result:** the `secrets` folder has a new file with a new date. After a new `django_secret_key`, the app asks each person to sign in.

**If it fails:** if the persons stay signed in after a new `django_secret_key`, a process did not start again. Run `docker compose up -d --force-recreate`.

### A secret in a commit

**Goal:** make a secret that a person committed of no use, and keep the scan of the history clean.

**Before you start:** the commit and the type of the secret.

The repository is public. When a person pushes a commit, clones, forks and caches can get it. Thus, a change to the history does not remove the secret from the copies. Replace the secret first.

**Steps:**
1. Replace the secret as its row in the table above tells. Stop the leaked value at its provider.
2. Remove the secret from the files in a pull request.
3. Run the scan of the history on your checkout, as CI does:
   ```sh
   docker run --rm -v "$PWD":/repo -w /repo ghcr.io/gitleaks/gitleaks:v8.30.1 git --no-banner --redact --config .gitleaks.toml .
   ```
4. If the scan finds the leaked value in the history, add the commit to a new `[[allowlists]]` entry in `.gitleaks.toml`, with `commits = ["<sha>"]`.
5. Write in its `description` that the secret was replaced and on which date.

**Result:** the scan finds no leaks, and the `secrets` jobs of CI and of the Security workflow pass.

**If it fails:**
- **The scan finds the same value in a different commit:** add that commit too.
- **The scan finds test keys in a new file:** `.gitleaks.toml` lets only `spec/vectors/` have example keys, because they come from fixed, public test inputs. Put example keys in that folder, or make them from public inputs in the test. Do not add a secret to an allowlist.

## A vulnerability report

**Goal:** get a report to a published correction and a published advisory, with no public details before the correction.

**Before you start:** admin access to the repository, and a computer that can run all the tests ([Prepare a computer](setup.md#the-first-set-up)).

[SECURITY.md](../../SECURITY.md#reporting-a-vulnerability) gives the two channels: a private report on GitHub, and an email.

**Steps:**
1. If the report came through GitHub, open it in the Security tab, in Advisories.
2. If the report came by email, make a draft advisory in the Security tab (Advisories, then New draft security advisory).
3. Tell the reporter that you received the report.
4. Do the steps of the report on the last release and on `main`.
5. Compare the problem with [protocol.md, "Threat model"](../../protocol.md#threat-model) and ["Limits we document instead of fixing"](../../protocol.md#limits-we-document-instead-of-fixing).
6. If the problem is a limit that protocol.md gives, tell the reporter, with the link. Then close the advisory.
7. Set the severity, the package and the versions that the problem affects. Only the last release gets corrections ([SECURITY.md](../../SECURITY.md#supported-versions)).
8. Make a temporary private fork from the advisory page, or with `gh api -X POST repos/akshaybhalotia/tallybound/security-advisories/<ghsa id>/forks`.
9. Correct the problem in the fork, with a test that shows the problem. Add a line in the "Unreleased" section of `CHANGELOG.md`.
10. Run all the tests on your computer, because Actions does not run in a temporary private fork: `bin/test`, `bin/npm test`, `bin/e2e`, `bin/lint` and `bin/docs --strict`.
11. Merge the pull request of the fork from the advisory page. Then wait for CI on `main`.
12. Make a patch release immediately ([Releases](releases.md#make-the-release)).
13. Set the patched version in the advisory. Then publish it from the advisory page, or with `gh api -X PATCH repos/akshaybhalotia/tallybound/security-advisories/<ghsa id> -f state=published`.
14. Add a link to the advisory in the notes of the GitHub release. Then tell the reporter.

**Result:** the advisory is public, with the patched version. The release has the correction, and the CHANGELOG entry names it.

**If it fails:**
- **The correction changes the wire format or the rules:** the release must be compatible. If not, it must be a major version ([RELEASING.md, "Choose the version"](../../RELEASING.md#choose-the-version)).
- **A different person published the details first:** release the correction immediately, and publish the advisory at the same time.
- **The problem is in a dependency, not in tallybound:** see [An advisory for a dependency](#an-advisory-for-a-dependency). Tell the reporter to report it to that project.

## An advisory for a dependency

**Goal:** remove a package version that has a known advisory.

**Before you start:** a computer that can run `bin/lint` ([Prepare a computer](setup.md#the-first-set-up)).

The workflow `.github/workflows/security.yml` runs each Monday at 05:17 UTC, and you can also start it by hand. Its `audit` job runs `bin/lint`, which includes `uv audit` for the Python packages and `npm audit --audit-level=low` for the npm packages ([TESTING.md, "Lint"](../../TESTING.md#lint)). Its `secrets` job runs the scan of the history. Dependabot also opens pull requests for new versions each week.

**Steps:**
1. Find the run that failed: `gh run list -w Security --repo akshaybhalotia/tallybound`.
2. Read the lines that failed: `gh run view <run id> --log-failed`.
3. Find the package, its advisory and the first version that corrects it.
4. Find if the package is a runtime dependency. Read `dependencies` in `server/pyproject.toml` and `dependencies` in `client/package.json`. Also find its parent in `server/uv.lock` or `client/package-lock.json`.
5. Change the package to the corrected version ([Dependencies and images, "Python packages"](dependencies.md#python-packages) or ["npm packages"](dependencies.md#npm-packages)).
6. Run `bin/lint`, and the tests that [The daily loop](daily-loop.md#the-checks-for-each-change) gives.
7. If a runtime dependency had the advisory, make a patch release ([Releases](releases.md#make-the-release)).

**Result:** `bin/lint` passes, and the next run of the Security workflow passes.

**If it fails:**
- **The package that has the advisory is not in the list of dependencies:** move only that package to the corrected version. Use `overrides` in `client/package.json`, or `override-dependencies` in `[tool.uv]` of `server/pyproject.toml`. Remove the override when the parent package has the correction.
- **There is no corrected version:** find if the code uses the part that has the problem. Write the decision in `build.md`, and open an issue. If the code uses that part, follow [A vulnerability report](#a-vulnerability-report).
- **The package is a dev dependency:** the dev group in `server/pyproject.toml` is not in the runtime image. The `devDependencies` of the app are also not in the image, but `esbuild` builds the app files. Thus, an advisory for a build tool can have an effect on a release.

## A lost device

**Goal:** stop a lost or stolen device, and replace the keys that it holds.

**Before you start:** a different device that is signed in to the same account. If the person has no other device, they first sign in on a new device ([Operate a server, "A person who lost all devices"](operations.md#a-person-who-lost-all-devices)).

These are the steps of the person who owns the device:

**Steps:**
1. On the other device, open the Devices screen in Settings.
2. On the row of the lost device, pick the button that reports the device lost.
3. Type the password. If the account has no password, the app does not show the password field.
4. Save the new recovery code that the app shows. The earlier recovery code does not operate after this step.
5. On each other device of the person, unlock the app again with the password, the recovery code or a different device.

**Result:** the lost device is not in the list. The app did these steps ([protocol.md, "D7"](../../protocol.md#d7-revoking-a-device-asks-lost-or-stolen)), in `revokeDevice` and `replaceKeys` in [`client/src/engine.ts`](../../client/src/engine.ts):
- The server signed out the device, and each workspace has a `revoke-device` entry for it.
- A `replace-keys` entry replaced the keys of the person. This entry also revoked the other certificates that the earlier identity key signed ([protocol.md, "Device certificates"](../../protocol.md#device-certificates)).
- Each workspace of the person got a new workspace key. Thus, the lost device cannot read the data that persons add after this point.

**If it fails:**
- **The row of the device stays in the list, with a button to finish:** the device was offline, or the server gave an error. Pick that button again when the device is online. The app skips the steps that it did before.
- **The app asks for the password again:** the last password check is older than 5 minutes ([protocol.md, "D6"](../../protocol.md#d6-sensitive-actions-need-the-password-or-a-passkey-again)).

The lost device keeps the data that it saved before this point, unless it connects to the server again. The lock of the device protects that copy ([protocol.md, "Threat model"](../../protocol.md#threat-model), T5). The admin of the server cannot revoke a device with a command. The admin can only make sure that the report shows one device less for the person: `docker compose exec web python3 manage.py server_report`.

## An attacked server

**Goal:** stop an attack on a server, keep a record of it, and start a clean server.

**Before you start:** access to the host, a different clean machine, and a method to tell the persons who use the server.

[protocol.md, "Threat model"](../../protocol.md#threat-model) and ["What the server admin can still see and do"](../../protocol.md#what-the-server-admin-can-still-see-and-do) tell what an attacker with the access of an admin gets:
- **T1 and T2a:** ciphertext, and the metadata that protocol.md lists. The database also holds the hash of the `auth_key` and the locked copies of each master key. Thus, the attacker can guess passwords offline (Limits, item 6).
- **The `secrets` folder:** with `django_secret_key` and the sessions in the database, the attacker can use the sessions of persons. With `vapid_private.pem`, the attacker can send push messages to devices.
- **T2b and T2c:** the attacker can edit or withhold entries. Devices refuse each entry that does not have a correct signature, but they do not find a full branch that the server withholds.
- **T3:** the attacker can change the code that the server sends. The changed code can get the passwords and the keys of the persons who opened the app during the attack.

**Steps:**
1. Stop the server: `docker compose stop`.
2. Keep the log: `docker compose logs --no-color > <record folder>/compose.log`. Also keep the log of the reverse proxy.
3. Keep a copy of the data folder in `<record folder>`, for the analysis. Do not start a server from this copy.
4. Write down the image that ran: `docker compose images`.
5. Find how the attacker got access. Correct that cause before you start a new server.
6. On the clean machine, download `compose.yaml` from the tag of the last release. Set `TALLYBOUND_VERSION` to that version.
7. Make sure that the image is the published image ([Examine the crypto, the protocol and a release, "A release image"](auditing.md#a-release-image)).
8. Copy the database from the record folder, but not the `secrets` folder. The new server makes new keys.
9. Start the server: `docker compose up -d`.
10. Make sure that the server sends the published app. Compare the output of `curl -fsS https://<server>/sw.js | sha256sum` with `sw_sha256` in [`releases.json`](https://akshaybhalotia.github.io/tallybound/releases.json).
11. Tell the persons what occurred, and the steps below.

Tell each person these steps:
- Sign in again, and turn notifications on again.
- Open the About part of Settings. It shows the last update that was not a published release ([README, "Checking the app's updates"](../../README.md#checking-the-apps-updates)).
- If the person has a weak password, change it. A new password does not replace the master key. Thus, it does not protect the copy that the attacker has.
- If the attacker possibly changed the code (T3), replace the keys. The protocol replaces the keys of an account only when the person reports a device lost ([A lost device](#a-lost-device)).

**Result:** the new server runs the published image, and its `sw.js` has the hash of the release. The persons can sign in.

**If it fails:**
- **The hash of `sw.js` is not in the list:** the server does not send the published app. Stop it, and do steps 6 to 10 again.
- **The cause was a vulnerability in tallybound:** do the steps in [A vulnerability report](#a-vulnerability-report).

## A bad release

**Goal:** correct a release that has a bad bug, or a release that the workflow did not complete.

**Before you start:** the version and the failed run or the bug.

**Steps:**
1. Do the step for your problem in [RELEASING.md, "If a step fails"](../../RELEASING.md#if-a-step-fails).
2. If persons must not use the release, write this in its GitHub release and in its CHANGELOG entry.
3. If the bug is a vulnerability, also do the steps in [A vulnerability report](#a-vulnerability-report).
4. Tell the server owners to go to the next patch release, or back to the earlier release ([DEPLOYING.md, "Go back to an older release"](../../DEPLOYING.md#go-back-to-an-older-release)).

**Result:** a new patch release corrects the bug, and the notes of the bad release tell persons not to use it.

**If it fails:** do not delete the bad version, its image or its entry in `releases.json`. Persons possibly pulled them, and devices that run that version must find their release in the list.
