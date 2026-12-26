# Tests and failures

This page gives the map of the test files and the test helpers. It tells how to read a failure in each layer of tests and in each CI job. It also tells where to put a new test. [TESTING.md](../../TESTING.md) gives the types of tests and the commands that run them, also for one file or one test. This page does not repeat them.

- [The map of the tests](#the-map-of-the-tests)
- [The test helpers](#the-test-helpers)
- [Read a failure](#read-a-failure)
- [Read a failure in CI](#read-a-failure-in-ci)
- [Tests that fail only sometimes](#tests-that-fail-only-sometimes)
- [Write a test](#write-a-test)

## The map of the tests

### Server tests

`bin/test <label>` runs one of these modules. The label is the path of the module from `server/`, with dots, for example `workspaces.test_relay`.

| File | The tests |
| --- | --- |
| `server/accounts/tests.py` | The set-up, the sign-up, the sign-in and the management commands of accounts |
| `server/accounts/test_devices.py` | The devices of an account: pairing, notifications, revoke and the CSRF token |
| `server/accounts/test_passkeys.py` | Passkeys: add, sign in, reauth, and the removal of the password |
| `server/workspaces/tests.py` | The log of a workspace, households, notifications and appends |
| `server/workspaces/test_permissions.py` | The permissions of members: who can give keys to members, and which entries the server accepts from each role |
| `server/workspaces/test_relay.py` | The queue of changes that the server releases, invites and join requests, snapshots and the live stream |
| `server/workspaces/test_rule_vectors.py` | The control rules of the server against `spec/vectors/rules-v1.json` |
| `server/workspaces/test_migrations.py` | A data migration of the workspaces app (`EntityIdMigrationTests`) |
| `server/tallybound/tests/test_wire.py` | The wire format of the server against `spec/vectors/wire-v1.json` |
| `server/tallybound/tests/test_status.py` | `/api/v1/status`, the history of versions and the hashes of the app files |
| `server/tallybound/tests/test_serve.py` | The Litestream config that the server makes when it starts (`tallybound/serve.py`) |
| `server/tallybound/tests/test_app_paths.py` | Which paths get the page of the app |
| `server/tallybound/tests/test_docs.py` | The user guide at `/docs/`: its sandbox, its headers, the redirect to the path with a slash, and its "not found" page |
| `server/tallybound/tests/test_check_docs.py` | The check of the doc comments (`server/tools/check_docs.py`) |
| `server/tallybound/tests/test_check_text.py` | The check of the text of the docs (`server/tools/check_text.py`), also for MDX |
| `server/push/tests.py` | Push subscriptions, reminders and their limits |

### Unit tests of the app

Each file is in `client/test/`. Most files test the module of the same name in `client/src/`.

| Group | Files |
| --- | --- |
| The protocol and the shared vectors | `wire.test.ts` (wire format), `rules.test.ts` (control rules), `formats.test.ts` (formats that only devices read), `snapshot.test.ts` (sealed snapshots), `pin.test.ts` (the crypto of the app lock) |
| The content rules | `content.test.ts` |
| The device | `storage.test.ts` (the schemas of the device), `api.test.ts` (the CSRF token), `appcheck.test.ts` (the check of a new version), `check.test.ts` (the checked readers) |
| Money and plans | `money.test.ts`, `months.test.ts`, `loan.test.ts`, `card.test.ts`, `repeat.test.ts`, `debts.test.ts`, `holdings.test.ts`, `home.test.ts`, `reconcile.test.ts`, `stickers.test.ts` |
| Data in and out | `statement.test.ts` (the import of a bank statement), `exports.test.ts`, `sql.test.ts`, `sqlcopy.test.ts`, `sqldocs.test.ts` |
| Screens without a browser | `words.test.ts` (words, usernames, roles and notifications that the screens show), `palette.test.ts` (the command palette), `analytics.test.ts`, `tokens.test.ts` (`tokens.css` and the color names) |
| The tools | `check_docs.test.ts` (`client/tools/check_docs.ts`), `check_names.test.ts` (`client/tools/check_names.ts`) |

### Tests that must have a server

These files are in `client/test/` too, but they run only when `TALLYBOUND_TEST_SERVER` gives a server. `bin/e2e` gives it. Without a server, each test skips.

| File | The tests |
| --- | --- |
| `engine.test.ts` | The engine in Node against the real server: sign-up, devices, households, roles, rotation and sync |
| `lying_server.test.ts` | The engine against a server that changes its responses ([protocol.md, "Detecting tampering by the server"](../../protocol.md#detecting-tampering-by-the-server)) |
| `timing.test.ts` | The time of the first sync of a new device with 3,000 entries, on a quarter of a CPU |

### Browser tests

| File | The tests |
| --- | --- |
| `client/e2e/app.spec.ts` | The engine in real browsers, through the global `tallybound`, under the real content security policy. It does not use the screens |
| `client/e2e/screens.spec.ts` | The app through its screens: sign-up, households, invites, passkeys, the app lock, offline use, budgets and the other screens |
| `client/e2e/gallery.spec.ts` | The component gallery under the real content security policy |
| `client/e2e/docs.spec.ts` | The user guide at `/docs/` with the real headers of the server: its own origin, the theme, the search, the questions and the links, the "not found" page, and the service worker of the app (Chromium only). `bin/e2e` builds the guide into `docs-site/dist/` first |

## The test helpers

| File | Helpers |
| --- | --- |
| `server/tallybound/testing.py` | `Member`: one user with one device. It makes keys, signs control entries and encrypts changes, as the app does. `SoftAuthenticator`: a small WebAuthn authenticator for the passkey tests. `post`: a JSON request to the API. `stale_reauth`: moves the time of the last reauth to before its limit. `invite_key`, `ms` and `MIN_KDF` |
| `client/test/helpers.ts` | `Device`: an engine with a separate set of cookies and a separate storage in memory. The test can change its network with `rewrite`, `offline` and `failOnce`. `signedUp`, `household`, `join` and `lockedDevice` make users and workspaces. `username` makes a username from a role word. `opts` skips a test when there is no server. `SERVER`, `PASSWORD` and `jarFetch` |
| `client/e2e/profile.ts` | `test`, with the fixture `profile()`. It opens a persistent browser profile, as a person uses. The default contexts of Playwright are like private windows, and in a private window WebKit refuses the private file system |

The test helpers must have doc comments, as other functions do. The test cases do not ([STYLE.md, "Which functions must have a doc comment"](../../STYLE.md#which-functions-must-have-a-doc-comment)).

## Read a failure

### A server test

**Goal:** find the test that failed and the cause.

**Before you start:** you have the output of `bin/test`.

**Steps:**
1. Find the lines that start with `FAIL:` or `ERROR:`. `FAIL` is an assertion that failed. `ERROR` is an exception in the test.
2. Read the label in parentheses after the name of the test, for example `(push.tests.ReminderTests.test_name)`.
3. Read the traceback under it. The last lines give the assertion or the exception.
4. Run only that test with its label: `bin/test push.tests.ReminderTests.test_name`.
5. If the test passes alone, run its full module. A different test can leave data that has an effect on it.

**Result:** you know the file, the test and the line that failed. The single test fails in the same way.

**If it fails:**
- **Lines such as `Unauthorized: /api/v1/status` show between the dots:** this is not a failure. Django writes a log line for each 4xx response, and many tests expect a refusal.
- **The line about Litestream and the backup shows:** this is not a failure. The test of `tallybound/serve.py` writes it.
- **`bin/test` stops before the tests with `compose.yaml does not have a dhi.io/valkey image`:** the line `image: dhi.io/valkey…` in `compose.yaml` changed its form. `bin/test` reads that line with `sed`.
- **The test of the live stream with Valkey skips:** you used `manage.py test` without `bin/test`. Only `bin/test` sets `TALLYBOUND_TEST_REDIS_URL`.

The test database is a file in `/tmp/data` in the container. The container removes it when the run stops.

### A unit test of the app

**Goal:** find the test that failed and the cause.

**Before you start:** you have the output of `bin/npm test` or `bin/npm node --test`.

**Steps:**
1. Find the lines that start with `✖`. Each line gives the name of a test that failed.
2. Read the error under the name. An assertion shows the expected value and the actual value.
3. Read the stack lines. The first line in `client/test/` or `client/src/` gives the file and the line.
4. Run only that test: `bin/npm node --test --test-name-pattern='<part of the name>' test/<file>.test.ts`.

**Result:** the summary at the end shows `ℹ fail 0` after the correction.

**If it fails:**
- **A test shows `#` and the text `needs a server: run bin/e2e`:** this is a skip, not a failure. The engine tests must have a server.
- **The test cannot import a package:** run `bin/npm ci`.
- **The test passes alone but fails in `bin/npm test`:** `bin/npm test` runs all the files. Look for a test that changes global data.

### An engine test

The engine tests run only in `bin/e2e`, before the browser tests. The script stops at the first step that fails. Thus, if an engine test fails, the browser tests do not run.

**Goal:** find the cause of a failure in `engine.test.ts`, `lying_server.test.ts` or `timing.test.ts`.

**Before you start:** you have the output of `bin/e2e`.

**Steps:**
1. Find the lines that start with `✖`, as for a unit test.
2. Read the log of the server under the test output. `bin/e2e` shows it when a step fails.
3. Find the requests that failed in that log. The log does not show the requests with a status of 2xx, 3xx or 4xx. Thus, the remaining request lines are 5xx responses.
4. Find the exception of the server near those lines.

**Result:** you know if the cause is in the engine or in the server.

**If it fails:**
- **`timing.test.ts` fails on its time limit:** the first sync of a new device from a snapshot took 15 seconds or more (`LIMIT_MS`). Find the change that made it slower. Do not increase the limit without a decision in build.md.
- **The script stops with `the server did not start`:** the server did not answer `/api/v1/health` in 60 seconds. The log of the server shows the cause.

### A browser test

**Goal:** see where a browser test stopped, and why.

**Before you start:** you have the output of `bin/e2e`, or the artifact `e2e-results` of a CI run.

**Steps:**
1. Find the lines that start with `✘`. Each line gives the browser in brackets and the name of the test.
2. Read the error under it. It gives the locator, the expected state and the call log.
3. Open the folder of the test in `e2e-results/`. There is one folder for each failed test.
4. Read `error-context.md`. It gives the page snapshot at the time of the failure.
5. Open the trace in the trace viewer of Playwright:
   ```sh
   RUN_ENV="-p 127.0.0.1:9323:9323" bin/npm npx playwright show-trace --host 0.0.0.0 --port 9323 ../e2e-results/<folder>/trace.zip
   ```
6. Open `http://localhost:9323` in a browser. Then find the step that failed, with its screenshot, its network requests and its console.
7. To stop the trace viewer, push Ctrl-C in the terminal.
8. Read the log of the server that `bin/e2e` shows after the failure.

**Result:** you know the step of the test that failed, and the state of the page at that time.

**If it fails:**
- **`e2e-results/` is empty:** no browser test failed. The failure was before the browser tests, for example in an engine test.
- **`e2e-results/` is not there after a new run:** `bin/e2e` removes the folder at the start of each run. Keep a copy before you run the tests again.
- **The test does not find a button or a text:** the text changed, or a different item has the same text. A part of a name is sufficient for a match. Thus, a longer name that contains the text also matches.
- **The test skips in Firefox and WebKit:** it uses a tool that only Chromium has in Playwright. The skip message gives the cause.

The path in step 5 starts at `client/`, because `bin/npm` runs in that folder.

## Read a failure in CI

The workflow `.github/workflows/ci.yml` has 7 jobs. For each failed job, read its log on GitHub. With the GitHub CLI, use `gh run view <run ID> --log-failed`.

| Job | The commands | If it fails |
| --- | --- | --- |
| `tests` | `bin/test`, then `bin/npm ci --no-audit` and `bin/npm test` | Run the same commands locally. Then read the failure as [A server test](#a-server-test) or [A unit test of the app](#a-unit-test-of-the-app) tells |
| `e2e` | `bin/npm ci --no-audit` and `bin/e2e`, in the three browsers | Download the artifact: `gh run download <run ID> -n e2e-results`. Then read it as [A browser test](#a-browser-test) tells. Run the test locally in the same browser |
| `lint` | `bin/lint` | Find the step that failed in the log. Run that line of `bin/lint` locally. For the server, use `TARGET=dev` ([TESTING.md, "Lint"](../../TESTING.md#lint)). A failure in `uv audit` or `npm audit` is an advisory: read [Leaks, vulnerabilities and attacks](security-response.md#an-advisory-for-a-dependency) |
| `docs` | `bin/docs --strict --list` | The log lists each function that has no full doc comment, and each problem in the text of the Markdown and MDX files. The summary of the run shows the totals. Run `bin/docs --list` locally ([Work on the docs](docs-work.md)) |
| `boot` | `docker compose up -d --build --wait`, then the checks of the responses, Valkey, the content security policy, the fonts, the gallery, Litestream and the proxy header | The job shows `docker compose logs` after a failure. Find the check that failed in `ci.yml`. Then run the stack locally and do that check ([The daily loop](daily-loop.md#run-the-full-stack)) |
| `reproducible` | `bin/reproduce` two times, the second time with `--no-cache` | If the digests are different, the job runs `.github/scripts/compare_images.py`. It shows the difference in the config first. Then it shows the files that are different in each layer. Read [Dependencies and images](dependencies.md#reproducible-builds) |
| `secrets` | gitleaks on the full history, with `.gitleaks.toml` | Read the result. The log does not show the value (`--redact`). If it is a real secret, read [Leaks, vulnerabilities and attacks](security-response.md#a-leaked-secret). If it is test data, put it in `spec/vectors/` or make it clearly not a secret. Do not add a wide rule to `.gitleaks.toml` |

The workflow `.github/workflows/pages.yml` also runs on a pull request that changes the user guide, its build or the workflow. Its `build` job runs `.github/scripts/build_pages.py`. If it fails, build the site locally ([Work on the docs, "Build the site of GitHub Pages on your computer"](docs-work.md#build-the-site-of-github-pages-on-your-computer)). The site is not published from a pull request.

To run gitleaks locally, use the command of the job:

```sh
docker run --rm -v "$PWD":/repo -w /repo ghcr.io/gitleaks/gitleaks:v8.30.1 git --no-banner --redact --config .gitleaks.toml .
```

Each job but `secrets` signs in to `dhi.io` with the repository secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`. If the sign-in step fails in all jobs, the token is not correct or it expired. A maintainer must make a new token and change the secret.

## Tests that fail only sometimes

Some failures do not come from the change:
- **Infrastructure failures:** a pull of an image fails, a registry has a timeout, or the runner stops. The log shows the error in a step of Docker or of GitHub, not in a test.
- **Tests that fail only sometimes:** the same test passes and fails on the same commit.

**Goal:** find if a failure comes from the change, and correct a test that fails only sometimes.

**Before you start:** you have the link of the failed CI run.

**Steps:**
1. Read the step that failed. If the error is in Docker or GitHub, not in a test, run the failed jobs again: `gh run rerun <run ID> --failed`.
2. If a test failed, run it locally with the same browser and the same name.
3. If it passes locally, run it many times: `bin/e2e --project=<browser> -g '<test name>' --repeat-each=10`.
4. If it fails one time in many, compare the data of the test with the text that the test looks for.
5. Correct the test. The data of the test must not match the text that the test looks for.

**Result:** the test passes in all runs of step 3. CI passes.

**If it fails:**
- **The test fails in all runs of step 3:** the cause is in the code or in the test, at each run. Read the failure as [A browser test](#a-browser-test) tells.
- **The test fails only in CI:** the runner is slower. Look for a wait of a set time, or a time limit that is too short.

Usernames in tests contain digits. `username` in `client/test/helpers.ts` adds the process ID and the time. The browser tests add the browser and the time, for example `owner-chromium-1234567`. The search of the Log finds the name of the author. Thus, a username that contains the searched text matches each row. The commit "test: give the palette test a username without digits" (`git log --grep 'palette test a username'`) shows an example. The test searched for "340", and in one run the username contained "340". The correction changed each digit of the username to a letter. Thus, a username in a test must not contain the text that the test looks for.

## Write a test

**Goal:** add a test for new or changed behavior, in the correct layer.

**Before you start:**
- You know the behavior that the test must show.
- You read the tests near the new test, in the same file.

**Steps:**
1. Find the layer in the table below.
2. Put the test in the file for its module. If the module has no test file, make `client/test/<module>.test.ts`, or add the test to the `tests.py` of the Django app.
3. Use the helpers of that layer ([The test helpers](#the-test-helpers)).
4. Give the test a name that tells the behavior. The name can be a long sentence ([STYLE.md, "Where STE does not apply"](../../STYLE.md#where-ste-does-not-apply)).
5. Use roles in the data, not the names of persons, for example "a member" or "the account owner".
6. If a browser test can run only in Chromium, add a skip with the cause: `test.skip(browserName !== 'chromium', '<cause>')`.
7. If you added or changed a skip message or the name of a browser test, run `bin/npm node device/pw/prepare.ts`.
8. Remove the folder that step 7 made: `rm -rf client/device/pw/out`.
9. Make the new test fail one time: change the code that it tests, and run the test. Then remove that change.
10. Run the test, its file and the checks that [The daily loop](daily-loop.md#the-checks-for-each-change) gives.

| The behavior | The layer and the file |
| --- | --- |
| An API endpoint, a check of the server, a model, a management command or a Celery job | A server test in the `tests.py` (or `test_<topic>.py`) of its Django app. Use `Member` from `server/tallybound/testing.py` to be a device |
| The bytes of the wire format, or a control rule | The shared vectors. Add the case to `server/tools/make_vectors.py` or `server/tools/make_rule_vectors.py`. Generate the vectors, then run the tests on the two sides ([Changes to data and formats](data-changes.md#the-control-rules)) |
| A content rule | `client/test/content.test.ts` |
| A calculation or a parser in the app, with no server | The unit test of its module in `client/test/` |
| The engine with a real server: sync, devices, invites, keys | `client/test/engine.test.ts`, with `Device`, `signedUp` and `household`. Give each test `opts`, so that it skips without a server |
| The engine, when the server sends incorrect data | `client/test/lying_server.test.ts`, with `Device.rewrite` |
| The engine in a real browser, without the screens | `client/e2e/app.spec.ts`, with the global `tallybound` |
| A screen, a button, a text or a flow of a person | `client/e2e/screens.spec.ts`, with `test` and `profile()` from `client/e2e/profile.ts` |
| A component of the design system | `client/e2e/gallery.spec.ts`, and an example in `client/gallery.html` |
| The user guide, as the server sends it | `client/e2e/docs.spec.ts` |
| How the server sends a path | `server/tallybound/tests/test_app_paths.py` or `test_docs.py` |

**Result:** the test fails without the change of step 9 and passes with the code. `bin/docs --strict` passes, and step 7 shows `prepared`.

**If it fails:**
- **The test passes without the code that it tests:** the test does not examine the behavior. Change its assertions.
- **A browser test finds two items:** the text is part of a different name too. Use a longer text, or the role of the item. Do not give a new link a name that contains the name of a different link ([STYLE.md, "Product copy"](../../STYLE.md#product-copy)).
- **Step 7 stops with "update the list":** change the lists `NOT_ON_A_PHONE` or `PLAYWRIGHT_ONLY` in `client/device/pw/prepare.ts` to agree with the new name or message.
- **`bin/docs --strict` fails on a new helper:** give the helper a doc comment. A test case does not have one.

Browser tests find buttons, links and messages by their text. When the item has a text, a new test also finds it by that text, through `getByRole` with a `name`, or through `getByText`. If you write a test for a phone, read [Add a new part](extending.md#a-check-on-a-phone).
