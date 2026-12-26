# Examine a pull request

This page tells how to examine a pull request in tallybound. It tells how to get the pull request on your computer, what CI examines and what it does not examine. Then it gives a general checklist, and a checklist for each type of change.

- [Get a pull request on your computer](#get-a-pull-request-on-your-computer)
- [What CI examines, and what it does not](#what-ci-examines-and-what-it-does-not)
- [The general checklist](#the-general-checklist)
- [Server views](#server-views)
- [The engine and the protocol](#the-engine-and-the-protocol)
- [The content rules](#the-content-rules)
- [Screens](#screens)
- [Migrations and schemas](#migrations-and-schemas)
- [Dependencies](#dependencies)
- [Docs and text](#docs-and-text)
- [The changelog and the build record](#the-changelog-and-the-build-record)
- [Security and privacy](#security-and-privacy)

## Get a pull request on your computer

**Goal:** get the branch of a pull request in its own worktree, to read it and run its tests.

**Before you start:**
- A checkout of the repository, the GitHub CLI (`gh`), signed in, and Docker.
- You signed in to `dhi.io` ([README.md, "Run project locally"](../../README.md#run-project-locally)).

**Steps:**
1. Get the most recent remote branches: `git fetch origin`.
2. Make a worktree from `main`: `git worktree add ../tallybound-pr-<number> origin/main`.
3. Go into the worktree: `cd ../tallybound-pr-<number>`.
4. Get the branch of the pull request: `gh pr checkout <number>`.
5. Install the packages of the app in this worktree: `bin/npm ci`. Do not use a link to the `node_modules` of a different checkout.
6. Read the diff against `main`: `git diff origin/main...HEAD`.
7. Run the checks that are necessary for the change ([The daily loop, "The checks for each change"](daily-loop.md#the-checks-for-each-change)).
8. When you finish, go back to your checkout and remove the worktree: `git worktree remove ../tallybound-pr-<number>`.
9. Remove the local branch: `git branch -D <branch>`.

**Result:** the worktree has the commits of the pull request on top of the branch of the author. The tests run on that code.

**If it fails:**
- **`gh pr checkout` stops because a local branch has the same name:** use `gh pr checkout <number> --branch pr-<number>`.
- **`git worktree remove` refuses:** the worktree has files that are not committed. Make sure that they are not necessary. Then use `git worktree remove --force ../tallybound-pr-<number>`.
- **The pull request comes from a fork:** `gh pr checkout` gets the branch of the fork. Do not push to it unless the author lets maintainers make changes.

## What CI examines, and what it does not

[TESTING.md, "What CI runs"](../../TESTING.md#what-ci-runs) gives each job of `.github/workflows/ci.yml`. In summary, CI examines these items:
- The server tests, the unit tests of the app, the engine tests and the browser tests in 3 browsers.
- Lint, types, the security rules of Ruff, the dependency audits and `manage.py check --deploy`.
- That each function has a full doc comment, and that the Markdown files have no semicolons, contractions or British spellings (`bin/docs --strict`). The checks do not read the words.
- That the stack starts from the real runtime image (`boot`), that the image is reproducible (`reproducible`), and that the history has no secrets (`secrets`).

CI does not examine these items. The person who examines the pull request must do them:

| Item | What to do |
| --- | --- |
| A change that has an effect on a phone | The tests on a real iPhone and the checks by hand ([TESTING.md, "Tests on a real iPhone"](../../TESTING.md#tests-on-a-real-iphone) and ["Checks by hand on a phone"](../../TESTING.md#checks-by-hand-on-a-phone)). Examples are the service worker, notifications, storage and passkeys |
| Changed product copy | The owner approved the copy before the change ([STYLE.md, "Product copy"](../../STYLE.md#product-copy)) |
| The words of the docs, comments, copy and messages | Make sure that they follow STE ([STYLE.md, "Simplified Technical English"](../../STYLE.md#simplified-technical-english)) and that the facts agree with the code |
| A missing Django migration | Run `bin/run python3 manage.py makemigrations --check --dry-run` ([Changes to data and formats, "Server models"](data-changes.md#server-models)) |
| The changelog | A line in "Unreleased" if users can see the change |
| The release workflow | CI does not run `release.yml`. Read each change to it carefully ([RELEASING.md, "Before the first release"](../../RELEASING.md#before-the-first-release)) |
| The design | A new screen has a mock-up that the owner agreed to ([design.md, "Where the design system lives"](../../design.md#where-the-design-system-lives)) |

## The general checklist

Do these checks for each pull request:
- [ ] The pull request text tells what changed and why, in STE. The template has its checks ([CONTRIBUTING.md, "Pull Requests"](../../CONTRIBUTING.md#pull-requests)).
- [ ] Each commit message starts with a type: `feat`, `fix`, `refactor`, `docs`, `chore` or `lint`.
- [ ] All the CI jobs pass: `gh pr checks <number>`.
- [ ] New behavior has tests, in the correct layer ([Tests and failures, "Write a test"](tests.md#write-a-test)).
- [ ] A changed test examines the same behavior as before. If the author changed a test only to make it pass, tell the author.
- [ ] The code is simple, and it uses Django, the standard library or the browser before a new dependency.
- [ ] Each new function has a doc comment in the form of [STYLE.md, "Doc comments"](../../STYLE.md#doc-comments). The comments give the cause, not the code again in words.
- [ ] When the code changes, its comments change too.
- [ ] No file has a name of a person, a host name, a private address, a device model or a secret ([AGENTS.md, "Public repository"](../../AGENTS.md#public-repository)).
- [ ] The docs that the change touches are correct ([Work on the docs, "Which docs to change"](docs-work.md#which-docs-to-change)).

## Server views

The views are in `server/accounts/views.py`, `server/accounts/devices.py`, `server/accounts/passkeys.py`, `server/workspaces/views.py`, `server/push/views.py` and `server/tallybound/views.py`. The helpers are in `server/tallybound/http.py`.

- [ ] **The decorator:** each JSON view uses `@api(...)` from `server/tallybound/http.py`, with only the methods that it accepts.
- [ ] **The sign-in:** the view keeps `auth=True` (the default). Only the views before a sign-in use `auth=False`, for example `setup`, `salt`, `signup`, `signin` and `reset_signin` in `server/accounts/views.py`.
- [ ] **The membership:** a view for a workspace gets the membership with `_membership` (`server/workspaces/views.py`). It does not trust a workspace ID from the request alone.
- [ ] **CSRF:** no view uses `csrf_exempt`. `CsrfViewMiddleware` examines each request that changes data. The `api` decorator sends the token in the `X-CSRFToken` header, because the database worker cannot read cookies.
- [ ] **Sensitive actions (D6):** a view for an action in [protocol.md, "D6"](../../protocol.md#d6-sensitive-actions-need-the-password-or-a-passkey-again) uses `require_recent_reauth` (`server/accounts/views.py`). The time limit is `REAUTH_WINDOW_SECONDS` in `server/tallybound/settings.py` (5 minutes). A test uses `stale_reauth` from `server/tallybound/testing.py` to show the refusal (`reauth_required`).
- [ ] **Rate limits:** a view where a person can try many passwords, codes or usernames counts its requests with `rate_limit` or `too_many`. No other limit uses the same bucket name. The key is the IP address (`client_ip`), the user or the two. `settings_e2e.py` turns the limits off for `bin/e2e`, thus only the server tests can test a limit.
- [ ] **Error codes:** each error is an `ApiError(status, code, message)`. The code is stable, because the app reads it. A new code has lower-case letters and underscores. The message is in STE ([STYLE.md, "Simplified Technical English"](../../STYLE.md#simplified-technical-english)).
- [ ] **Changed messages:** if a message changes, the engine tests that look for the text change too (`client/test/engine.test.ts`).
- [ ] **Fields:** the view reads the body with `field()` and `key32()`, which give `missing_field` and `bad_field`. It does not read `request.data` with no check.
- [ ] **Only the envelope:** the server reads only the envelope and the control entries. It never opens a ciphertext, and it keeps the signed bytes as they came ([protocol.md, "Data changes"](../../protocol.md#data-changes)).
- [ ] **Logs:** no log message, error message or exception holds a ciphertext, a sealed box, a key or a token. It also does not hold a password hash, a username or the endpoint of a push subscription.
- [ ] **`__str__`:** a new or changed model has a `__str__` that shows only IDs, numbers and status ([STYLE.md, "Python: PEP 8 and the Django guide"](../../STYLE.md#python-pep-8-and-the-django-guide)).
- [ ] **Queries:** a list has a limit or pages. A loop does not send one query for each row.
- [ ] **Notifications:** an alert goes out with `alerts.after_commit`, so that a change that does not commit sends nothing.

## The engine and the protocol

The engine is in `client/src/engine.ts`, `client/src/workspace.ts`, `client/src/wire.ts`, `client/src/formats.ts` and `client/src/rules.ts`. The server side is in `server/tallybound/wire.py`, `server/workspaces/projection.py` and `server/workspaces/log.py`.

- [ ] **The two sides agree:** a change to `server/workspaces/projection.py` has the same change at the same position in `client/src/rules.ts`, and the opposite. The two give the same codes.
- [ ] **The vectors:** a change to the control rules or the wire format changes `spec/vectors/` with the script, not by hand ([Changes to data and formats](data-changes.md)). A change to the vectors with no protocol change is a problem.
- [ ] **The rules version:** a change to the content rules increases `RULES_VERSION` (`client/src/content.ts`) and `MAX_RULES_VERSION` (`server/tallybound/settings.py`) to the same number.
- [ ] **Signed bytes:** the code examines a signature on the bytes as they came. It does not decode and encode them again first ([protocol.md, "Building blocks"](../../protocol.md#building-blocks)).
- [ ] **Labels:** each new signature, MAC or box has its own label with a version, for example `tallybound/<name>/v1`. A changed format gets a new label, not new bytes under the earlier label.
- [ ] **Readers:** the code reads data from SQLite, the log, the server, other tabs and events with the readers in `client/src/check.ts`. It uses no type assertion (`x as T`) to make a type narrower ([STYLE.md, "Data that the compiler cannot see"](../../STYLE.md#data-that-the-compiler-cannot-see)).
- [ ] **No clock in validity:** a rule uses only earlier entries in the log. It does not use `client_time`, the clock of the device or local data.
- [ ] **Calls from pages:** a new engine method that a page uses is in `CALLS` in `client/src/worker.ts`. It is also in `SAFE_AGAIN` only if a second run causes no problem.
- [ ] **Crypto:** the code uses libsodium functions that protocol.md lists. It does not add its own crypto.
- [ ] **protocol.md:** the text agrees with the new code.

## The content rules

- [ ] The rule is in `ENTITIES` in `client/src/content.ts`, or in a `check` function of its type.
- [ ] A new type or field has `since` set to the new rules version. A new condition starts with `rules >= <version>`.
- [ ] An earlier version gives the same verdict as before. A test in `client/test/content.test.ts` shows this.
- [ ] The rule uses a code that the rules have, if one fits.
- [ ] protocol.md has a paragraph "Content rules version <n>" with the date.
- [ ] If a preset role gets new scopes, the control rules and the rule vectors change too ([Changes to data and formats, "The control rules"](data-changes.md#the-control-rules)).
- [ ] `MIN_RULES_VERSION` changes only if older apps must stop writing.

## Screens

The screens are in `client/src/ui/screens/`. The routes are in `client/src/ui/screens/shell.ts`.

- [ ] **Offline:** a change that goes through the outbox works offline. An action that must get to the server immediately has its button off when `app.online` is false, and shows the note of `offline()` (`client/src/ui/util.ts`).
- [ ] **Tests find text:** the browser tests find buttons, links and messages by their text. If the copy changes, the tests change in the same pull request. A new link name does not contain the name of a different link ([STYLE.md, "Product copy"](../../STYLE.md#product-copy)).
- [ ] **Tests on a phone:** if a browser test changes its name or its skip message, the lists `NOT_ON_A_PHONE` and `PLAYWRIGHT_ONLY` in `client/device/pw/prepare.ts` change too ([TESTING.md, "Browser tests that the phone skips"](../../TESTING.md#browser-tests-that-the-phone-skips)).
- [ ] **Design tokens:** no color, font or radius value is in a screen or in `app.css`. They come from `client/src/ui/tokens.css`.
- [ ] **Components:** the screen uses the components of `base.css`. A new component is in the gallery ([Add a new part, "A component"](extending.md#a-component)).
- [ ] **CSP:** no `style=""` attribute, no inline script, no `data:` URL. A value that changes at run time goes through `element.style` ([design.md, "Where the design system lives"](../../design.md#where-the-design-system-lives)).
- [ ] **Accessibility:** the screen follows [design.md, "Accessibility"](../../design.md#accessibility) and [design.md, "Keyboard"](../../design.md#keyboard).
- [ ] **Words:** instructions and errors are in STE with no contractions. Friendly copy stays playful ([design.md, "Writing"](../../design.md#writing)).
- [ ] **Roles:** the screen shows an action only to a member whose role can do it (`may` and `mayAdd` in `client/src/ui/screens/entries.ts`). The rules also refuse it if a person goes around the screen.

## Migrations and schemas

- [ ] A Django migration only adds what is necessary for the model change. A new field on a table with rows has `null=True` or a `default`.
- [ ] A `RunPython` step has a test with `MigrationExecutor`, as `server/workspaces/test_migrations.py` has.
- [ ] `bin/run python3 manage.py makemigrations --check --dry-run` finds no changes.
- [ ] A change to `DEVICE_SCHEMA` or `WORKSPACE_SCHEMA` in `client/src/storage.ts` adds a step at the end. It does not change, move or remove a step.
- [ ] A new step works on a copy with rows, and on a snapshot from an earlier app.

[Changes to data and formats](data-changes.md) gives the procedures.

## Dependencies

- [ ] `server/pyproject.toml` and `server/uv.lock` change together. `client/package.json` and `client/package-lock.json` change together.
- [ ] An npm package has one fixed version, with no `^` or `~`.
- [ ] The package works without install scripts.
- [ ] A tool of the checks is in the `dev` group or in `devDependencies`, not in the runtime image.
- [ ] Each `FROM` line has a tag and a digest. The two `dhi.io/python:3.15-dev` lines have the same digest.
- [ ] Each file that names the same image has the same version ([Dependencies and images, "Where each version is written"](dependencies.md#where-each-version-is-written)).

## Docs and text

- [ ] All new text follows STE as STYLE.md gives it. Friendly copy and quoted code are exceptions ([STYLE.md, "Where STE does not apply"](../../STYLE.md#where-ste-does-not-apply)).
- [ ] One item has one name in all the text ([STYLE.md, "Technical nouns and technical verbs"](../../STYLE.md#technical-nouns-and-technical-verbs)).
- [ ] `bin/docs --strict` passes.
- [ ] Each fact in a changed doc agrees with the code: commands, flags, paths, setting names and error codes.
- [ ] A link to a section of a doc has an anchor that exists.
- [ ] A change to `compose.yaml`, a setting or the release workflow also changes README.md, DEPLOYING.md and RELEASING.md as necessary ([CONTRIBUTING.md, "What should I know before I get started"](../../CONTRIBUTING.md#what-should-i-know-before-i-get-started)).

[Work on the docs](docs-work.md) gives the procedures for the docs.

## The changelog and the build record

- [ ] If users or server owners can see the change, `CHANGELOG.md` has a line in "Unreleased".
- [ ] If server owners must do a step, the line tells the step.
- [ ] A decision that the owner made, or a default that the build selected, is in `build.md`.

[Work on the docs, "The build record and the changelog"](docs-work.md#the-build-record-and-the-changelog) tells how to write them.

## Security and privacy

- [ ] **No secrets:** no token, key, password or `.env` file is in the diff. The `secrets` job uses gitleaks, but it does not find each secret in each form.
- [ ] **Example values:** tests use roles ("a member", "the account owner") and fixed test keys, not real data.
- [ ] **What the server sees:** the change does not give the server more metadata than [protocol.md, "What the server admin can still see and do"](../../protocol.md#what-the-server-admin-can-still-see-and-do) lists. If it does, that section changes in the same pull request, with agreement.
- [ ] **Push:** a notification from the server has no names or amounts. Its text is set in the service worker ([protocol.md, "Push notifications"](../../protocol.md#push-notifications)).
- [ ] **Trust:** the change does not make the app trust data from the server that it can examine. Examples are a signature, a commitment or a hash ([protocol.md, "Threat model"](../../protocol.md#threat-model)).
- [ ] **Limits:** the change keeps what [SECURITY.md, "What tallybound protects, and what it can't"](../../SECURITY.md#what-tallybound-protects-and-what-it-cannot-protect) tells.
