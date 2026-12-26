# Prompt enhancement: planning notes

This file is the decision record for Tallybound. It changes `init_prompt.md` and `architecture.md` into a specification that we can build. These two files keep their first content, as the start point (`architecture.md` has a note about the changes). When we wrote this file, nothing was built. `build.md` records the build.

The Decisions section at the end of this file is the primary record. The sections before it are the initial findings and questions, which we keep as history. If these sections say **open** or **proposed**, or if they do not agree with a decision, the Decisions section is correct. `todo.md` gives a list of all the items that we keep for a subsequent time.

`protocol.md` gives the encryption and sync protocol. Some encryption and sync decisions in this file did not work as they are written (pay-from mirrors, member shares, push, and more). `protocol.md` also gives the final solution for these decisions. If the two files are different, `protocol.md` is correct.

`build.md` records the decisions and changes that we made during the build. If it is different from this file, `build.md` is correct.

## Sources read

- `init_prompt.md`, `architecture.md` (this repo, `main` at `0247a85`)
- `~/.claude/learnings-for-personal-apps.md` (Meal Planner learnings)
- Meal Planner `init_prompt.md` → Decisions, and its project memories (home-server deployment, a proposal before the build, push only on request)
- `github.com/akshaybhalotia/readme-template` (README, CHANGELOG, CONTRIBUTING, CODE_OF_CONDUCT, LICENSE)
- Repo settings: the repo is public on GitHub. The ruleset `main-protection` has these rules: a PR is necessary, rebase only, linear history, no force push and no bypass. There are 0 Actions workflows. (Changed later: CI and the release workflow are in `.github/workflows`.)

## Findings

1. **`architecture.md` has the same topics as the architecture notes of Meal Planner**, and Meal Planner already made decisions about most of these topics (its Decisions 1 to 6). This is a hypothesis that we did not examine: the two files come from the same `architecture-notes` source. Some of those decisions do not agree with the notes as they are written here. Each decision must get a new examination for a finance app, because the risks are different (see A1 to A6).
2. **The repo is on GitHub, but Meal Planner is on GitLab.** Thus "Platform's native open registry" means GHCR (`ghcr.io/akshaybhalotia/tallybound`), and the runners are GitHub Actions. Before you use the statement that follows, make sure that it is correct. The statement: the Actions minutes for standard runners, and also for native arm64 runners, are free for public repos. If it is correct, the GitLab problem with minutes does not apply here.
3. **The ruleset agrees with the Meal Planner workflow** (feature branch → PR → merge to `main`). `required_status_checks` has no checks in its list. When CI exists, add the names of its jobs to that list. (Done later: [todo.md](./todo.md) gives the jobs that the ruleset requires.)
4. **Two user stories have the number 8.** Give them new numbers when you write the prompt again.
5. **The prompt does not agree with itself:** story 14 asks for three fixed roles (viewer, spender, earner), but `architecture.md` asks for detailed entity × action scopes and OAuth.
6. **Story 5 vs story 14:** story 5 says that all persons can enter spends and refunds, and then change their fields. Story 14 says that spenders can only add expense entries. It is not clear who can edit an entry, and it is not clear if refunds are expense entries.
7. **"Match the bank down to the cent" (stories 12, 13) means double-entry bookkeeping** below the interface, also if the interface never shows debits and credits. Credit card payments, transfers between the accounts of one person, refunds, cashback, fees and interest must all move money. But they must not count as budget spend.
8. **Two ledgers for each transaction:** one ledger shows where the money is (accounts), and one ledger shows what the money is for (budgets). A spend decreases an account balance and a budget balance. A card bill payment moves money between accounts and does not change a budget. Budget ledgers can be less than zero (story 7). Account balances follow the bank.
9. **If you divide a quota between members in ratios (story 3), you must have a rule for rounding**, so that the parts add up to the cent. The usual choice is largest-remainder.
10. **Naming and logo:** persons know "Iron Bank" as a name from *Game of Thrones*. We recommend an original logo that does not use images from that franchise. This is a hypothesis, not legal advice. The risk is low for a generic name on a free open-source app, but it is good to select the name carefully.
11. **Design language vs readability:** a handwritten or pencil look is good for headings and decoration. Amounts must have a plain font with tabular figures, so that the columns align and persons do not read the numbers incorrectly. Fonts must have a license that lets us vendor them (for example OFL).

