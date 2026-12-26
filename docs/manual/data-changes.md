# Changes to data and formats

This page tells how to change the data that Tallybound keeps and the formats that it sends. Each change on this page can break the data of persons, or make devices give different results. Thus each procedure tells which tests and which docs must change together.

- [Before each change](#before-each-change)
- [Server models](#server-models)
- [The databases on the device](#the-databases-on-the-device)
- [The content rules](#the-content-rules)
- [The control rules](#the-control-rules)
- [The wire format](#the-wire-format)
- [The console schema](#the-console-schema)

## Before each change

Read these sections first. They give the rules that this page applies:
- [RELEASING.md, "After the first deployment"](../../RELEASING.md#after-the-first-deployment): after the first deployment, each change must keep the data of persons.
- [RELEASING.md, "Choose the version"](../../RELEASING.md#choose-the-version): a change that devices of earlier versions cannot read, or that a server owner must do a step for, is a major version.
- [protocol.md, "Validity: the same answer on every device"](../../protocol.md#validity-the-same-answer-on-every-device): the server and all devices must give the same verdict for the same log.
- [CONTRIBUTING.md, "What should I know before I get started"](../../CONTRIBUTING.md#what-should-i-know-before-i-get-started): the protocol is the contract.

| Change | Where | Version step | Shared vectors |
| --- | --- | --- | --- |
| A server model | `server/<app>/models.py` | A Django migration | No |
| A table on the device | `client/src/storage.ts` | A new step at the end of `DEVICE_SCHEMA` or `WORKSPACE_SCHEMA` | No |
| A content rule | `client/src/content.ts` | `RULES_VERSION` and `MAX_RULES_VERSION` | No (only devices examine content) |
| A control rule or a scope | `server/workspaces/projection.py` and `client/src/rules.ts` | Possibly `RULES_VERSION`, if a preset role changes | `spec/vectors/rules-v1.json` |
| The wire format | `server/tallybound/wire.py`, `client/src/wire.ts`, `client/src/formats.ts` | A new label (`/v2`) | `spec/vectors/wire-v1.json` |
| The console tables | `client/src/exports.ts` (`SCHEMA`) | `SCHEMA_VERSION` for a rename or a removal | No |

## Server models

The models are in `server/accounts/models.py`, `server/push/models.py` and `server/workspaces/models.py`. Each app keeps its migrations in `server/<app>/migrations/`. `python3 -m tallybound.serve` (`server/tallybound/serve.py`, function `serve`) runs `migrate` each time that the server starts. Thus, a server owner does no step for a migration. `/api/v1/status` shows the last migration of each app ([README.md, "What the server runs"](../../README.md#what-the-server-runs)).

Migrations go only forward. A server owner who goes back to an earlier release must put back a copy of the data ([DEPLOYING.md, "Go back to an older release"](../../DEPLOYING.md#go-back-to-an-older-release)).

### Change a model, with a migration

**Goal:** change a table of the server and keep the rows that are in it.

**Before you start:**
- The server holds only ciphertext and the metadata that [protocol.md, "What the server admin can still see and do"](../../protocol.md#what-the-server-admin-can-still-see-and-do) lists. A new field must not hold more than that list. If it does, change protocol.md first and get agreement.
- Read the rules for a model in [STYLE.md, "Python: PEP 8 and the Django guide"](../../STYLE.md#python-pep-8-and-the-django-guide): the sequence of the parts, and `__str__` with only IDs, numbers and status.

**Steps:**
1. Change the model in `server/<app>/models.py`.
2. Make the migration: `bin/run python3 manage.py makemigrations`.
3. Read the new file in `server/<app>/migrations/`. Make sure that it does only the change that you made.
4. For a new field on a table that has rows, give the field `null=True` or a `default`.
5. If the rows must get a value from data that they have, add a `migrations.RunPython` step. `server/workspaces/migrations/0004_logentry_entity_id.py` is an example: it reads the entity ID from each stored envelope.
6. Give `RunPython` a function for the opposite direction, for example `migrations.RunPython.noop`, so that the tests can go back one step.
7. For a `RunPython` step, write a test with `MigrationExecutor`, as `server/workspaces/test_migrations.py` does.
8. Make sure that no other model change waits: `bin/run python3 manage.py makemigrations --check --dry-run`.
9. Run the server tests: `bin/test`.
10. Run `bin/lint`. Its `manage.py check --deploy` also examines the models.
11. Commit the model, the migration and the tests together.

**Result:** `makemigrations --check --dry-run` prints `No changes detected`. `bin/test` passes.

**If it fails:**
- **`makemigrations` asks for a default:** the new field cannot be null and has no default. Stop it with Ctrl-C. Add `null=True` or a `default`, then do step 2 again.
- **Two branches made a migration with the same number:** run `bin/run python3 manage.py makemigrations --merge`, or give one migration a new number and change its `dependencies`.
- **The `RunPython` step fails on the rows that are in the table:** these rows do not have the form that the step reads. Write the step for each form that the table can hold, then add a test row of each form.
- **CI does not find a missing migration:** no CI job runs `makemigrations --check`. Do step 8 before each push of a model change.

Ruff and `bin/docs` skip the migrations (`extend-exclude` in `server/pyproject.toml`, and [STYLE.md, "Which functions must have a doc comment"](../../STYLE.md#which-functions-must-have-a-doc-comment)). Thus, you must read the migration.

## The databases on the device

Each device keeps SQLite databases in the private file system of the browser ([protocol.md, "The device's own storage"](../../protocol.md#the-devices-own-storage)). `client/src/storage.ts` gives two schemas:
- **`DEVICE_SCHEMA`:** the one database of the device. It holds the account, the keys, the outbox, the notifications and other data of this device.
- **`WORKSPACE_SCHEMA`:** one database for each workspace. It holds the control entries, the keys, each change with its verdict, and the current state of each entity.

A schema is a list of steps. `PRAGMA user_version` counts the steps that a database has. The function `migrate` in `storage.ts` runs the steps that a database does not have, in one transaction. If a database has more steps than the app knows, `migrate` throws. Thus the app does not open a copy that a newer app made.

The same steps also apply to these copies:
- **A snapshot from an earlier app:** `Storage.open` runs `migrate` on it. Thus a new step must work on the file of an earlier version.
- **A snapshot from a newer app:** the engine does not use it (`readSnapshot` in `client/src/engine.ts`). The device replays the log. This is not a fault ([protocol.md, "Snapshots"](../../protocol.md#snapshots)).
- **The second copy of "Check this workspace":** it uses `WORKSPACE_SCHEMA` too.

### Add a step to a schema

**Goal:** change a table on each device without a loss of data.

**Before you start:** select the database that holds the data: the device, or the workspace. Data of the workspace that the log can make again belongs in the workspace database.

**Steps:**
1. Add the new step at the end of `DEVICE_SCHEMA` or `WORKSPACE_SCHEMA`.
2. Do not change, remove or move a step that is there. Devices applied it before, and they never apply it again.
3. Write a comment above the step. Tell what it adds and give the step of the build or the decision that it comes from.
4. For a new column, use `alter table … add column`, with a `default` or a column that can be null.
5. If the workspace database must get values from the log for the earlier changes, make the engine fill them. A step cannot read the log. "Check again" also makes the copy again from the full log.
6. Change the code in `client/src/engine.ts` or `client/src/workspace.ts` that reads or writes the table.
7. Add a unit test in `client/test/storage.test.ts`. Open a database with `WORKSPACE_SCHEMA` and make sure that the new table or column works.
8. If a copy on a device must keep its data, add a test for it. Open a database with only the earlier steps, then with all the steps.
9. Run `bin/npm test`, then `bin/e2e --project=chromium`.

**Result:** a device with an earlier copy opens it, applies the new step one time, and keeps its data. `user_version` is equal to the number of steps.

**If it fails:**
- **The app stops with "this saved copy is from a newer version of the app":** a database has more steps than this app. This occurs if you removed a step, or if you opened a copy from a newer branch. Never remove a step. In the browser, remove the site data of the test server.
- **A step fails on a copy that has rows:** the step adds a column that cannot be null and has no default. Write a new step that works on the rows that are in the table.
- **The engine reads a value that is missing on earlier copies:** read the value with `readers.opt` or `readers.nullable` ([STYLE.md, "Data that the compiler cannot see"](../../STYLE.md#data-that-the-compiler-cannot-see)).

## The content rules

The content rules are rule 4 of validity: only devices examine them, because the server cannot read content. They are in `client/src/content.ts`. The table `ENTITIES` gives each entity type: the version that added it (`since`), its fields and their rules, if a change can delete it, and an optional `check` function.

Each change holds the rules version of the app that wrote it (`rules` in the envelope). Devices examine each change with the rules of that version. Thus all devices give the same verdict, also when their apps know different versions. A change with a newer version than the app knows stops the workspace on that device until the app has that version (`NewerRules` in `client/src/rules.ts`).

The server reads `rules` from the envelope in `_check_rules_version` (`server/workspaces/log.py`):
- Below `MIN_RULES_VERSION`, it refuses the change as `rules_too_old`.
- Above `MAX_RULES_VERSION`, it refuses the change as `rules_too_new`.

### Change a content rule

**Goal:** add or change a rule, and keep the verdict of each change that devices accepted before.

**Before you start:** read the paragraph of the last rules version in [protocol.md, "Validity: the same answer on every device"](../../protocol.md#validity-the-same-answer-on-every-device). Each version has a paragraph that starts with "Content rules version".

**Steps:**
1. Increase `RULES_VERSION` in `client/src/content.ts` by one.
2. Set `MAX_RULES_VERSION` in `server/tallybound/settings.py` to the same number.
3. Put the new rule behind the new version. For a new type or field, set `since` to the new version.
4. For a new condition, write `if (rules >= <version> && …)`. Commit 68054e7 is an example: `last_day` from version 27.
5. Do not change what an earlier version accepts or refuses. Changes in the log keep their verdict.
6. Use a code that the rules have, if one fits, for example `bad_field`, `fixed_field` or `not_zero`.
7. If the rule changes the scopes of a preset role, also do [Change a control rule](#change-a-control-rule).
8. Write the paragraph "Content rules version <n> (<date>)" in protocol.md, after the paragraph of the previous version.
9. Add tests in `client/test/content.test.ts`. Test the new rule with the new version, and the earlier result with the previous version.
10. Run `bin/test` and `bin/npm test`.
11. Run `bin/e2e`. The engine tests use the rules with a real server.
12. Add a line to `CHANGELOG.md` if users can see the change.

**Result:** the server test `test_unknown_rules_version_refused` (`server/workspaces/tests.py`) passes. It reads `content.ts` and makes sure that `RULES_VERSION` is equal to `MAX_RULES_VERSION`. The content tests pass for the two versions.

**If it fails:**
- **`test_unknown_rules_version_refused` fails:** the two numbers are not the same. Change the two files to the same number.
- **The engine tests show `rules_too_new`:** the server does not know the version of the app. Do step 2.
- **A test of an earlier version fails:** the new rule is not behind the version. Add the `rules >= <version>` condition.

**Increase the minimum only for a cause.** `MIN_RULES_VERSION` stops older apps from writing. They can continue to read. Increase it only when older apps must not write, for example after a security problem in a rule. It is not a setting for server owners: change it in `server/tallybound/settings.py`. `test_too_old_rules_version_refused` tests the refusal.

## The control rules

The control rules are rules 1 to 3 of validity: the device, the author with its scopes, and the epoch. The server and all devices examine them.
- **The server:** `server/workspaces/projection.py` (`apply_control`, `check_change`, `ROLE_PRESETS`, `DERIVED`).
- **The devices:** `client/src/rules.ts` (`applyControl`, `checkChange`, `ROLE_PRESETS` with `SPENDER_SCOPES`, `DERIVED`). This file is a copy of `projection.py` in TypeScript. It does the same checks in the same order and gives the same codes.

The rule vectors in `spec/vectors/rules-v1.json` pin the two files. `server/tools/make_rule_vectors.py` writes them. Each scenario has a log and the correct result of each entry, which a person wrote. The script also writes the scopes of each preset role, the derived scopes and the list of codes (`CODES`).

### Change a control rule

**Goal:** change a rule of the log, or a scope, on the server and on each device together.

**Before you start:** read [protocol.md, "Control entries"](../../protocol.md#control-entries) and [protocol.md, "Roles and scopes"](../../protocol.md#roles-and-scopes).

**Steps:**
1. Change `server/workspaces/projection.py`.
2. Make the same change in `client/src/rules.ts`, at the same position in the sequence of the checks.
3. Add a scenario to `scenarios()` in `server/tools/make_rule_vectors.py`, with the correct result of each entry.
4. For a new error code, add it to `CODES`, with its meaning. Each code must have a minimum of one scenario.
5. Write the vectors again: `bin/run python3 -m tools.make_rule_vectors`.
6. Read the diff of `spec/vectors/rules-v1.json`. Only your scenario and the lists that you changed must be different.
7. Run the server tests: `bin/test` (`workspaces/test_rule_vectors.py`).
8. Run the unit tests of the app: `bin/npm test` (`test/rules.test.ts`).
9. Change protocol.md: the rule, and the presets if they changed.
10. If a preset role changed, also do [Change a content rule](#change-a-content-rule) to get a new rules version.

**Result:** the script prints `wrote …: <n> scenarios, <m> entries`. The two test suites pass with the same file.

**If it fails:**
- **The script stops with "the rules and the scenario do not agree":** the lines before the message show each entry where Python gives a different result. Correct the rule or the scenario.
- **The script stops with "codes without a case" or "cases without a code":** a code in `CODES` has no scenario, or a scenario uses a code that `CODES` does not list.
- **Only the TypeScript tests fail:** `rules.ts` does not do the same checks in the same order as `projection.py`. Compare the two functions line by line.

## The wire format

The wire format is the bytes that go between the devices and the server, and the bytes that a signature covers ([protocol.md, "Building blocks"](../../protocol.md#building-blocks) and ["Byte layouts"](../../protocol.md#byte-layouts)). The formats that only devices read are in [protocol.md, "Formats only devices read"](../../protocol.md#formats-only-devices-read).
- **The server and the devices:** `server/tallybound/wire.py` and `client/src/wire.ts`. Each signature and MAC starts with a label, for example `tallybound/change/v1`.
- **Only the devices:** `client/src/formats.ts`. Each box has a label with a version in its associated data, for example `tallybound/key-bundle/v1`.

The wire vectors in `spec/vectors/wire-v1.json` pin these bytes. `server/tools/make_vectors.py` writes them. Its function `client_formats` writes the formats of `formats.ts` with different Python code. A change to this file is a protocol change.

**Signed bytes are not encoded again.** The server and the devices keep the bytes of an envelope or a control entry as they came, and examine the signature on those bytes. Do not decode and encode them again before a check.

### Change the wire format

**Goal:** change a format and keep the data that devices and servers hold.

**Before you start:**
- Get agreement for the change. After the first deployment, devices of earlier versions must read the data. If they cannot, the release is a major version with a step ([RELEASING.md, "After the first deployment"](../../RELEASING.md#after-the-first-deployment)).
- Do not change the bytes of a format that has data. Make a new format with a new label (`/v2`), and keep the code that reads `/v1`.

**Steps:**
1. Change `server/tallybound/wire.py`, if the server reads or makes the bytes.
2. Make the same change in `client/src/wire.ts`, or in `client/src/formats.ts` for a format that only devices read.
3. Change `server/tools/make_vectors.py` to write the new vectors. For a format of `formats.ts`, change `client_formats`.
4. Write the vectors again: `bin/run python3 -m tools.make_vectors`.
5. Read the diff of `spec/vectors/wire-v1.json`. The sealed box is random, so its value is different after each run. All other values must change only for your format.
6. Run `bin/test` (`tallybound/tests/test_wire.py`) and `bin/npm test` (`test/wire.test.ts`, `test/formats.test.ts`).
7. Change the table in protocol.md, "Byte layouts" or "Formats only devices read".
8. Run `bin/e2e`.

**Result:** the server and the app make each byte of the vectors, and the two test suites pass.

**If it fails:**
- **A test fails after you ran the script without a protocol change:** do not write the vectors again to make a test pass. Find the change in the code that changed the bytes.
- **Only the app tests fail:** the TypeScript code does not make the same bytes as Python. Compare the canonical CBOR: the order of the keys, the integers and the labels.

## The console schema

The SQL console, the CSV export and the database copy use the same tables. `SCHEMA` in `client/src/exports.ts` defines them one time: each table, each column with its type, the column that names the currency of an amount, and the words about it (`about`). `SCHEMA_VERSION` is 1. Saved queries and snippets are synced records that run on these tables. Thus the tables are a contract ([protocol.md, "Validity: the same answer on every device"](../../protocol.md#validity-the-same-answer-on-every-device), the paragraph "Console schema 1").

- **To add a column or a table** is permitted in schema 1.
- **To rename or remove a table or a column, or to change the type of a column,** is schema 2. Saved queries that persons wrote can stop. This change must have agreement first, and protocol.md must tell which changes saved queries must get.

### Add a column to the console

**Goal:** add a column that the console, the export and the copy all show.

**Before you start:** the column must be data that the person can see in the app.

**Steps:**
1. Add the column to its table in `SCHEMA` (`client/src/exports.ts`), with `name`, `type`, `about` and, for an amount, `currency`.
2. Add the value to the rows that `exportTables` in `client/src/engine.ts` makes for that table.
3. Change the pinned text in the test "console schema 1 is pinned" in `client/test/sqldocs.test.ts`.
4. Run `bin/npm test`.
5. Run the console and export tests in one browser: `bin/e2e --project=chromium -g 'SQL console|exports'`.
6. Change the list of tables in protocol.md, "Console schema 1", if you added a table.

**Result:** the pinned test passes. The console shows the column and its words.

**If it fails:**
- **`tableOf` throws "<table> has no column <name>":** a row has a key that `SCHEMA` does not give. Add the column to `SCHEMA`, or remove the key from the row.
- **The test fails with "<table>.<column> has words":** the column has no `about`. Write it.
