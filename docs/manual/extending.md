# Add a new part

This page tells how to add a new part to tallybound. The sections below give each type of part. Each section gives a commit that did the same work before. It also gives the files that a change touches, in sequence, with the tests and the docs.

- [Before you add a part](#before-you-add-a-part)
- [A screen](#a-screen)
- [A record type](#a-record-type)
- [An API endpoint](#an-api-endpoint)
- [A rule](#a-rule)
- [A notification](#a-notification)
- [A background job](#a-background-job)
- [A management command](#a-management-command)
- [A setting](#a-setting)
- [A component](#a-component)
- [A check on a phone](#a-check-on-a-phone)

To see a precedent, run `git show --stat <commit>`. Then read the diff of each file: `git show <commit> -- <path>`.

## Before you add a part

- **Get agreement first.** A new screen has a mock-up that the owner agreed to ([design.md, "Where the design system lives"](../../design.md#where-the-design-system-lives)). A change to the protocol or to the data on the server must also have agreement ([The rules that a change must keep](design-rules.md)).
- **Know where the code goes.** [The map of the code](code-map.md) gives each folder and module. [How data moves](data-flow.md) gives the path from a screen to the server and to the other devices.
- **Use the short loop.** [The daily loop](daily-loop.md) tells which tests to run while you work, and which checks to run before a push.
- **Write the docs in the same pull request.** [Work on the docs, "Which docs to change"](docs-work.md#which-docs-to-change) gives the docs for each type of change.

## A screen

**Precedents:** `6f50292` (the command palette), `cf1ec92` (the SQL console), `61fdbfd` (the screen of debts).

**Goal:** add a screen that has its own path in the app.

**Before you start:** the owner agreed to a mock-up of the screen in `design/mockups/index.html`.

**Steps:**
1. Write the screen in a new file, `client/src/ui/screens/<name>.ts`. Export a function that takes the `App` and gives a Lit `TemplateResult`.
2. Keep the state of the screen with `screenState` from `client/src/ui/util.ts`. The state stays while the path stays the same.
3. Get data from the engine with `call` from `client/src/ui/util.ts`.
4. If the screen uses a new engine method, add the method to `client/src/engine.ts`.
5. Add the name of that method to `CALLS` in `client/src/worker.ts`. A page cannot use a method that is not in this list.
6. If a second run of the method causes no problem (for example, a read), also add it to `SAFE_AGAIN` in `client/src/worker.ts`.
7. Add the route to `ROUTES` in `client/src/ui/screens/shell.ts`, with a regular expression, a `title` and the `render` function. A primary tab goes in `MAIN`, with its number key.
8. Add the screen to the list `screens` in `client/src/ui/palette.ts` if a person can open it from the command palette.
9. Use the components of `client/src/ui/base.css`. Put a style that only this screen uses in `client/src/ui/app.css`, with the tokens of `client/src/ui/tokens.css`.
10. Put shared words and formats in `client/src/ui/words.ts`.
11. Add a browser test to `client/e2e/screens.spec.ts`. Find the elements by their text and role.
12. If a phone cannot run the test, add it with its cause to `NOT_ON_A_PHONE` in `client/device/pw/prepare.ts`.
13. Run `bin/npm test`, then `bin/e2e --project=chromium -g '<name of the test>'`.
14. Add a line to `CHANGELOG.md`.
15. Add a page to the user guide, or change a page ([Work on the docs, "Change a page of the user guide"](docs-work.md#change-a-page-of-the-user-guide)).

**Result:** the path opens the screen in the app, also after a reload. The browser test passes in the 3 browsers.

**If it fails:**
- **A reload of the path gives 404:** the server sends the page of the app only for a path with no dot that does not start with `api/`, `assets/`, `gallery/` or `docs` (`server/tallybound/urls.py`). Use a path with no dot.
- **The engine refuses the method with an error:** the method is not in `CALLS` in `client/src/worker.ts`.
- **The gallery test or the console shows a CSP error:** the screen has a `style=""` attribute or a `data:` URL. Set a value that changes at run time through `element.style`.
- **A different test fails after you add a link:** a test finds links by a part of their name. Give the new link a name that does not contain the name of a different link ([STYLE.md, "Product copy"](../../STYLE.md#product-copy)).

The types of `call` come from the engine: `client/src/tallybound.ts` makes them from the public methods of `Engine`. Thus you do not write a type for a new method.

## A record type

**Precedents:** `61fdbfd` (debts and settlings, content rules version 16), `e44baff` (stickers), `7942b77` (exports, version 25).

**Goal:** add a new type of synced record, for example a new type of entry.

**Before you start:**
- Read [Changes to data and formats, "The content rules"](data-changes.md#the-content-rules). A new type is a new rules version.
- Select the roles that can write the type. If spenders can write it, the control rules change too.

**Steps:**
1. Add the type to `ENTITIES` in `client/src/content.ts`, with `since` set to the new version, its fields and its `check`.
2. Increase `RULES_VERSION` in `client/src/content.ts` and `MAX_RULES_VERSION` in `server/tallybound/settings.py` to the same number.
3. If the type is an entry, add it to the lists of `content.ts` that apply, for example `ENTRY_TYPES`, `ALERTED_ENTRY_TYPES` and `RESTORABLE`.
4. If spenders can write the type, add its scopes to `SPENDER_SCOPES` in `client/src/rules.ts` and to `ROLE_PRESETS` in `server/workspaces/projection.py`.
5. If you changed the scopes, write the rule vectors again: `bin/run python3 -m tools.make_rule_vectors`.
6. Put the pure calculations in a new module, for example `client/src/debts.ts`, with a unit test in `client/test/`.
7. Add the engine methods that add, change and delete the record in `client/src/engine.ts`. Read the state through `client/src/workspace.ts`.
8. Add the new methods to `CALLS` in `client/src/worker.ts`, and the reads to `SAFE_AGAIN`.
9. Add or change the screens: the sheet that adds the record, its rows in the Log (`client/src/ui/screens/log.ts`) and its history.
10. If the record has history, add its type to the regular expression of the history path in `client/src/ui/screens/shell.ts`.
11. If the record must show in the SQL console and the exports, add it to `SCHEMA` in `client/src/exports.ts` ([Changes to data and formats, "The console schema"](data-changes.md#the-console-schema)).
12. If members must get a notification, do [A notification](#a-notification).
13. Add tests: the rules in `client/test/content.test.ts`, the engine in `client/test/engine.test.ts`, the screens in `client/e2e/screens.spec.ts`.
14. Write the paragraph of the new rules version in protocol.md, and the scopes in "Roles and scopes" if they changed.
15. Write the decisions in `build.md` and a line in `CHANGELOG.md`.
16. Run `bin/test`, `bin/npm test` and `bin/e2e`.

**Result:** a member with the correct role adds the record on one device, and the other devices show it after sync. A member without the scope gets `not_allowed`.

**If it fails:**
- **The server refuses the change with `rules_too_new`:** `MAX_RULES_VERSION` is less than `RULES_VERSION`.
- **The server refuses the change with `not_allowed`, but the device accepts it:** the scopes in `projection.py` and in `rules.ts` are different. Make them the same, then write the rule vectors again.
- **The change shows under "needs attention" with `unknown_entity_type`:** the change has a rules version below the `since` of the type.

## An API endpoint

**Precedents:** `bc3a68c` (`/api/v1/status`), `af743c4` (the snapshots endpoints), `04ee8a7` (reminders).

**Goal:** add a JSON endpoint to the server and use it from the engine.

**Before you start:** make sure that the server can do the work with only the envelope and metadata. The server never reads content ([protocol.md, "What the server admin can still see and do"](../../protocol.md#what-the-server-admin-can-still-see-and-do)).

**Steps:**
1. Write the view in `server/<app>/views.py` with the decorator `@api(methods=(...))` from `server/tallybound/http.py`.
2. Keep `auth=True`, unless the endpoint is for a person who is not signed in.
3. Read each field of the body with `field()` or `key32()` from `server/tallybound/http.py`.
4. For a workspace, get the membership first with `_membership` (`server/workspaces/views.py`).
5. For a sensitive action, use `require_recent_reauth` (`server/accounts/views.py`) ([protocol.md, "D6"](../../protocol.md#d6-sensitive-actions-need-the-password-or-a-passkey-again)).
6. For an endpoint that a person can use to try many values, add `rate_limit` with a new bucket name.
7. Raise `ApiError(status, code, message)` for each error, with a stable code and a message in STE.
8. Add the path to `server/<app>/urls.py`. All the paths of the API start with `api/v1/` (`server/tallybound/urls.py`).
9. Add server tests in `server/<app>/tests.py`. Use the `Member` class and `post` from `server/tallybound/testing.py`.
10. Test the refusals: a user who is not signed in (`not_signed_in`), a user who is not a member, and `reauth_required` with `stale_reauth`.
11. To test CSRF, use a test client with `enforce_csrf_checks=True`, as `server/accounts/test_devices.py` does.
12. In the engine, send the request with `this.post(...)` or through `this.api` (`client/src/api.ts`). Use `upload` and `download` of `Api` for a file.
13. Read the response with the readers of `client/src/check.ts`.
14. Run `bin/test`, `bin/lint` and `bin/e2e`.

**Result:** the server tests pass. The engine tests, which run on a real server in `bin/e2e`, use the endpoint.

**If it fails:**
- **The engine gets 403 with a CSRF error:** the request is the first request that changes data, and the client does not have a token at this time. `Api.request` gets a token with `setup` first. Send the request through `Api`.
- **A rate-limit test does not fail in `bin/e2e`:** `settings_e2e.py` turns the limits off. Test the limit in the server tests.
- **The view gets `request.data` as `{}`:** the decorator has `json_body=False`, or the request is a GET.

## A rule

A rule is a content rule or a control rule. [Changes to data and formats](data-changes.md) gives the two procedures:
- **A content rule** (only devices examine it): [Change a content rule](data-changes.md#change-a-content-rule). Precedent: `68054e7`, which added `last_day` under version 27.
- **A control rule, or a new scope** (the server and the devices examine it): [Change a control rule](data-changes.md#change-a-control-rule). Precedent: `cf1ec92`, which added the scope `console:create` and its rule vectors.

## A notification

There are two types of notification. Select the type from what the server can see.

| Type | When | Who writes the words | Precedent |
| --- | --- | --- | --- |
| A notification from the server | The server sees the change in the log or in a request, for example a join request | The service worker, with a fixed text and no names | `09b1a16`, `be84e7e` |
| A sealed alert from a device | Only devices can read the change, for example a debt that names a member | The device of the recipient, from its own copy of the workspace | `61fdbfd` |

[protocol.md, "Push notifications"](../../protocol.md#push-notifications) gives the design of the two types.

### A notification from the server

**Goal:** send a notification with a fixed text when the server sees a change.

**Before you start:** the text must not hold a name, an amount or other content.

**Steps:**
1. In the server code that sees the change, add `alerts.after_commit("<kind>", user_ids, except_device=...)` (`server/push/alerts.py`).
2. Add the text for `<kind>` to `TEXTS` in `client/src/sw.ts`. The service worker shows the general text for a type that is not in the list.
3. If the Notifications screen must show the notification, record it on the device with `notify` in `client/src/engine.ts`.
4. Add a `case` for the type to `noteRow` in `client/src/ui/words.ts`.
5. Add a server test that the notification goes to the correct users, as the tests for `entry-changed` in `server/workspaces/tests.py` do.
6. Write the kind in protocol.md, "Push notifications".
7. Do the check by hand on a phone ([TESTING.md, "Notifications"](../../TESTING.md#notifications)).

**Result:** a phone with the app on its Home Screen shows the text of `TEXTS` when the change occurs.

### A sealed alert from a device

**Goal:** tell a member about a change that only devices can read.

**Before you start:** read [TESTING.md, "Sealed alerts"](../../TESTING.md#sealed-alerts) and ["What the alerts show"](../../TESTING.md#what-the-alerts-show).

**Steps:**
1. In the engine method that makes the change, collect the alerts as `{to, what}` and send them with `sendAlerts` (`client/src/engine.ts`).
2. Write the words in a function in `client/src/alerts.ts`, for example `debtText`. The recipient writes the words from its own copy.
3. Make `alertText` in `client/src/engine.ts` use that function for the type.
4. If the Notifications screen must show it, add a `case` to `noteRow` in `client/src/ui/words.ts`.
5. Add a unit test of the words in `client/test/`, and an engine test that the recipient gets the alert.
6. Do the check by hand on a phone, with `send_due_reminders` ([TESTING.md, "Sealed alerts"](../../TESTING.md#sealed-alerts)).

**Result:** the recipient sees the words when a tallybound window is open. With no window open, the phone shows the general text of the service worker.

**If it fails:**
- **The phone shows the general text:** no tallybound window was open to decrypt the alert, or the alert was a replay. This is the design ([TESTING.md, "What the alerts show"](../../TESTING.md#what-the-alerts-show)).
- **The recipient gets nothing:** the recipient has no device that can get push, or the server did not get the alerts. Read [Find the cause of a problem, "Push and reminders"](debugging.md#push-and-reminders).

## A background job

**Precedent:** `e93efce` (the daily `prune` job).

**Goal:** run a job on the server at fixed times.

**Before you start:** the job must be safe to run two times. It must work in batches if it can find many rows.

**Steps:**
1. Write the job in `server/<app>/tasks.py` as a function with `@shared_task`. Celery finds `tasks.py` in each app (`server/tallybound/celery.py`).
2. Add an entry to `CELERY_BEAT_SCHEDULE` in `server/tallybound/settings.py`, with the dotted name of the task and the interval in seconds.
3. Write a server test that runs the function directly, as `test_finished_requests_are_pruned_long_after` in `server/workspaces/test_relay.py` does.
4. Run `bin/test`.

**Result:** in the full stack, the `worker` service runs the job at each interval (`celery … worker --beat` in `compose.yaml`).

**If it fails:**
- **The job does not run in the full stack:** look at the log of the worker: `docker compose logs worker`. The name in `CELERY_BEAT_SCHEDULE` must agree with the module and the function.
- **The job does not run in `bin/device` or `bin/e2e`:** these servers have no Celery beat. Run the job by hand, as [TESTING.md, "Sealed alerts"](../../TESTING.md#sealed-alerts) shows.

In the tests, and in a server without `REDIS_URL`, Celery runs each task in the process that starts it (`CELERY_TASK_ALWAYS_EAGER`).

## A management command

**Precedent:** `server/accounts/management/commands/signups.py`, with its test `test_signups_switch` in `server/accounts/tests.py`.

**Goal:** give the server admin a command for the console.

**Before you start:** the command must not show the data of a person. The server cannot read it ([README.md, "Server admin commands"](../../README.md#server-admin-commands)).

**Steps:**
1. Make `server/<app>/management/commands/<name>.py`, with a `Command` class that extends `BaseCommand`.
2. Give the class a `help` text, and doc comments on `add_arguments` and `handle` ([STYLE.md, "Python: Sphinx fields"](../../STYLE.md#python-sphinx-fields)).
3. Write the output with `self.stdout.write`, in STE.
4. Write a test with `call_command`, as `run_command` in `server/accounts/tests.py` does.
5. Run it on your computer: `bin/run python3 manage.py <name>`. The data folder of `bin/run` is empty.
6. Add the command to [README.md, "Server admin commands"](../../README.md#server-admin-commands), with the form `docker compose exec web python3 manage.py <name>`.
7. Run `bin/test`, `bin/lint` and `bin/docs --strict`.

**Result:** the test passes, and the README shows the command.

**If it fails:** if Django does not find the command, make sure that the folders `management/` and `management/commands/` each have an `__init__.py`.

## A setting

**Precedents:** `cf1ec92` (`TALLYBOUND_SQL_CONSOLE`), `9192605` (`TALLYBOUND_DATA_PATH` and `TALLYBOUND_BIND_ADDRESS` in `compose.yaml`), `fa62ffc` (`VAPID_SUBJECT`).

**Goal:** give server owners a setting, with a default that is correct for most servers.

**Before you start:** make sure that a setting is necessary. A server owner can set each setting incorrectly.

**Steps:**
1. Read the environment variable in `server/tallybound/settings.py`, with a default: `os.environ.get("<NAME>", "<default>")`.
2. For a yes or no value, use the form of the other settings: `.lower() == "true"`.
3. If the app must know the value, add it to the response of `setup` in `server/accounts/views.py`.
4. Test each value with `override_settings` in the server tests.
5. If `bin/e2e` or `bin/device` must use a value that is not the default, add `-e <NAME>=<value>` to their `docker run` lines.
6. Look at `compose.yaml`. The `web` and `worker` services get each variable of `.env` through `env_file`. Change `compose.yaml` only if Compose itself uses the value, for example in `ports` or `volumes`.
7. Add a row to the table in [README.md, "Settings"](../../README.md#settings): the name, the default and what it does.
8. If a server owner must do a step, change DEPLOYING.md and put the step first in the `CHANGELOG.md` line.
9. Run `bin/lint`. It runs `manage.py check --deploy` with `TALLYBOUND_URL=https://tallybound.example.test`.
10. Run `bin/test`, and start the full stack with the setting: `docker compose up -d --build`.

**Result:** the server starts with the default and with the new value. The README table lists the setting.

**If it fails:**
- **`check --deploy` fails in `bin/lint`:** the default makes the server less safe. Change the default, or correct the warning.
- **A change to a setting is not compatible with earlier servers:** this is a major version ([RELEASING.md, "Choose the version"](../../RELEASING.md#choose-the-version)).

## A component

**Precedents:** `e44baff` (the stickers, with their CSS and gallery examples), `5eb2888` (the icons from Lucide).

[design.md, "Where the design system lives"](../../design.md#where-the-design-system-lives) gives the files and the rules. This section gives only the steps.

### Add a component

**Goal:** add a component that each screen can use.

**Before you start:** the component is in a mock-up that the owner agreed to.

**Steps:**
1. Write its CSS in `client/src/ui/base.css`. Use only the tokens of `client/src/ui/tokens.css`.
2. Add an example of each state to `client/gallery.html`.
3. Add an entry to [design.md, "Components"](../../design.md#components).
4. Open the gallery: `bin/gallery`, then `http://localhost:8001/gallery/`. Look at the two themes and the accents.
5. Run the gallery test: `bin/e2e --project=chromium e2e/gallery.spec.ts`. It fails on a CSP violation.

**Result:** the gallery shows the component in each state, and the gallery test passes.

### Add a color, an icon or an illustration

**Goal:** add a token or an asset.

**Before you start:** read [design.md, "Color"](../../design.md#color) and [design.md, "Illustrations"](../../design.md#illustrations).

**Steps:**
1. **A color:** change `client/src/ui/tokens.css`, with a light and a dark value. If persons see its name, change `client/src/ui/colours.ts` too. Run `bin/npm test` (`test/tokens.test.ts`).
2. **A group color:** a group color is also a content rule (`GROUP_COLOURS` in `client/src/content.ts`). Do [Change a content rule](data-changes.md#change-a-content-rule) too.
3. **An icon:** import the SVG from `lucide-static/icons/<file>.svg` in `client/src/ui/elements.ts`. Add it to `ICONS` with a short name. Use it as `<ib-icon name="<name>">`.
4. **An icon that is not in Lucide:** put the SVG in `client/assets/icons/`, with its license in `client/assets/icons/README.md`.
5. **An illustration:** put the SVG in `client/assets/illustrations/`. Import it in `client/src/ui/elements.ts` and add it to `ILLUSTRATIONS`.
6. Add the new item to `client/gallery.html`, then run the gallery test.

**Result:** the gallery shows the new item. `build.ts` loads each SVG as text, thus the item does not use a `data:` URL.

**If it fails:** if the icon does not show, the name in the HTML is not a key of `ICONS`. The element shows nothing for a name that it does not know.

## A check on a phone

[TESTING.md, "How it works"](../../TESTING.md#how-it-works) tells how to add a one-off check: a module in `client/device/` that exports `run`. These facts are not in TESTING.md:
- **No change to `client/device/build.ts` is necessary.** It builds each `.ts` file in `client/device/` other than `build.ts` as a check.
- **Arguments:** `bin/device check <name> '<JSON>'` gives the JSON to `run` as its argument (`client/device/drive.mjs`).
- **The output:** the driver prints `{"ok": <result>}` or `{"error": "<stack>"}`. Thus the result of `run` must be data that `JSON.stringify` can write.
- **A check that never ends:** the driver waits until `run` gives a result. Stop it with Ctrl-C.
- **A test file that uses Node modules:** add it to `NODE_ONLY` in `client/device/build.ts`. The phone cannot run it.

**Precedents:** `client/device/argon.ts` and `client/device/intl.ts`, from `9105d66`.

For a check that a person must do at the phone, add a section to [TESTING.md, "Checks by hand on a phone"](../../TESTING.md#checks-by-hand-on-a-phone). Give the steps that the tester does, and the steps that the driver can do.