## A. Architecture conflicts (notes vs Meal Planner decisions)

| # | `architecture.md` says | Meal Planner decided | Proposed for Tallybound |
|---|---|---|---|
| A1 | Encryption on the client, the data stays with the client, as in 1Password | Data on the server (the home server is the "device"), encrypted at rest with Active Record encryption, no client E2EE | **open.** The same as Meal Planner, if a hosted server or a server for many households is not a goal. Client E2EE prevents server-side reports, recurring entries and search, and this app uses these items much. |
| A2 | Always in sync, as in Linear | Live updates through Turbo Streams / Solid Cable, no offline-first engine | **open.** The same, and possibly also an offline queue that can only *add* spends (A7). |
| A3 | Nested multi-tenancy: tenants → workspaces | Simple user model, workspaces at `/<workspace-name>`, no nesting | **proposed:** workspace = household. A person can be in more than one workspace. No nesting until it is really necessary. |
| A4 | Entity × action permission scopes, OAuth at a subsequent time | No permission matrix, no OAuth | **proposed:** the three roles of story 14 for each workspace. No matrix, no OAuth. |
| A5 | Opt-in product analytics, with privacy first | Not done | **proposed:** do not do it. |
| A6 | Native apps if necessary (iOS, Android, desktop) | Not done | **proposed:** PWA only. |
| A7 | (not mentioned) | (not mentioned) | **open:** do we let users enter spends offline (for example in a shop with no signal), and sync them after that? |
| A8 | Real-time encrypted backup and sync to the server | SQLite file + JSON export, manual backup before upgrades | **open:** is a scheduled backup of the SQLite file sufficient? Continuous replication adds a dependency. |

## B. Defaults carried over from Meal Planner (proposed)

If you do not say differently, these are the defaults:

- Rails 8.x with the current Ruby, and gems in `vendor/bundle`. Nothing is installed globally. Docker.
- SQLite as one portable file. Solid Queue for jobs and Solid Cable for live updates. No Redis.
- Auth: a password or a passkey (`webauthn` gem), one-time links that the server console prints, a permanent signed cookie for each device, and a list of signed-in devices with revoke. This satisfies "long-term auth".
- Importmap with vendored JS libraries, and no build step. Only the pages that use charts load them.
- Accessibility baseline (AA contrast, labeled fields, reduced motion). Each chart has a summary of one line of text, and its numbers as a table. Light and dark themes. Phones with a width of 320 px or more.
- CI: tests, image build and boot check, secret detection, SAST (Brakeman), bundler-audit and JS advisories. A `vX.Y.Z` tag starts a release. Native runners build the multi-arch images, and a manifest joins them.
- Install = `compose.yaml` + `.env`. Update = pull and restart. Migrations run when the container starts. There is a health endpoint, and the interface shows the version.
- Licenses: `LICENSE` (AGPL-3.0) for code and `LICENSE-docs` (CC BY-NC-SA 4.0) for all other items, as in Meal Planner. **open:** "-only" or "-or-later" for AGPL? Are the logo and the fonts a part of "everything else"?
- The README uses the sections of `readme-template`, with badges for CI, release and image. CHANGELOG, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY. Public docs do not contain the details of your own deployment.
- Conventional Commits, feature branch + PR to `main`, push only on request.
- No LLM or ML where rules can do the work.

## C. Domain questions (open)

Money and accounts
- C1. Currency: one currency (INR?) or more than one? Cards with charges in a foreign currency: record only the converted amount, or also the initial amount?
- C2. Account types that are necessary: savings, current, credit card, cash, wallet/UPI, FD/RD, loan, investment? Which of these must monitor the bank "down to the cent"?
- C3. Joint accounts: two or more members own them. Must the ownership have shares (for example 50/50), or is it only "both can use and see it"?
- C4. Credit cards: record the billing cycle, the statement balance and the due date? EMIs on cards?
- C5. Reconciliation: enter the balance of the bank on a date, and the app shows the difference? (Recommended: this is how we show that stories 12 and 13 are correct.)
- C6. Manual entry only, or also an import of bank or card statements (CSV/PDF)? With import, it is much easier to "never check the bank".

