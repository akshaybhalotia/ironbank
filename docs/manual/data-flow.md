# How data moves

This page follows the data from a tap on a screen to the server and to the other devices. It names the module that does each step. [protocol.md](../../protocol.md) gives the formats and the rules. This page gives the path through the code.

- [The parts](#the-parts)
- [A change, from the screen to the server](#a-change-from-the-screen-to-the-server)
- [The server adds the change to the log](#the-server-adds-the-change-to-the-log)
- [Other devices get the change](#other-devices-get-the-change)
- [A device that was offline](#a-device-that-was-offline)
- [Recurring entries in the queue](#recurring-entries-in-the-queue)
- [Push notifications](#push-notifications)
- [Snapshots](#snapshots)
- [Sign-in, unlock and new devices](#sign-in-unlock-and-new-devices)
- [Invites and joins](#invites-and-joins)
- [The files of the app and updates](#the-files-of-the-app-and-updates)

## The parts

```
 page (screens)            database worker                  server                    other devices
 ui/screens/*.ts  ─call─▶  worker.ts ─▶ engine.ts  ─HTTPS─▶  Django (web)  ─stream─▶  engine.ts
 ui/util.ts                 storage.ts (SQLite)              SQLite + Litestream       workspace.ts
 tallybound.ts     ◀─event─   workspace.ts, rules.ts,          Valkey (live, queue)
                            content.ts, wire.ts              Celery (worker)  ─push─▶  sw.ts
```

- **The page** draws the screens. It never holds keys and never sends data to the server. It sends its calls to the engine through `client/src/tallybound.ts`.
- **The database worker** (`client/src/worker.ts`) runs the engine. Each tab has one. One tab has a Web Lock, and the worker of that tab holds the databases and connects to the server. The workers of other tabs send their calls to it through a `BroadcastChannel`.
- **The server** keeps the log of each workspace, the sealed keys, the queue and the sealed messages for push. It reads only the parts that [protocol.md, "What the server admin can still see and do"](../../protocol.md#what-the-server-admin-can-still-see-and-do) lists.
- **Valkey** carries the live messages between the web processes, and it is the queue of Celery. It holds no data that you must keep.
- **The Celery worker** (the `worker` service in `compose.yaml`) releases the queued changes and sends the reminders.

## A change, from the screen to the server

Example: a member records a spend.

1. **The screen** uses a method of the engine through the function `call` in `client/src/ui/util.ts`. The call goes to `client/src/tallybound.ts`, which sends it to the database worker of the tab.
2. **The database worker** (`client/src/worker.ts`) accepts only the methods in `CALLS`. If this tab does not have the lock, the worker sends the call to the worker of the tab that has the lock.
3. **The engine** (`Engine.write` in `client/src/engine.ts`) examines the change before it records it:
   - The role of the member must let the member make the change (`client/src/rules.ts`).
   - The change must obey the content rules at the end of the log (`client/src/content.ts`).
   - If a check fails, the engine throws `Refused`, and the screen shows the cause.
4. **The engine puts the change in the outbox,** a table in the database of the device. The change has its `seen_seq`, its epoch and its time. Thus the change waits safely when the device is offline.
5. **The engine syncs the workspace** (`Engine.sync`, then `syncOnce`). In each sync, the engine does these steps in sequence:
   1. It reads the new entries of the log (`pull`).
   2. It posts its own `device` entry if the log does not have one.
   3. On the device of an earner, it lets in the persons who wait, and it rotates the key if a rotation is due.
   4. It sends the outbox (`push`).
   5. It writes the copies of household entries into the personal workspace of the member (D2).
   6. It makes a snapshot at a subsequent time, if one is due.
6. **The engine sends the outbox** (`push`). It encrypts each change with the workspace key, signs it with the key of the device, and gives it the next `device_seq`. It posts the changes in batches to `POST /api/v1/workspaces/<id>/log`.
7. **If the server refuses a change,** the engine moves it to the `attention` table. The screens show the changes in that table to the author. The next change uses the same `device_seq` again ([protocol.md, "Validity"](../../protocol.md#validity-the-same-answer-on-every-device)).

## The server adds the change to the log

1. **The view** `workspace_log` (`server/workspaces/views.py`) makes sure that the user is a member. It also makes sure that each entry comes from this user and from the device of this session.
2. **`append`** (`server/workspaces/log.py`) does all of the next steps in one transaction. SQLite gets the write lock at the start (`IMMEDIATE`). Thus two processes never give the same `seq`, and no `seq` is missing.
3. **For each entry,** the server does these checks:
   - The `rules` number of the change must be between `MIN_RULES_VERSION` and `MAX_RULES_VERSION` (`server/tallybound/settings.py`).
   - The control rules and rules 1 to 3 (`server/workspaces/projection.py`): the device, the author and the scope, the epoch, the `device_seq`, and a repeated `change_id`.
   - A control entry for a sensitive action (D6) must come from a session that gave the password or a passkey in the last 5 minutes.
   - The server cannot read the content. Thus it does not examine rule 4.
4. **If one entry fails,** the server writes none of the batch. It sends the status 409 with the code `entry_rejected`. The response also has `index`, the position of the bad entry, and `reason`, the code of the rule.
5. **If all entries are correct,** the server writes them with their `seq`. Then it does the side effects:
   - It changes the memberships and keeps the sealed keys.
   - It sends the notifications for the events that it can see (`server/push/alerts.py`).
   - After the commit, it publishes a live message on the channel of each member, through Valkey (`server/tallybound/live.py`).
6. **The response** gives the `seq` of each entry. The engine removes the changes from the outbox.

## Other devices get the change

1. **The stream:** each device that is open keeps one request to `GET /api/v1/stream` (`Engine.live`). The server sends an event for each workspace that has new entries. The event holds only the workspace ID and the last `seq`. It holds no content.
2. **The engine compares** that `seq` with the last `seq` that it applied. If the device is behind, it syncs that workspace.
3. **The engine reads the log** (`pull`) with `GET /api/v1/workspaces/<id>/log?after=<seq>`, in pages. The keys of the user come with each page.
4. **The engine applies each entry in `seq` order** (`client/src/workspace.ts`):
   - It verifies each control entry, from `create` on.
   - It verifies the signature of each change and the certificate of its device.
   - It applies rules 1 to 3 (`client/src/rules.ts`), then it decrypts the change and applies rule 4 (`client/src/content.ts`).
   - It records the verdict of each change in the `changes` table of the workspace database. It writes the fields of accepted changes into the `fields` table, field by field. The value with the highest `seq` wins.
5. **If a check finds a problem,** the engine does what [protocol.md, "Validity"](../../protocol.md#validity-the-same-answer-on-every-device) tells. It ignores the change, or it stops the workspace and sets its status to `unverifiable`.
6. **The engine sends an event** to the pages. The screens show the new data.

Each device applies the same rules to the same log. Thus all the devices get the same result, and no device trusts the server for it.

## A device that was offline

- **The changes wait** in the outbox. The page can record spends and refunds offline. Other forms must have a connection.
- **When the device is online again,** the engine syncs all workspaces (`catchUp`, then `syncAll`). It reads the log first, then it sends the outbox.
- **A change from before a key rotation** counts: its epoch was current at its `seen_seq` (rule 3).
- **If two members changed the same fields** and no one saw the change of the other, the engine puts a mark on the record. Then a person examines the record. The `conflict` column of the `entities` table holds this mark.

## Recurring entries in the queue

1. **When a member saves a rule,** the engine writes the entries of the next 60 days as normal signed and encrypted changes, with no `device_seq`. It posts them to `POST /api/v1/workspaces/<id>/queue`, each with a `release_at` time.
2. **The server keeps them** as `QueuedChange` rows.
3. **Each 10 seconds,** the Celery beat runs `release_due` (`server/workspaces/tasks.py`). It appends each change whose time came, through the same `append`. If a change fails the checks at that time, the server removes it.
4. **The devices get the entry** as they get all other changes.

[protocol.md, "Recurring entries released by the server"](../../protocol.md#recurring-entries-released-by-the-server) gives the rules.

## Push notifications

There are two types of notification.

**The notifications that the server writes.** The server sees control entries, devices and join requests. When one of these events commits, `server/push/alerts.py` sends a notification with only its type, for example `join-waiting`. The service worker (`client/src/sw.ts`) shows the text for that type.

**The sealed notifications that a device writes.** These are the reminders and the notifications from one member to a different member.
1. **The device writes the message** with no text: the sender, the time and what occurred. The sender signs it, and the device seals it to the notification key of the recipient.
2. **The device posts it** to `POST /api/v1/reminders`, with the time to send it. The server keeps it as a `Reminder` row.
3. **Each 15 seconds,** the Celery beat runs `send_due_reminders` (`server/push/tasks.py`). It wraps each due message in Web Push encryption (`server/push/send.py`) and sends it to each push subscription of the recipient.
4. **The service worker** gets the push. It holds no keys. If a window of Tallybound is open, the service worker gives the message to that window. The app in the window opens it, examines the signature, and writes the words from its own copy of the data.
5. **If no window is open,** the service worker shows a general text.

[protocol.md, "Push notifications"](../../protocol.md#push-notifications) gives the rules, and [Find the cause of a problem, "Push and reminders"](debugging.md#push-and-reminders) tells how to find a problem.

## Snapshots

1. **A device that can write** makes a snapshot at the end of a sync, in the background, when one is due. It seals the file with the workspace key and signs it (`client/src/snapshot.ts`).
2. **It uploads the file** to `POST /api/v1/workspaces/<id>/snapshots`. The server keeps the file in the data folder, at `snapshots/<workspace>/<seq>.bin`.
3. **A new device** downloads the latest snapshot. It examines the snapshot against the control entries of the log, then it applies the remaining part of the log.

[protocol.md, "Snapshots"](../../protocol.md#snapshots) gives the rules.

## Sign-in, unlock and new devices

These flows go through `server/accounts/` and the engine sections "Sign-up and sign-in", "Passkeys" and "Approval of a new device".
- **Sign-in:** the device gets the salt from `POST /api/v1/salt`, stretches the password, and sends only the half that signs in ([protocol.md, "The password, split in two"](../../protocol.md#the-password-split-in-two)).
- **Unlock:** the other half of the password, the recovery code or a different device opens the master key of the user. The server never gets these keys.
- **A new device** uses the pairing endpoints (`/api/v1/pairing…`) ([protocol.md, "Adding a device"](../../protocol.md#adding-a-device)).

## Invites and joins

1. **An earner makes an invite.** The device posts an `invite` control entry and makes a link. The secret of the invite is only in the link.
2. **The person who joins** opens the link. Their device reads the control entries through `GET /api/v1/workspaces/<id>/invites/<invite>/chain` and examines them. Then it posts a join request to `…/invites/<invite>/request`.
3. **The next device of an earner that syncs** lets the person in (`admitWaiting` in the engine). It posts the `join` entry and seals the workspace keys to the new member.

[protocol.md, "Inviting someone (D1)"](../../protocol.md#inviting-someone-d1) gives the rules.

## The files of the app and updates

1. **The build** (`client/build.ts`) writes the app into `client/dist/`. The service worker that it writes holds the SHA-256 of each file.
2. **The server sends the files** from that folder, through whitenoise. A path that has no period gets the page of the app, but not a path in `/api/`, `/assets/` or `/gallery/` (`server/tallybound/urls.py`).
3. **The service worker** keeps the files on the device. It refuses a file that does not agree with its hash.
4. **A new version** waits until a person reloads. Before that, the app looks for the hash of the new service worker in the list of releases (`client/src/appcheck.ts`, `client/src/ui/updates.ts`).

[README.md, "Checking the app's updates"](../../README.md#checking-the-apps-updates) tells what the person sees.
