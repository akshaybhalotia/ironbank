# The daily loop

This page tells how to make a change and test it in a short loop. It gives a loop for each type of change, and a table of the tests and checks that each change must have. It also tells how to run the full stack, a test server and the component gallery. [TESTING.md](../../TESTING.md) gives each test command. This page tells which command to use, and when.

- [A change to the server](#a-change-to-the-server)
- [A change to the logic of the app](#a-change-to-the-logic-of-the-app)
- [A change to a screen](#a-change-to-a-screen)
- [The checks for each change](#the-checks-for-each-change)
- [Before you push](#before-you-push)
- [Run the full stack](#run-the-full-stack)
- [Run a test server without Compose](#run-a-test-server-without-compose)
- [See the components](#see-the-components)

## A change to the server

**Goal:** change the code in `server/`, and test it with the smallest set of tests first.

**Before you start:**
- The computer is ready ([Prepare a computer](setup.md#the-first-set-up)).
- `bin/test` passes on your branch before the change.

**Steps:**
1. Find the test module for the part that you change ([Tests and failures, "The map of the tests"](tests.md#the-map-of-the-tests)).
2. Change the code. Add or change a test for the new behavior.
3. Run the test module, for example: `bin/test workspaces.test_relay`.
4. If one test fails, run only that test with its full label, for example: `bin/test push.tests.SomeTests.test_name`.
5. If you changed a model, make the migration: `bin/run python3 manage.py makemigrations` ([Changes to data and formats](data-changes.md#server-models)).
6. Run all the server tests: `bin/test`.
7. Run the lint and the type checks: `bin/lint`.
8. Run the check of the doc comments: `bin/docs --strict`.

**Result:** `bin/test` shows `OK`. `bin/lint` and `bin/docs --strict` stop with exit status 0.

**If it fails:**
- **A test fails:** read [Tests and failures, "Read a failure"](tests.md#read-a-failure).
- **`ruff format --check` fails:** format the files, then run `bin/lint` again: `TARGET=dev bin/run ruff format . ../.github/scripts`.
- **`ruff check` fails:** correct the code. Some problems have an automatic correction: `TARGET=dev bin/run ruff check --fix .`. Do not turn off a rule ([STYLE.md, "Code style"](../../STYLE.md#code-style)).
- **`manage.py check --deploy` fails:** read the warning. Each warning is a setting that a deployment must have.
- **`bin/docs --strict` fails:** run `bin/docs --list`. Then add the doc comment or the fields that it shows ([STYLE.md, "Doc comments"](../../STYLE.md#doc-comments)).

## A change to the logic of the app

**Goal:** change a module in `client/src/` that is not a screen, and test it with its unit tests first.

**Before you start:**
- The computer is ready.
- You did `bin/npm ci` after the last change to `client/package-lock.json`.

**Steps:**
1. Find the test file of the module. Usually, `client/src/<module>.ts` has its tests in `client/test/<module>.test.ts`.
2. Change the code and the test.
3. Run the test file. The path starts at `client/`: `bin/npm node --test test/<module>.test.ts`.
4. Run all the unit tests of the app: `bin/npm test`.
5. Run the type check of the app and its tests: `bin/npm run typecheck`.
6. If the change is in the engine, the database worker, the API or the storage, run the engine tests. `bin/e2e` runs them first: `bin/e2e --project=chromium -g '<the name of a browser test>'`.
7. Run `bin/lint` and `bin/docs --strict`.

**Result:** each `node --test` run shows `fail 0`. `bin/npm run typecheck`, `bin/lint` and `bin/docs --strict` stop with exit status 0.

**If it fails:**
- **A test fails:** read [Tests and failures, "Read a failure"](tests.md#read-a-failure).
- **oxfmt fails in `bin/lint`:** format the files, then run `bin/lint` again: `bin/npm exec -- oxfmt '**/*.ts'`.
- **Oxlint finds a type assertion (`no-unsafe-type-assertion`):** read the value with a reader from `client/src/check.ts` ([STYLE.md, "Data that the compiler cannot see"](../../STYLE.md#data-that-the-compiler-cannot-see)).
- **`tools/check_names.ts` fails:** give the name the case that [STYLE.md, "TypeScript: the Google guide"](../../STYLE.md#typescript-the-google-guide) gives for its type.

## A change to a screen

**Goal:** change a screen, a component or the text of the app, and see the result in a browser.

**Before you start:**
- The computer is ready, and you installed the packages of the app with `bin/npm ci`.
- Read [design.md](../../design.md) for the component or the pattern that you change.

**Steps:**
1. If you change a component, a token or a style, start the gallery ([See the components](#see-the-components)).
2. To see a screen with real data, start a test server ([Run a test server without Compose](#run-a-test-server-without-compose)).
3. If you changed text that the screens show, find the tests that look for the earlier text: `grep -rn '<earlier text>' client/e2e client/test`.
4. Change those tests in the same change ([STYLE.md, "Product copy"](../../STYLE.md#product-copy)).
5. Run the unit tests that examine words: `bin/npm node --test test/words.test.ts`.
6. Run `bin/npm run typecheck`.
7. Run the browser tests of the screen in one browser: `bin/e2e --project=chromium e2e/screens.spec.ts`.
8. If you changed the name of a browser test or the message of a skip, run the check of the phone lists: `bin/npm node device/pw/prepare.ts`.
9. Remove the folder that step 8 made: `rm -rf client/device/pw/out`.
10. Run `bin/lint` and `bin/docs --strict`.

**Result:** the browser tests show no failed test. The screen in the browser shows your change. Step 8 shows `prepared`.

**If it fails:**
- **A browser test does not find a button or a text:** the test finds items by their text. Change the test to the new text. Read [Tests and failures, "Read a failure"](tests.md#read-a-failure).
- **Step 8 stops with "update the list":** a test name or a skip message in `client/e2e/` changed. Change the lists `NOT_ON_A_PHONE` or `PLAYWRIGHT_ONLY` in `client/device/pw/prepare.ts` to agree.
- **A browser test passes in Chromium but fails in CI in Firefox or WebKit:** run the same test in that browser: `bin/e2e --project=webkit -g '<test name>'`.

Locally, run the browser tests in Chromium. CI runs them in Chromium, Firefox and WebKit. Some changes have an effect on storage, the service worker, passkeys or notifications. For these changes, also run the other browsers. Then do the checks by hand ([TESTING.md, "Checks by hand on a phone"](../../TESTING.md#checks-by-hand-on-a-phone)).

## The checks for each change

Find each type of file that you changed. Then run all the checks in its row. CI runs all the checks on each pull request ([TESTING.md, "What CI runs"](../../TESTING.md#what-ci-runs)).

| Files that you changed | Tests and checks to run |
| --- | --- |
| `server/**/*.py` | `bin/test <label>`, then `bin/test`. Then `bin/lint` and `bin/docs --strict` |
| `server/*/models.py` | The checks for `server/`, and a migration ([Changes to data and formats](data-changes.md#server-models)) |
| `client/src/` modules that are not screens | `bin/npm node --test test/<module>.test.ts`, then `bin/npm test`. Then `bin/npm run typecheck`, `bin/lint` and `bin/docs --strict` |
| `client/src/engine.ts`, `worker.ts`, `api.ts`, `storage.ts`, `workspace.ts` | The checks for client modules, and the engine tests through `bin/e2e --project=chromium` |
| `client/src/ui/`, `client/assets/`, `client/index.html`, `client/gallery.html` | The unit tests, `bin/npm run typecheck`, and the browser tests in one browser (`bin/e2e --project=chromium`). CI runs the three browsers |
| The text that the app shows | The tests that find that text (`grep` in `client/e2e/` and `client/test/`), `test/words.test.ts`, and the rules in [STYLE.md, "Product copy"](../../STYLE.md#product-copy) |
| `client/e2e/` test names or skip messages | `bin/npm node device/pw/prepare.ts`, then `rm -rf client/device/pw/out` |
| The wire format or the control rules: `client/src/wire.ts`, `client/src/rules.ts`, `server/tallybound/wire.py`, `server/workspaces/projection.py`, `spec/vectors/` | The vectors on the two sides: `bin/test tallybound.tests.test_wire workspaces.test_rule_vectors`, and `bin/npm node --test test/wire.test.ts test/rules.test.ts test/formats.test.ts`. Also change `protocol.md` ([Changes to data and formats](data-changes.md#the-wire-format)) |
| The content rules: `client/src/content.ts` | `bin/npm node --test test/content.test.ts`, and a new rules version ([Changes to data and formats](data-changes.md#the-content-rules)) |
| `client/src/sw.ts`, `client/src/appcheck.ts`, `client/build.ts` | The unit tests, the browser tests, and the checks by hand on a phone ([TESTING.md, "Checks by hand on a phone"](../../TESTING.md#checks-by-hand-on-a-phone)) |
| `Dockerfile`, `compose.yaml`, `.dockerignore` | `bin/test`, then `docker compose up -d --build` ([Run the full stack](#run-the-full-stack)). In CI, the jobs `boot` and `reproducible` examine them. Also change [DEPLOYING.md](../../DEPLOYING.md) and [README.md](../../README.md) if the settings change |
| `server/pyproject.toml`, `client/package.json`, the lock files | [Dependencies and images](dependencies.md) |
| `.github/scripts/*.py` | `bin/lint` (Ruff examines these scripts) and `bin/docs --strict` |
| `.github/workflows/*.yml` | The CI run of the pull request |
| `user-docs/`, `docs-site/` | `DIR=docs-site bin/npm run build`, `bin/docs --strict`, and `bin/e2e docs.spec.ts` ([Work on the docs, "The user guide"](docs-work.md#the-user-guide)) |
| `server/tallybound/settings.py` (`DOCS_CSP`, `docs_headers`), `server/tallybound/middleware.py` (`SendFiles`) | The checks for `server/`, `bin/test tallybound.tests.test_docs`, and `bin/e2e docs.spec.ts` |
| Markdown files | `git add` for a new file, then `bin/docs --strict` (the text check examines only the files that git tracks). Also the procedure in [Work on the docs](docs-work.md#the-text-of-the-docs) |

## Before you push

[AGENTS.md, "Before you push"](../../AGENTS.md#before-you-push) gives the list. In short:

1. Run the tests that the table in [The checks for each change](#the-checks-for-each-change) gives.
2. Run `bin/lint` and `bin/docs --strict`.
3. Make sure that each new or changed text follows [STYLE.md](../../STYLE.md).
4. If users can see the change, add a line in the "Unreleased" section of [CHANGELOG.md](../../CHANGELOG.md).
5. Make sure that the change has no names of persons, hostnames, private addresses or secrets ([AGENTS.md, "Public repository"](../../AGENTS.md#public-repository)).

[CONTRIBUTING.md](../../CONTRIBUTING.md) gives the rules for the branch, the commit message and the pull request.

## Run the full stack

**Goal:** run the web server, the Celery worker and Valkey, built from the checkout, on `http://localhost:3000`.

**Before you start:**
- The computer is ready, and you signed in to `dhi.io`.
- Port 3000 on `127.0.0.1` is free.
- The name of the Compose project is always `tallybound`. Thus, all checkouts on the computer use the same volume, `tallybound_data`.

**Steps:**
1. If you want settings that are not the defaults, write them in a file `.env` at the root of the checkout. Git ignores this file.
2. Build the image from the checkout and start the stack: `docker compose up -d --build`.
3. Look at the state of the containers: `docker compose ps`.
4. Open `http://localhost:3000` in a browser.
5. Sign up. The first person who opens the app makes the first account.
6. To see the log of the server and the worker, run `docker compose logs -f web worker`.
7. After a change to the code, do step 2 again. Compose builds the image again and starts new containers.
8. When you stop the work, stop the stack: `docker compose down`.

Do not add `-v` to `docker compose down` if you want to keep the data. `-v` deletes the volume `tallybound_data`, with all the accounts and workspaces of the stack.

These settings in `.env` help in development ([README.md, "Settings"](../../README.md#settings)):

| Setting | Effect |
| --- | --- |
| `TALLYBOUND_ALLOW_SIGNUPS=true` | More persons can sign up after the first account. Use it to test a household with two accounts |
| `TALLYBOUND_SQL_CONSOLE=true` | The app includes the SQL console |
| `DJANGO_LOG_LEVEL=DEBUG` | The log shows more messages |
| `TALLYBOUND_LANDING_PAGE=false` | The address opens on sign-in |
| `PORT=<port>` | The stack uses a different port. Also set `TALLYBOUND_URL=http://localhost:<port>` |

**Result:**
- `docker compose ps` shows `web` as `healthy` after approximately 30 seconds. It also shows `worker` and `redis` as running.
- `curl -fsS http://127.0.0.1:3000/api/v1/health` shows `{"ok": true}`.
- When you are signed in, `http://localhost:3000/api/v1/status` shows `"version": "dev"` ([README.md, "What the server runs"](../../README.md#what-the-server-runs)).

**If it fails:**
- **The build stops:** look for a sign-in problem with `dhi.io` ([Prepare a computer](setup.md#the-first-set-up)).
- **Docker cannot use the port:** a different program uses port 3000. Stop that program, or set `PORT` and `TALLYBOUND_URL` in `.env`.
- **`web` does not become healthy:** read its log: `docker compose logs web`. If `TALLYBOUND_URL` has `http://` with a host that is not `localhost`, the server refuses to start.
- **The log of `web` has a warning about the backup folder:** the folder `backups` belongs to a user that is not 65532. For a local stack, this is not a problem. To remove the warning, give the folder to user 65532 ([README.md, "Backups"](../../README.md#backups)).
- **The stack shows data from a different checkout:** the volume `tallybound_data` is the same for all checkouts. To start with no data, stop the stack with `docker compose down -v`.
- **Passkeys do not work:** use `localhost`, not `127.0.0.1`. The passkeys operate only for the hostname of `TALLYBOUND_URL`.

## Run a test server without Compose

**Goal:** run the server that `bin/e2e` uses, with the test build of the app, on `http://localhost:8000`.

Use this server when you work on a screen, for these causes:
- The test build gives the global `tallybound` to the browser. Thus, you can send calls to the engine from the console ([Find the cause of a problem](debugging.md#the-screens)).
- The settings `tallybound.settings_e2e` have no rate limits. Thus, you can make many accounts.
- The data is in the container. When you remove the container, the data goes.

These steps do the same as `bin/e2e`, with one difference: the server publishes its port on `127.0.0.1:8000`. `bin/e2e` does not publish the port. The name `tallybound-dev-server` is not in a script, and you can use a different name.

**Before you start:**
- The computer is ready, and you installed the packages of the app with `bin/npm ci`.
- Port 8000 on `127.0.0.1` is free.

**Steps:**
1. Build the test build of the app into `client/dist`: `bin/npm run build -- --gallery`.
2. Build the image of the server: `docker build -q --target build -t tallybound-build .`.
3. Start the server:
   ```sh
   docker run -d --rm --name tallybound-dev-server -p 127.0.0.1:8000:8000 \
     -v "$PWD":/repo -w /repo/server -e TALLYBOUND_DATA_DIR=/tmp/data \
     -e TALLYBOUND_URL=http://localhost:8000 -e TALLYBOUND_ALLOW_SIGNUPS=true -e TALLYBOUND_SQL_CONSOLE=true \
     -e DJANGO_SETTINGS_MODULE=tallybound.settings_e2e \
     tallybound-build python3 -m tallybound.serve
   ```
4. Wait until the server answers: `curl -fsS http://localhost:8000/api/v1/health`.
5. Open `http://localhost:8000` in a browser.
6. To see the log, run `docker logs -f tallybound-dev-server`.
7. After a change to the app, do step 1 again. Then restart the server: `docker restart tallybound-dev-server`.
8. After a change to the server, restart the server: `docker restart tallybound-dev-server`.
9. When you stop the work, remove the server: `docker rm -f tallybound-dev-server`.

The server reads `client/dist` when it starts. Thus, a new build shows only after a restart. A restart keeps the data, but `docker rm -f` removes it.

This server is different from the full stack:
- **There is no Valkey.** The server runs the Celery tasks in the web process, at the time that it starts them. The live stream reads the database each 2 seconds.
- **There is no Celery beat.** Thus, the server does not release queued changes or send reminders on a schedule. Run these jobs by hand ([Find the cause of a problem, "Push and reminders"](debugging.md#push-and-reminders)).
- **The service worker of the test build** gives a file that has no hash to the app. The service worker of a release refuses such a file.
- **The list of releases** of the test build is `https://releases.example.test/releases.json`. Thus, the check of a new version cannot get the list.

**Result:** step 4 shows `{"ok": true}`. The browser shows the app. In the console of the browser, `typeof tallybound` gives `'object'`.

**If it fails:**
- **Step 4 fails for more than 60 seconds:** read the log (step 6). `bin/e2e` waits for a maximum of 60 seconds.
- **The browser shows a 404 page:** `client/dist` has no `index.html`. Do step 1, then restart the server.
- **`docker run` tells that the name is in use:** a server from an earlier session runs. Remove it (step 9), then do step 3 again.
- **The browser shows an earlier version:** the service worker keeps the files of the earlier build until you reload. Reload all tabs of the app, or read [Find the cause of a problem, "The service worker"](debugging.md#the-service-worker).

## See the components

**Goal:** see each component of the design system in all its states, and see your changes to it.

**Before you start:** the computer is ready, and you installed the packages of the app with `bin/npm ci`.

**Steps:**
1. Start the gallery: `bin/gallery`.
2. Open `http://localhost:8001/gallery/` in a browser.
3. Change `client/src/ui/tokens.css`, `client/src/ui/base.css`, a component or `client/gallery.html`.
4. Reload the page in the browser.
5. To stop the gallery, push Ctrl-C in the terminal.

**Result:** the script shows a line that starts with `Gallery: http://localhost:8001/gallery/`. The page shows the components in the two themes and the twelve accents ([design.md, "Where the design system lives"](../../design.md#where-the-design-system-lives)).

**If it fails:**
- **The script stops with an error about esbuild:** the packages of the app are not installed. Run `bin/npm ci`.
- **Docker cannot use port 8001:** a different program uses it, for example a gallery from an earlier session. Stop that program.
- **A change to `gallery.html` does not show:** the script copies `gallery.html` one time each second. Wait, then reload.

`bin/gallery` publishes the port only on `127.0.0.1`. It does not use `RUN_ENV`. The browser test `client/e2e/gallery.spec.ts` examines the gallery under the real content security policy. `bin/e2e` runs it. The image of a release does not contain the gallery.