Budgets
- C7. Long-term (irregular) budgets: a target amount and date, with a monthly accrual (sinking fund)? A fixed monthly contribution? Or the two?
- C8. When the allocation of a new month goes to a negative budget, does all of it repay the deficit first (story 7 tells this, but not directly)? Does a positive remainder stay for the next month, or move to the leftovers account?
- C9. Categories vs budgets: is a category a part of a budget (Groceries under Monthly Household), or an independent tag (story 8 uses the two to slice the data)?
- C10. Can a user divide one spend across more than one budget or category?

Members, income, splitting
- C11. Is "Expense splitting" (story 1) only the budget quota distribution in story 3? Or is it also Splitwise-style "A paid for B, B owes A" with settle-up?
- C12. Story 6: a monthly check that the income of each member = allocations + leftovers. Do users enter income for each month when it arrives? Or do they enter an expected amount for each period, and monitor the actuals against it?
- C13. Can a person who is not in the household be a part of a split (a friend on a trip)?

Entries, roles, history
- C14. Who can edit or delete an entry: all persons with spender rights, only its creator, or only earners (see finding 6)?
- C15. Edit log: show the full before and after for each field, and also who and when? Can users restore deleted entries?
- C16. Recurring entries: does the app post them automatically on the due date? Or does it make them "due", for a person to approve? Variable amounts (electricity)?

Budget models (stories 8 to 9)
- C17. A model = the full set of budgets, quotas, member splits and expected incomes, which starts to apply in a given month. Drafts are copies that you edit and compare with live. Does "made live" always apply from the start of a month?
- C18. Must a draft show a projection (the balances over the next N months with the draft and with live)?

Views and analysis
- C19. The multi-month wide view of story 11: the reference sheets must show it accurately. I will use the layout of the sheet as the specification for that view.
- C20. "Advanced analysis possible": custom pivots in the app, a read-only SQL console, or clean exports (CSV/JSON, the SQLite file) for tools outside the app?

Toolbox
- C21. The toolbox (story 16) is not in the scope of v1. Do we write a specification for each tool independently, at a subsequent time? (Recommended.)

Hosting
- C22. Target host: the same arm64 home server and reverse-proxy set-up as Meal Planner? Which subdomain and port? (Deployment details stay out of this public repo.)

## D. Reference Google Sheets (method, no data)

Purpose: only to know how the current system works (structure, formulas, flows). The sheets are **not** a target or a benchmark. The numbers in them are never read, quoted, recorded here or saved to memory.

Method (proposed):
1. You download each sheet as `.xlsx` (File → Download → Microsoft Excel) into a folder that is not in a repo, for example `~/tallybound-reference/`.
2. A small Python script (standard library only, no installation, kept outside the repo) reads each `.xlsx`. It writes a masked map to a text file, and never to the terminal:
   - It reads only the tabs that you name (an allowlist, and it does not read hidden tabs).
   - For formula cells, it writes only the formula text, and never the cached result.
   - In text labels, it replaces each digit with `#`. It shows numeric and date cells as `#`.
   - It writes the dropdown lists (data validation), because they show categories.
   - The export puts each function that only Sheets has in a wrapper, with a cached fallback value. The script keeps the initial formula text and removes the fallback.
   - For errors, it prints a fixed message, and never the contents of cells.
3. First, the script runs on a workbook with invented data, to examine how it masks the data. Then you look quickly at the real output file. I read it only after that. I never open the `.xlsx`.
4. Delete `~/tallybound-reference/` and the output file when we finish.

Caveats:
- Numbers that are typed in formulas (for example `=B2*0.18`) stay visible as a part of the logic. If you want, the script can also mask them.
- Text labels stay visible (with masked digits). If labels contain names or merchants, the script can also mask the text that is not in header rows.
- Hypothesis: it is possible that pivot tables export as plain values. If they do, give a description of them, or share only a screenshot of the panel of the pivot editor.
- We do not use the Google Workspace connector, because it connects to a different Google account that is not personal. Also, it sends cell values directly into the conversation.

**Rule (stated):** we anonymize each name and number from the sheets, or replace it with a placeholder (Member A, Account 1, Budget X, `#`). We do this before it goes into this file. Personal details never go into the repo or its history.

### Sheet findings (anonymized)

