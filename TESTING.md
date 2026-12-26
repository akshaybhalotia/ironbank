# Tests of Tallybound

This guide tells you how to do the tests of Tallybound. It gives the types of tests, the commands that run them, and the
checks that CI does. It also tells you how to test the app on a real iPhone, and which checks you must do by hand.

## Table of Contents

- [Overview](#overview)
  - [The kinds of tests](#the-kinds-of-tests)
  - [The commands](#the-commands)
  - [What CI runs](#what-ci-runs)
- [Server tests](#server-tests)
- [Client tests, browser tests, lint and docs](#client-tests-browser-tests-lint-and-docs)
  - [Unit tests of the app](#unit-tests-of-the-app)
  - [End-to-end tests](#end-to-end-tests)
  - [Lint](#lint)
  - [Doc comments and the text of the docs](#doc-comments-and-the-text-of-the-docs)
- [Tests on a real iPhone](#tests-on-a-real-iphone)
  - [How it works](#how-it-works)
  - [Browser tests that the phone skips](#browser-tests-that-the-phone-skips)
- [Checks by hand on a phone](#checks-by-hand-on-a-phone)
  - [Two persons on one phone](#two-persons-on-one-phone)
  - [Notifications](#notifications)
  - [Sealed alerts](#sealed-alerts)
  - [What the alerts show](#what-the-alerts-show)
  - [Passkeys and Private tabs](#passkeys-and-private-tabs)
- [Argon2id on slower devices](#argon2id-on-slower-devices)

## Overview

All the tests run in Docker containers that this checkout builds. You do not install software on the host. The only
exception is the test on a real iPhone. This test must have two tools on the Mac (see
[Tests on a real iPhone](#tests-on-a-real-iphone)).

To build, you must sign in to the registry of Docker's hardened images: `docker login dhi.io`. The README gives the
details ([Run project locally](./README.md#run-project-locally)).

### The kinds of tests

- **Server tests:** the Django tests of the server, with the shared wire vectors and rule vectors. These tests use a
  real SQLite file and a real Valkey server.
- **Unit tests of the app:** the Node tests in `client/test/`. These tests include the same shared vectors as the
  server tests.
- **Engine tests:** the engine of the app in Node, against a real server. One test file uses a server that gives
  incorrect data about the log, the keys and the invites. These tests are also in `client/test/`, but they run only
  when a server is available.
- **Browser tests:** the app in Chromium, Firefox and WebKit, with Playwright, against a real server (`client/e2e/`).
- **Lint and docs:** Ruff, ty, TypeScript, Oxlint, oxfmt, the dependency audits, the deployment checks of Django, and
  the check of the doc comments.
- **Tests on a real iPhone:** the unit tests, the engine tests and the browser tests in the Safari of an iPhone.
- **Checks by hand:** the checks on a phone that a script cannot do, for example a real tap on a button.

### The commands

| Command | What it runs |
| --- | --- |
| `bin/test` | The server tests, with a Valkey server next to them |
| `bin/npm test` | The unit tests of the app (the engine tests skip, because there is no server) |
| `bin/e2e` | A real server, then the engine tests, the first sync on a slow CPU, and the browser tests |
| `bin/lint` | Lint, types, security rules, dependency audits and the deployment checks of Django |
| `bin/docs` | The check of the doc comments, in the form that [STYLE.md](./STYLE.md) gives, and the check of the text of the docs |
| `bin/device` | The tests on a real iPhone, through USB, from a Mac |
| `bin/run <command>` | A command in the build image of the server, for example `bin/run python3 manage.py test` |
| `bin/npm <args>` | npm, npx or node for the app, in Docker's hardened Node image. With `DIR=docs-site`, for the user guide |

The other commands use `bin/run` and `bin/npm`. `bin/npm` puts the packages of the app in `client/node_modules`. It
does not run install scripts. Before the first test of the app, run `bin/npm ci` one time.

### What CI runs

The workflow `.github/workflows/ci.yml` runs on each pull request and on each push to `main`. It has these jobs:

- **tests:** `bin/test`, then `bin/npm ci` and `bin/npm test`.
- **e2e:** `bin/e2e`. If a browser test fails, CI keeps its trace and its page snapshot for 7 days, as `e2e-results`.
- **lint:** `bin/lint`.
- **docs:** `bin/docs --strict --list`. A function without a full doc comment stops the build. A semicolon, a
  contraction or a British spelling in the docs also stops the build. The summary of the run shows the totals and the
  number of sentences with more than 25 words. These sentences do not stop the build.
- **boot:** builds the real runtime image and starts the full stack with `docker compose`. Then it makes sure that the
  server sends a response, that the web container can use Valkey, and that Litestream makes replicas. It also makes
  sure that the server sends the user guide at `/docs/`, in its sandbox.
- **reproducible:** builds the image two times and compares the two images (`bin/reproduce`).
- **secrets:** uses gitleaks to find secrets in the history of the repository.

The workflow `.github/workflows/pages.yml` builds the site of GitHub Pages: the user guide of each release and of
`main`, and the list of releases. It runs on a pull request that changes the guide, `docs-site/`, the `Dockerfile` or
the workflow. On a pull request, it only builds the site. After a push to `main`, it also publishes the site
([RELEASING.md, "The public site"](./RELEASING.md#the-public-site)).

The workflow `.github/workflows/security.yml` runs each week, and a maintainer can also start it by hand. Its job
`audit` runs `bin/lint`, which includes the audits of the dependencies. Its job `secrets` runs gitleaks. Thus, it finds
a new advisory also when the code does not change.

CI does not run the tests on a real iPhone or the checks by hand. Before a change that has an effect on the phone, do
these tests and checks. Examples are changes to the service worker, notifications, storage or passkeys.

## Server tests

```sh
bin/test                                  # all the server tests
bin/test workspaces                       # one app
bin/test push.tests                       # one module
bin/test push.tests.SomeTests.test_name   # one test case
```

`bin/test` runs `python3 manage.py test --parallel 1` in the build image, which is the same image that CI uses.
`bin/test` sends its arguments to `manage.py test`. Thus, a test label runs a part of the test suite.

`bin/test` also starts a Valkey server for the tests:

1. It reads the Valkey image from `compose.yaml`. Thus, the tests use the same image as the stack.
2. It makes a Docker network for this run. It starts Valkey on this network, with a limit on CPU and memory.
3. It gives the address of Valkey to the tests in `TALLYBOUND_TEST_REDIS_URL`. Thus, the test of the live stream with
   Valkey runs each time.
4. At the end, it removes Valkey and the network. It also does this if the tests fail or if you stop them.

## Client tests, browser tests, lint and docs

### Unit tests of the app

```sh
bin/npm ci                                               # one time, and after a change to client/package-lock.json
bin/npm test                                             # all the unit tests
bin/npm node --test test/money.test.ts                   # one file
bin/npm node --test --test-name-pattern='rupee' test/money.test.ts   # the tests whose names match
```

The paths start at `client/`, because `bin/npm` runs in that folder. The engine tests skip with the message "needs a
server: run bin/e2e". `bin/e2e` gives them a server.

### End-to-end tests

```sh
bin/e2e                                   # all of it, in Chromium, Firefox and WebKit
bin/e2e --project=webkit                  # one browser
bin/e2e --project=chromium e2e/app.spec.ts    # one file in one browser
bin/e2e --project=chromium -g 'snapshots'     # the tests whose names match
```

`bin/e2e` does these steps in sequence:

1. It builds the app, with the component gallery. Thus, the gallery also runs with the real content security policy.
   It also builds the user guide into `docs-site/dist`. Thus, the guide runs with the real headers of the server.
2. It starts the end-to-end server in the build image, on `http://localhost:8000`. The browser tests must have a
   secure context, and `localhost` is a secure context.
3. It runs the engine tests in Node, with `engine.test.ts` and `lying_server.test.ts`.
4. It runs `timing.test.ts` on a quarter of a CPU. This test does the first sync of a new device, with 3,000 entries,
   on a CPU that is four times slower.
5. It runs the browser tests in the Playwright image. It sends all other arguments to `playwright test`.

The Playwright image follows the version of `@playwright/test` in `client/package.json`, because its browsers must
agree with the npm package. The first run downloads this image, and the image is large.

If a browser test fails, `bin/e2e` puts its trace in `e2e-results/`. To open the trace, use
`npx playwright show-trace`. The log of the server also shows, but without the requests that passed or that the server
refused (each status 2xx, 3xx and 4xx).

Some browser tests run only in Chromium, because they use tools that only Chromium has in Playwright. Examples are the
virtual authenticator for passkeys and the tool that replaces the push service. Each of these tests has a `test.skip`
that gives the cause.

`bin/e2e` starts a server and some browsers. Thus, it uses a large quantity of memory. When you change code, first run
the unit tests and the browser tests in one browser. At the end, run all of `bin/e2e`.

### Lint

```sh
bin/lint
```

`bin/lint` runs the checks in sequence, as CI does:

- For the server: `ruff check`, `ruff format --check`, `ty check`, `uv audit` and `manage.py check --deploy`.
- For the app: `tsc` (the app and its tests), Oxlint, oxfmt, `tools/check_names.ts` and `npm audit`.
- For the user guide: `npm audit` of the packages in `docs-site/`.

To run one check, run its line from `bin/lint`. Run the server checks with `TARGET=dev`, for example
`TARGET=dev bin/run ruff check .`.

### Doc comments and the text of the docs

```sh
bin/docs            # report the doc comments that are missing or incomplete, and the problems in the text, and exit 0
bin/docs --strict   # exit 1 if a doc comment is missing or incomplete, or if the text has a problem, as CI does
bin/docs --list     # also list each function without a full doc comment, and each sentence of more than 25 words
```

The text check examines the Markdown files and the MDX files that git tracks. It finds semicolons, contractions and
British spellings, and it counts the sentences with more than 25 words. [STYLE.md](./STYLE.md) gives the form of a doc
comment and the rules of the text check ("The checks: bin/docs").

The build of the user guide (`DIR=docs-site bin/npm run build`) also does a check. It stops if a page is not in
`user-docs/sidebar.json`, or if `sidebar.json` lists a page that is not there.

## Tests on a real iPhone

`bin/device` runs the tests of the app in the Safari of an iPhone. A USB cable connects the iPhone to a Mac. The test
server runs on the Mac. You do not install software on the phone.
[client/device/README.md](./client/device/README.md) gives the set-up for the Mac and the phone. Before the first
run, do that set-up one time.

```sh
bin/device tests                 # the unit tests and the engine tests, in the Safari of the phone
bin/device tests money,wire      # some files
bin/device tests money 'rupee'   # some files, and a regular expression for the test names
bin/device browser               # the browser tests, with the phone as the first person
bin/device check argon           # the time of Argon2id on the phone, and its memory ceiling
bin/device check intl            # how Intl on the phone writes currencies
```

Before a run, unlock the phone. Then put Safari in front. Set Auto-Lock to off until the tests stop.

### How it works

- **Web Inspector over USB:** `ios_webkit_debug_proxy` connects to Web Inspector on the phone. If it does not run,
  `bin/device` starts it. This method does not use WebDriver. Thus, it also works on iOS versions that the WebDriver
  of Safari on the Mac cannot control.
- **Certificates:** the app must have a secure context, and the phone cannot get to `localhost` on the Mac. Thus, the
  test server uses HTTPS at the `.local` name of the Mac. The first run of `bin/device` makes a certificate with
  `mkcert`, and then it stops. Before the next run, install the root certificate of `mkcert` on the phone. Then set
  full trust for it.
- **The server and the proxy:** `bin/device` starts the end-to-end server in Docker, on port 8443.
  `client/device/proxy.mjs` is in front of it. The proxy ends HTTPS, as the reverse proxy does in production. It also
  has test controls, for example "make the phone offline" and "hold back a request".
- **The driver:** through Web Inspector, `client/device/drive.mjs` finds the Safari tab that is on the screen. Then it
  opens the test server in that tab and runs a module there.
  - With `tests`, the module is the bundle of the Node tests (`client/device/build.ts`). The bundle contains code that
    replaces `node:test` and `node:assert/strict`.
  - With `check <name>`, the module is `client/device/<name>.ts`. The module exports a function `run`, and the driver
    prints its result as JSON.
- **The browser tests:** `client/device/pw/prepare.ts` copies the files of `client/e2e/` into `client/device/pw/out/`.
  In each test, the first person is Safari on the phone. All other persons are Playwright's WebKit on the Mac.
- **A new origin:** `bin/device` starts a new server for each run, with no data. But Safari keeps the data of each
  origin, and a tab from an earlier build can hold the lock of the app. If the app waits at its logo, close the
  Tallybound tabs in Safari. As an alternative, set `TALLYBOUND_DEVICE_PORT` to a different port. A new port is a new
  origin, with no kept data.

To add a one-off check, add a module to `client/device/` that exports `run`. Then add the module to the entry points
in `client/device/build.ts`.

### Browser tests that the phone skips

The phone skips some browser tests. There are two groups.

**Tests that need Chromium's tools.** These tests skip in all browsers other than Chromium. Thus, they also skip on
the phone:

- Passkeys: these tests must have the virtual authenticator of Chromium. On a phone, a passkey must have Face ID.
- Notifications: these tests must have the tool that replaces the push service. On a phone, push must have the app on
  the Home Screen and a real tap.

Do these checks by hand (see [Checks by hand on a phone](#checks-by-hand-on-a-phone)).

**Tests that a phone cannot run as they are.** The list `NOT_ON_A_PHONE` in `client/device/pw/prepare.ts` gives
these tests and the cause for each. In each test, the app works as its design tells:

- A private window: this test must have a different browser profile, and Web Inspector controls the one Safari of the
  phone.
- The SQL console: it is only for screens with a width of 900 px or more. A phone has a smaller width.
- The command palette: the test is for a screen height that is different from the height of the phone.
- Snapshots, Backups: on an iPhone, the screen shows "this phone", but the test looks for the words for a laptop.

Some tests skip in browsers other than Chromium only because they use the tools of Playwright. The phone runs these
tests, because the proxy does the same work: it goes offline, or it holds back a download. The list `PLAYWRIGHT_ONLY`
in `prepare.ts` gives them. If you change the message of a skip or the name of a test in `client/e2e/`, update the
lists in `prepare.ts`. If you do not update them, `prepare.ts` stops with an error.

## Checks by hand on a phone

For some functions of the app, a person must be at the phone. Before a change to notifications, the service worker,
storage or passkeys, do these checks. During these checks, the driver can do the steps in the page through Web
Inspector. The tester does only the steps that the driver cannot do.

### Two persons on one phone

1. Open the test server in Safari.
2. Tap Share. Then tap **Add to Home Screen**.
3. Open Tallybound from the Home Screen. Then sign up as the first person.
4. In a Safari tab, sign up as the second person.

A web app on the Home Screen and Safari do not use the same storage. Thus, one phone can have two persons: one in the
Home Screen app and one in a Safari tab.

Safari and the Home Screen app cannot both stay active: iOS suspends the one that is in the background. Web Inspector
cannot get to the page of a suspended app, because the page does not give a response. Thus, when the driver must use
an app, the tester must put that app in front.

### Notifications

To set notifications to on, a person must tap the button in the app. Then the person must tap **Allow** in the prompt
of iOS. A click from a script does not subscribe the device to push. This is also true if the person gave the
permission before. The browser must get a user gesture.

The Home Screen app gets notifications. A Safari tab on iOS does not get notifications.

Apple's push service refuses a server that has no public HTTPS name, for example a `.local` name. Such a
server must set `VAPID_SUBJECT` ([README](./README.md#settings)). `bin/device` sets it.

### Sealed alerts

The server keeps a sealed alert (for example, about a debt or an entry) as a reminder. A periodic Celery task,
`push.tasks.send_due_reminders`, sends the reminders that are due. In the full stack, the `worker` service runs Celery
with its beat scheduler.

The test server of `bin/device` has no Celery beat. Thus, it sends the reminders only when you run the task. For
example:

```sh
docker exec tallybound-device-server python3 manage.py shell -c "from push import tasks; tasks.send_due_reminders()"
```

With this procedure, you can control the time of the alert:

1. Put Safari in front. Then do the step in the app that makes the alert.
2. Put the Home Screen app in front, or close it.
3. To send the alert, run the task.

### What the alerts show

- **Join and membership alerts** show text that does not change. A key is not necessary for these alerts.
- **A sealed alert** shows its decrypted text only if a Tallybound window is open to read it. The service worker holds
  no keys. Thus, it tells an open window to decrypt the alert.
- **If no window is open,** a sealed alert shows the general "news" text. This is the design, not an error.
- **An alert that the server sends again** shows the general text. The replay guard refuses an alert that the
  device saw before.

[protocol.md](./protocol.md) gives the design of notifications and of the replay guard.

### Passkeys and Private tabs

Do these checks by hand:

- **Passkeys:** add a passkey with Face ID. Then sign in with it. Make sure that a new device stays locked until a
  different device approves it.
- **A Private tab:** open the app in a Private tab in Safari. Make sure that the app works.

## Argon2id on slower devices

The app stretches each password with Argon2id. A change to its cost changes the time of sign-in on each device.
`bin/device check argon` measures the time on an iPhone. If you do not have a slower device, you can estimate its
time on a desktop:

1. Write a small entry file that imports `stretchPassword` and `ready` from `client/src/wire.ts`, and measures the
   time of a call.
2. Bundle it into one script: `bin/npm exec -- esbuild <entry> --bundle --format=iife --outfile=<bundle>`.
3. In the Playwright image, open an empty page in Chromium. Then add the bundle with `page.addScriptTag`. A server is
   not necessary for this test.
4. Open a CDP session for the page. Send `Emulation.setCPUThrottlingRate` with a rate of 4, and then with a rate of 6.
   These rates make the CPU four or six times slower.
5. For each rate, measure the time in the page.
6. Scale the times by the ratio of the Geekbench single-core scores of the two devices.

Give the container one CPU, because Argon2id in the app uses one thread. After the test, remove the entry file and
the bundle.

First, do the measurement with no throttling. To calibrate the method, compare the result with a device that you know.

This method does not test the memory limits of a device. A browser on a device with a small memory can refuse a large
memory setting for Argon2id. To test that limit, use a real device, for example on a cloud service of real devices.