There are three workbooks: one workbook for the household, and one workbook for each member (Member A, Member B). The sheets show how things work now. They are not a target or a benchmark.

**S1. The shared shape: one row for each budget head, one block of columns for each month.**
- Each workbook shows budget heads as rows, in sections with blank rows between them. Heads are the only classification: there is no separate layer of categories.
- Each month is a block of columns. Members use pairs of columns: "deposit / allocation" with a description, and "spend" with a description. The household workbook has one total for each head for each month.
- Some spends go into one cell as a typed sum (`=a+b+c…`), with a free-text description next to it. There is no date, account or person for each transaction. Some cells use quantity × price.
- Refunds and withdrawals are negative numbers in those sums.

**S2. Two kinds of head (stories 2 and 7).**
- *Monthly (regular):* housing, utilities, staff salaries, groceries, dining, transport, health, personal care, pets, hobbies, miscellaneous, and more. Each of these heads has a monthly amount.
- *Long-term (irregular):* family support, property tax, insurance premiums, vehicle upkeep, festivals and gifts, memberships, medical extras, travel, home upgrades, charity, goal savings, and a large purchase that occurs again after some years. Each of these heads has a yearly amount (monthly = yearly ÷ 12), or an "amount every N years" that is spread across the months.
- Real transfers fund the long-term heads. The sheet records the allocation of each month together with the account or fund that the money went to. Thus long-term budgets are sinking funds in real instruments (bank, liquid fund, PPF, other funds).

**S3. Household quota → member share (story 3).**
- The household workbook holds a "combined" amount for each head. The workbook of each member divides the combined amount by a fixed divisor, to get the monthly amount of that member. Hypothesis: the split is equal now. The prompt asks for any ratio.

**S4. Ledgers (story 7).**
- *Expected so far* = months elapsed in the period × monthly amount. The sheet counts the months that went by from the month header cells that are not empty.
- *Monthly heads:* ledger = expected − total spent.
- *Long-term heads:* ledger = previous ledger + allocations − spends. The sums use each Nth column (a `SUMIF(MOD(COLUMN()…))` method), because each month block repeats the same pattern of columns.
- Each month also has a row that shows total monthly budget − total monthly spend. This is the over or under for that month (story 8 analysis).

**S5. Budget model versions are tabs (stories 8 and 9).**
- A new tab starts each time that the model changes. The names of the tabs record the period or the event: a salary hike, a change to a staff salary, adjustments, a medical change.
- Each tab moves the cumulative expected amount and ledger forward from the previous tab, through references between tabs. Older tabs are hidden.
- When heads were added or removed, a person had to change the references by hand. A reference that is one row away from the correct row shows that this occurred.
- Heads change between versions: there are renamed, merged, added and removed heads.

**S6. A review column is how a person makes a draft of a model change (story 8).**
- The household workbook has a notes column for each head, with proposed changes. The changes are: increase or decrease by an amount, merge two heads, hold a head for a period, and close a head and move its surplus to a different head. A value column next to it holds the proposed amounts.
- Thus a draft model must have change notes for each head, and these operations: change the amount, merge, pause or hold, and close with a surplus transfer.

**S7. A what-if tab (story 8).**
- It holds some scenarios side by side. Each scenario divides income across destinations: savings accounts, funds, PPF, fixed costs (rent, staff, utilities) and a "life" remainder, with totals and a target. The heads are in a list above.

**S8. Income vs allocation (story 6).**
- An older member layout had, for each month, the total allocated vs a target (the income), and it showed the difference. That is the story 6 check.
- Month blocks have the label "spent from salary of <month>". The budget month follows the pay cycle, not the calendar month.

**S9. Side income with tax set-asides.**
- A member monitors a second income source: income, minus tax withheld at a %, minus a provision for pending tax at a %, minus spends. The result is the remaining amount. This is not in the user stories yet.

**S10. Accounts and cards.**
- The sheets do not monitor account balances. Accounts and funds show only as the location of parked long-term money, and in one balance list in an older layout.
- A member keeps a list of credit cards (some issuers, and some issuers with more than one card). There are no card ledgers or dues.
- Thus stories 12 and 13 (match the bank to the cent) are a new capability, not a copy of the sheets.

**S11. Cumulative ledger across tabs (corrected).**
- In the household workbook, "remaining balance" = the remaining balance of the previous tab + the current ledger of this tab (expected − spends). It is the cumulative ledger that continues across model versions. The member workbooks do the same with "Expected" and "Ledger".
- A previous version of this note said that the formula did not subtract spends. That note read the formula incorrectly. The masked output prints only the first cell of a grouped formula range. Also, the formula of the "remaining balance" column is one column away from the printed formula.

### Questions raised by the sheets (open)

- Q1. **Budget period:** follow the pay cycle ("spent from salary of <month>") or the calendar month? Can two members have different pay dates?
- Q2. **Household → member split:** a ratio for each head, one ratio for all heads, or equal by default?
- Q3. **Sinking funds:** must the app record which account or fund holds the money of each long-term head? Must it make sure that the holdings add up to the long-term ledgers? For funds, monitor the contributed amount or the market value?
- Q4. **Periodic goals:** support "amount every N years" heads (spread across the months), together with monthly and yearly heads?
- Q5. **Head groups:** make the sections between blank rows a real level (group → head)? Must spends also have tags to slice the data (story 8), separate from heads?
- Q6. **Quantity × price** on a spend (medicines): is it necessary, or is the amount sufficient?
- Q7. **Model change operations** from S6: merge heads, pause or hold, close and move the surplus to a different head, notes for each head on drafts. Is that the full set? Must a model change record its reason ("salary hike")?
- Q8. **Mid-period changes:** do model changes always start at a period boundary?
- Q9. **Side income:** do we record income sources with tax withheld and a set-aside for pending tax?
- Q10. **Opening balances:** at go-live, move the current ledgers and fund holdings into the app as opening balances, or start clean? Import the history of the sheets?
- Q11. **What-if output:** is a scenario an "income split across destinations" (as in S7), a full draft of a budget model (story 8), or the two?
- Q12. ~~S11 quirk~~ resolved: it is not a quirk (see S11).
- Q13. **Transfers between members:** an older layout had a "giving to spouse" head. Is money that moves between members a part of "expense splitting" (C11)?

## Decisions

These decisions are final, after nine rounds of questions.

**Architecture**
- Encryption: full encryption on the device, for all workspaces. The server keeps encrypted changes and a readable envelope (workspace, row ID, author, time, entity type, action). Thus the server can still enforce membership and entity × action scopes. It never sees the content.
  - It stops a stolen disk or backup, and it stops an admin who reads the data. It cannot stop an admin who changes the code that the server sends (this is true for all web apps). The docs record this limit.
  - Recovery: device approval, a recovery code for each user, and a key derived from the password.
  - Password: the device runs it through Argon2id and divides the result into two halves. One half signs in. The other half unlocks the data key and never goes out of the device. The server never sees the password. A minimum strength is enforced.
  - Users who have only a passkey unlock with device approval or with the recovery code (no WebAuthn PRF in v1).
  - Crypto: libsodium for all items (WebAssembly, the "sumo" build, which is the build that includes Argon2id).
  - These consequences come with the choice, and we accept them:
    - Money logic runs only on the device, in TypeScript, thus the server has no duplicate of this logic.
    - When devices receive content, they make sure that it agrees with the content rules.
    - Recurring entries: when a rule is saved, the device writes and signs the occurrences that are due in the next 60 days. The server adds each occurrence to the change log at its due time. "Confirm first" rules release as pending items. An edit or a deletion of a rule withdraws the occurrences of that rule from the queue. On key rotation, the device that rotates the key writes the queue again. The items of a revoked device are removed from the queue, and the device of the next earner adds them to the queue again. Fallback: the first device that opens the app posts all items that are due. Fixed IDs prevent duplicates.
    - The device encrypts push texts.
    - The device builds the console and the exports.
    - Pay-from entries are written one time with the key of each workspace.
    - Analytics contain only metadata.
    - When a member leaves, the workspace key is rotated.
- Full local-first from v1: a client app with a build step, a full local copy, and the device calculates all views. This replaces the "importmap, no build step" default, which is one of the defaults carried over. Local store: SQLite (official WebAssembly build) in the private file system of the browser. Framework: Lit / Web Components, in TypeScript.
  - Sync: our own encrypted change log. The server gives a sequence number to each change of a workspace, and each device applies the changes in that sequence. The device that made a change signs it. Devices upload encrypted snapshots, thus new devices start from a snapshot and the recent changes. The log gives the field-level history.
  - Works offline: the steps that add, edit and delete spends and refunds, all read views, and budget model drafts.
  - Online only: members, roles, the step that makes a model live, and reconciliation.
  - Two offline edits to the same entry: for each field, the last write is the one that stays. The history keeps the two versions, and the entry gets a flag for review.
  - An offline change that is no longer permitted when it syncs is not applied. It goes to the "needs attention" list of its author.
  - The device copy is in plain browser storage, and the lock of the device protects it. It is deleted at sign-out or at device revocation. Viewers get no offline copy.
- Database: SQLite on the server, with replication through Litestream. No Postgres.
- Backend: Django. It does sign-in, passkeys, invites, membership and scopes. It also puts changes in sequence and relays them, keeps locked keys and snapshots, and sends scheduled push. Background and scheduled work: Celery, with Valkey (a Redis-compatible store) as the queue.
  - Services: `web` (async Django + Litestream), `worker` (Celery worker + beat, same image) and `redis` (the Valkey image, only for the queue). `web` and `worker` share the data volume. Due items are SQLite rows, and beat puts them in the queue at an interval of some seconds. Redis is never backed up, and you can delete its data with no loss. Plain Compose (it works as a Portainer-style stack). No Swarm.
  - Live updates: Server-Sent Events, one connection for each device (a leader tab that shares changes with the other tabs), only while the app is visible.
  - When the app opens or wakes, it first looks for updates and syncs. During this time, it shows a loading state. When it is offline, it shows the saved copy immediately, with an "offline" marker.
- Backups: continuous replication to a different disk on the home server, and an off-site copy (any S3-compatible bucket), which is built in but optional.
- Users' own safety net:
  - Each user gets a recovery code at sign-up, and cannot skip it. The user tells the app that the code is saved, and can see or replace it after that from a signed-in device.
  - A monthly "export your data" reminder goes to the earners of each workspace (thus to all users, for their personal workspace). Users can snooze it, but they cannot stop it.
  - Automated exports: the structure of the settings is in v1. The specification and the build come after that.
- Tenancy: flat workspaces with no tenant level, and a person can be in more than one workspace. Each user gets a personal workspace automatically. It is not possible to delete it, and other persons can join it only as viewers.
  - Household workspaces hold shared heads, joint accounts and debts between members.
  - "Pay-from" grant: a household can pay from the personal account of a member. The household sees only the name of the account. The entry is made one time, and it is mirrored into the personal workspace of the payer.
  - The share of a member for each household head shows as a linked head in the personal workspace of that member.
  - When a grant is revoked, the past entries stay, and it is not possible to use the account for new entries.
- Roles: scopes (entity × action) are the base. Viewer, spender and earner are built-in presets, and earners can make custom roles.
  - Spender: can add, edit and delete all spends and refunds. Income entries are only for earners.
  - Each workspace must have at least one active earner.
  - No OAuth in v1. The names of the scopes let them become OAuth scopes at a subsequent time.
- Each signed-in user can make a workspace. Open sign-up, which the server admin can start or stop.
- Opt-in analytics go to a collector endpoint that the project operates. The server admin and each user can opt in. The collector is a separate small service, and we build it after the core of v1. Its payload is documented, and persons see it before they opt in.
- Web + PWA only.
- Hosting: the same set-up as Meal Planner. The hostname and port are only in private memory, and never in this repo.

**Defaults carried over:** section B, but not importmap / no build step (see above). Also:
- This file records the decisions.
- Long-form usage docs can go in the GitHub Wiki.
- Install: one `compose.yaml` with three services (see Architecture). Secrets (`DJANGO_SECRET_KEY`, `VAPID_*`) are generated into the data volume on first boot, if they are not set in `.env`. If you lose these secrets, you lose no data.
- Settings go in `.env`. Names: `TALLYBOUND_*` for the app, `DJANGO_*` for Django settings, and standard tools keep their names (`WEB_CONCURRENCY`, `CELERY_WORKER_CONCURRENCY`, `REDIS_URL`, `VAPID_*`, `LITESTREAM_*`). Rails internals do not come into this app.
  - The README documents each setting, also the settings that have defaults: the default, how the setting works and how to override it. For example, Compose sets `REDIS_URL` so that it points to the queue service.
  - No SSL variables: `TALLYBOUND_URL` decides. With `https://`, the app trusts the HTTPS header of the reverse proxy, marks cookies as secure, sends HSTS and redirects HTTP. With `http://localhost`, the app does none of these. With all other `http://` addresses, the app refuses to start, and it refers to the README.
  - By default, the port is published on `127.0.0.1`, so only a proxy on the same machine can get to it. The README tells how to change this for a proxy on a different machine.
  - Concurrency: `WEB_CONCURRENCY` and `CELERY_WORKER_CONCURRENCY` have a default of 2. There is no hard maximum. The README recommends web ≤ CPU cores and worker 1–2. If one of the two is more than the number of cores, the app logs a warning at boot.
- Images: our image builds on the hardened Python image of Docker (CI logs in to pull it, and users pull our image from GHCR with no login). The queue uses the official `valkey` image. (Changed 2026-12-25: the queue uses `dhi.io/valkey:9`, the hardened Valkey image of Docker, in `compose.yaml`.)
- Sign-in: a device stays signed in until it is signed out or revoked. When the device is used, the session renews quietly. The session expires after a long time without use (about 6 months). The data key stays on the device, under the lock of the device. With a "Signed-in devices" list, each device can revoke other devices. Optional app lock on open: a PIN or a passkey prompt.
- HTTPS is necessary (`localhost` is an exception), because passkeys, the offline app, push and the saved copy on the device must have it. The README shows the easiest ways to get it (Caddy, Tailscale). There is no plain-HTTP mode.

**Repo, CI, license**
- GitHub Actions + GHCR, multi-arch images on native runners. First, make sure that the minutes for public repos are free.
- CI jobs: tests, image build + boot check, secret detection, Ruff with its security (Bandit) rules, `manage.py check --deploy`, pip-audit, npm audit, a release on a `vX.Y.Z` tag, a scheduled security scan.
- Dependabot: alerts, and also weekly grouped PRs for version updates, which are never merged automatically.
- When CI exists, add the names of the CI jobs to the required checks of the ruleset. (Done later, see [todo.md](./todo.md).)
- Licenses: AGPL-3.0-or-later for code. CC BY-NC-SA 4.0 for all other items (docs, logo, design assets). (Changed later: design assets are AGPL-3.0-or-later, with the code. See `build.md` and the License section of the README.)
- Repo files: a `.gitignore` for Python and Node, a README from `readme-template` with badges, and CHANGELOG, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY.
- This file is the decision record. `init_prompt.md` and `architecture.md` stay unchanged, as a record of the start point.

**Money and accounts**
- Currency:
  - Each workspace has a default currency, which is selected when the workspace is made. A personal workspace gets its default from the profile of the user.
  - Each account and each head has one currency.
  - Entries can be in any currency, and they are never converted.
  - A cross-currency entry keeps the two amounts, as the user types them. There is no rate.
  - The member split, rounding, the income = outgoing check and the holdings check all run for each currency.
  - By default, reports, charts and summaries show the data for each currency separately (it is possible to stop this).
- Account types: savings, current, credit card, cash, wallet, fixed/recurring deposit, provident fund, mutual funds, loans, and user-defined types, all with generic labels. Each account must agree with its institution to the cent.
- Investments:
  - The app records them only on a contributions basis.
  - They reconcile against the invested (cost) amount.
  - Users enter credited interest as income.
  - Users enter gains or losses only when money really comes out.
- Loan and card EMIs: the app calculates the principal/interest split from the rate and tenure, and the user can adjust it.
- Joint accounts: shared access only, no ownership shares.
- Credit cards: billing cycle, statement balance, due-date reminders, card EMIs, more than one card for each issuer.
- Reconciliation:
  - The user enters the balance of the institution on a date. Then the app shows the difference and helps to find it.
  - Debts between members must have a net total of zero on the two sides.
  - The app also continuously makes sure that money in accounts = head balances + unallocated money.
- Import: the app generates a CSV template for the accounts that the user selects (with an account column when the user selects more than one account). Unassigned rows go to an "uncategorised" list (as built, these rows show "No budget head yet", `client/src/ui/screens/imports.ts:775`), and the app marks probable duplicates.
- Double-entry in the background, and the interface does not show it. Each spend has an effect on an account and on a budget. Transfers, card payments, refunds, fees, interest and cashback do not count as spend.
- Amounts are stored as integers in the minor unit of each currency.

**Budgets**
- Periods: each workspace has its own period setting, as a fixed day of the month, a rule, or a start by hand.
  - Members can have different pay dates.
  - The household has its own period, and member shares are posted when that period starts.
  - Recurring due dates on a weekend can stay, move earlier or move later. There are no holiday calendars.
- Head types: monthly, yearly (spread across the months), every N years (spread across the months), and target by a date. The monthly amount of a target is calculated again in each period.
- Structure: group → head, and free tags on spends. Each spend goes to one head.
- Household → member split:
  - One ratio, and a head can override it. The form for a new head shows the default ratio at the start, and the user accepts or overrides it.
  - When members change, the app asks how to adjust the split again.
  - Shares use largest-remainder rounding.
- Deficits: a new allocation repays a deficit first. Positive balances continue to increase.
- Long-term heads ↔ accounts: many-to-many, with an amount earmarked for each account for each head. The app compares holdings with ledgers.
- Amount only, no quantity × price.

**Members and income**
- Debts between members ("A paid for B") with settle-up, and transfers between members.
- No outsiders in splits.
- Income: expected income for each period, and actuals.
- For each member, for each period: income − allocations − leftovers = 0. Leftovers are income that is not allocated to a head. They move to an account that the user selects in each period. Unspent head balances stay in their head.
- For now, there are no tax set-asides for side income.

**Entries:** full field-level edit history, and users can restore deleted entries. Recurring entries are posted automatically or approved by a person, with a setting for each entry.
- Frequencies: from daily to annually.
- Rules such as "every 3rd Friday".

**Budget models**
- A model covers heads, amounts, splits and expected incomes. It changes only at the start of a period.
- Operations:
  - Change amount, add, rename, merge, split, move group, change type, change ratio
  - Change expected income
  - Pause and resume
  - Close and move the surplus
  - Change the account that holds the money
  - Change the amount or date of a target
  - Notes for each head, and a reason for the change.
- Drafts: more than one at a time, a comparison with live, a projection over N periods, and a marker in views where a model started to apply.
- What-if: full model drafts, and also quick income-split scenarios, side by side.

**Views and analysis**
- Daily log, group/head pivot, ledger/balance view, multi-month wide view, over/under.
- Custom pivots, a read-only SQL console, clean exports. The console works on a read-only snapshot of the data that the user can see. It is a scope, and earners have it by default.
- Filters, and saved views.

**Toolbox** (after v1): goal planner, loan/EMI calculator with prepayment, debt payoff planner, deposit/provident fund maturity, emergency fund runway, "can I afford it", recurring cost audit, savings rate and trend, inflation-adjusted goal, retirement/financial independence, rent vs buy, raise planner, net worth snapshot, year-end review.
- The retirement tool covers inflation, earnings, retirement age, life expectancy and withdrawal plans, with linear and inflation-adjusted (purchasing power) options. It calculates in the two directions: target corpus ↔ withdrawal amount.

**Design**
- Handwritten style only for headings and decoration.
- A monospace font (OFL license) for amounts, aligned on the right.
- The first name was "ironbank". On 2026-12-26 the name changed to "Tallybound", with a new logo that is not a copy of a known logo.

**Migration:** start clean with opening balances. No import of history.

**Scope:** v1 is all items except the toolbox. Build sequence:
1. Workspaces, auth, members, roles, and also the sync engine and the client shell
2. Accounts, double-entry, reconciliation, import
3. Heads, budgets, ledgers, splits, income check
4. Recurring entries, history, debts, reminders
5. Models
6. Views, analysis, exports, console

**Reminders:** in the app, and also Web Push with details (the push can go through the push services of the browser makers, and that is satisfactory). Each device writes the texts of the reminders before they are due, encrypted for each push subscription. The server only sends them at the scheduled time.

**Cleanup:** the Excel exports are deleted (verified). The masked outputs in the scratchpad stay until the plan is final.
