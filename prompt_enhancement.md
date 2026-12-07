# Prompt enhancement: planning notes

The decision record for ironbank. It turns `init_prompt.md` and `architecture.md` into a buildable spec; those two files are kept unchanged as the starting point. Nothing is built yet.

The Decisions section at the end of this file is the source of truth. The sections before it are the original findings and questions, kept as history. Where they say **open** or **proposed**, or contradict a decision, the Decisions section wins. Everything left for later is listed in `todo.md`.

The encryption and sync protocol is in `protocol.md`. It also settles the encryption and sync decisions here that didn't work as written (pay-from mirrors, member shares, push, and more); where the two differ, `protocol.md` wins.

Decisions and changes made while building are recorded in `build.md`; where it differs from this file, `build.md` wins.

## Sources read

- `init_prompt.md`, `architecture.md` (this repo, `main` at `0247a85`)
- `~/.claude/learnings-for-personal-apps.md` (Meal Planner learnings)
- Meal Planner `init_prompt.md` → Decisions, and its project memories (home-server deploy, propose before building, push only when asked)
- `github.com/akshaybhalotia/readme-template` (README, CHANGELOG, CONTRIBUTING, CODE_OF_CONDUCT, LICENSE)
- Repo settings: public on GitHub, ruleset `main-protection` (PR required, rebase-only, linear history, no force push, no bypass), 0 Actions workflows

## Findings

1. **`architecture.md` covers the same ground Meal Planner's architecture notes did**, and Meal Planner already resolved most of those points (its Decisions 1 to 6). Hypothesis, not checked: both come from the same `architecture-notes` source. Several of those decisions contradict the notes as written here. Each needs a fresh call for a finance app, because the stakes differ (see A1 to A6).
2. **The repo is on GitHub, Meal Planner is on GitLab.** "Platform's native open registry" therefore means GHCR (`ghcr.io/akshaybhalotia/ironbank`), and the runners are GitHub Actions. To verify before relying on it: Actions minutes for standard runners, including native arm64 runners, are free for public repos. If so, the GitLab minutes problem doesn't carry over.
3. **The ruleset fits the Meal Planner flow** (feature branch → PR → merge to `main`). `required_status_checks` has no checks listed; once CI exists, list its job names there.
4. **Two user stories are numbered 8.** Renumber when the prompt is rewritten.
5. **Internal tension in the prompt:** story 14 asks for three fixed roles (viewer, spender, earner), while `architecture.md` asks for granular entity × action scopes and OAuth.
6. **Story 5 vs story 14:** story 5 says anyone can enter spends and refunds and then change their fields. Story 14 says spenders can only add expense entries. It's unclear who can edit, and whether refunds count as expense entries.
7. **"Match the bank down to the cent" (stories 12, 13) means double-entry bookkeeping** underneath, even if the interface never shows debits and credits. Credit card payments, transfers between own accounts, refunds, cashback, fees and interest all have to move money without counting as budget spend.
8. **Two ledgers per transaction:** where the money sits (accounts) and what it's for (budgets). A spend reduces an account balance and a budget balance. A card bill payment moves money between accounts and touches no budget. Budget ledgers can go negative (story 7); account balances follow the bank.
9. **Splitting a quota between members in ratios (story 3) needs a rounding rule** so the parts add up to the cent. Largest-remainder is the usual choice.
10. **Naming and logo:** "Iron Bank" is a recognisable name from *Game of Thrones*. The logo should be original and avoid that franchise's imagery. Hypothesis, not legal advice: a generic name used for a free open-source app is low risk, but worth a deliberate choice.
11. **Design language vs readability:** a handwritten or pencil look suits headings and decoration. Amounts need a plain font with tabular figures so columns line up and numbers aren't misread. Fonts must have a licence that allows vendoring (for example OFL).

## A. Architecture conflicts (notes vs Meal Planner decisions)

| # | `architecture.md` says | Meal Planner decided | Proposed for ironbank |
|---|---|---|---|
| A1 | Client-side encryption, data lives with the client, 1Password-style | Data on the server (the home server is the "device"), encrypted at rest with Active Record encryption, no client E2EE | **open.** Same as Meal Planner unless a hosted or multi-household server is a goal. Client E2EE breaks server-side reports, recurring entries and search, which this app leans on. |
| A2 | Linear-style always-in-sync | Live updates via Turbo Streams / Solid Cable, no offline-first engine | **open.** Same, plus possibly an offline queue for *adding* spends only (A7). |
| A3 | Nested multi-tenancy: tenants → workspaces | Simple user model, workspaces at `/<workspace-name>`, no nesting | **proposed:** workspace = household; a person can belong to several. No nesting until a real need appears. |
| A4 | Entity × action permission scopes, OAuth later | No permission matrix, no OAuth | **proposed:** story 14's three roles per workspace. No matrix, no OAuth. |
| A5 | Opt-in, privacy-first product analytics | Skipped | **proposed:** skip. |
| A6 | Native apps if needed (iOS, Android, desktop) | Skipped | **proposed:** PWA only. |
| A7 | (not mentioned) | (not mentioned) | **open:** should spends be enterable offline (for example in a shop with no signal) and sync later? |
| A8 | Real-time encrypted backup and sync to the server | SQLite file + JSON export, manual backup before upgrades | **open:** is scheduled backup of the SQLite file enough? Continuous replication would add a dependency. |

## B. Defaults carried over from Meal Planner (proposed)

Unless you say otherwise:

- Rails 8.x with the current Ruby, gems in `vendor/bundle`, nothing installed globally. Docker.
- SQLite as one portable file. Solid Queue for jobs, Solid Cable for live updates, no Redis.
- Auth: password or passkey (`webauthn` gem), one-time links printed from the server console, a permanent signed cookie per device, a list of signed-in devices with revoke. This covers "long-term auth".
- Importmap with vendored JS libraries, no build step. Charts loaded only on pages that need them.
- Accessibility baseline (AA contrast, labelled fields, reduced motion). Every chart gets a one-line text summary and its numbers as a table. Light and dark themes. Phones down to 320 px.
- CI: tests, image build and boot check, secret detection, SAST (Brakeman), bundler-audit and JS advisories. Release on `vX.Y.Z` tags, with multi-arch images built on native runners and joined by a manifest.
- Install = `compose.yaml` + `.env`; update = pull and restart; migrations run at container start. Health endpoint, version shown in the interface.
- Licences: `LICENSE` (AGPL-3.0) for code and `LICENSE-docs` (CC BY-NC-SA 4.0) for everything else, as in Meal Planner. **open:** "-only" or "-or-later" for AGPL; do the logo and fonts count as "everything else"?
- README follows `readme-template`'s sections, with badges for CI, release and image. CHANGELOG, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY. Public docs carry none of your own deployment details.
- Conventional Commits, feature branch + PR to `main`, push only when asked.
- No LLM or ML where rules do the job.

## C. Domain questions (open)

Money and accounts
- C1. Currency: one currency (INR?) or several? Cards charged in foreign currency: record the converted amount only, or the original too?
- C2. Account types needed: savings, current, credit card, cash, wallet/UPI, FD/RD, loan, investment? Which of these must track the bank "down to the cent"?
- C3. Joint accounts: owned by two or more members. Does ownership need shares (for example 50/50), or is it just "both can use and see it"?
- C4. Credit cards: track billing cycle, statement balance and due date? EMIs on cards?
- C5. Reconciliation: enter the bank's balance on a date and have the app show the difference? (Recommended: it's how stories 12 and 13 are proven.)
- C6. Manual entry only, or also bank or card statement import (CSV/PDF)? Import makes "never check the bank" far more realistic.

Budgets
- C7. Long-term (irregular) budgets: a target amount and date accrued monthly (sinking fund), a fixed monthly contribution, or both?
- C8. When a new month's allocation lands on a negative budget, does it all go to repaying the deficit first (story 7 implies yes)? Does a positive leftover carry over, or move to the leftovers account?
- C9. Categories vs budgets: is a category a sub-division of a budget (Groceries under Monthly Household), or an independent tag (story 8 slices by both)?
- C10. Can one spend be split across several budgets or categories?

Members, income, splitting
- C11. "Expense splitting" (story 1): is it only the budget quota distribution in story 3, or also Splitwise-style "A paid for B, B owes A" with settle-up?
- C12. Story 6: monthly check that each member's income = allocations + leftovers. Is income entered per month as it arrives, or as an expected amount per period with actuals tracked against it?
- C13. Can a person outside the household be part of a split (a friend on a trip)?

Entries, roles, history
- C14. Who can edit or delete an entry: anyone with spender rights, only its creator, or only earners (see finding 6)?
- C15. Edit log: show full before/after per field, plus who and when? Can deleted entries be restored?
- C16. Recurring entries: posted automatically on the due date, or created as "due" for someone to confirm? Variable amounts (electricity)?

Budget models (stories 8 to 9)
- C17. A model = the full set of budgets, quotas, member splits and expected incomes, effective from a month. Drafts are copies you edit and compare against live. Is "made live" always from the start of a month?
- C18. Should a draft show a projection (balances over the next N months under the draft vs live)?

Views and analysis
- C19. Story 11's multi-month wide view: the reference sheets should show it exactly; I'll treat the sheet layout as the spec for that view.
- C20. "Advanced analysis possible": custom pivots in-app, a read-only SQL console, or clean exports (CSV/JSON, the SQLite file) for outside tools?

Toolbox
- C21. Toolbox (story 16) is out of v1 scope; spec each tool separately later? (Recommended.)

Hosting
- C22. Target host: the same arm64 home server and reverse-proxy setup as Meal Planner? Which subdomain and port? (Deployment details stay out of this public repo.)

## D. Reference Google Sheets (method, no data)

Purpose: to understand how the current system works (structure, formulas, flows) only. The sheets are **not** a target or a benchmark. Numbers in them are never read, quoted, recorded here or saved to memory.

Method (proposed):
1. You download each sheet as `.xlsx` (File → Download → Microsoft Excel) into a folder outside any repo, for example `~/ironbank-reference/`.
2. A small Python script (standard library only, nothing installed, kept outside the repo) reads each `.xlsx` and writes a masked map to a text file, never to the terminal:
   - only the tabs you name (an allowlist; hidden tabs are skipped);
   - for formula cells, the formula text only, never the cached result;
   - text labels with every digit replaced by `#`; numeric and date cells shown as `#`;
   - dropdown lists (data validation), since they show categories;
   - Sheets-only functions are exported wrapped with a cached fallback value; the script keeps the original formula text and drops the fallback;
   - errors print a fixed message, never cell contents.
3. The script is first run on a workbook with invented data to check the masking. Then you skim the real output file, and only after that do I read it. I never open the `.xlsx`.
4. Delete `~/ironbank-reference/` and the output file when we're done.

Caveats:
- Numbers typed inside formulas (for example `=B2*0.18`) stay visible as part of the logic, unless you want those masked too.
- Text labels stay visible (with digits masked). If labels hold names or merchants, the script can mask text outside header rows as well.
- Hypothesis: pivot tables may export as plain values. If so, describe them, or share a screenshot of the pivot editor panel only.
- Not using the Google Workspace connector: it's connected to a different, non-personal Google account, and it returns cell values straight into the conversation.

**Rule (stated):** every name and number from the sheets is anonymised or replaced with a placeholder (Member A, Account 1, Budget X, `#`) before it goes in this file. Personal details never enter the repo or its history.

### Sheet findings (anonymised)

Three workbooks: one household workbook, and one per member (Member A, Member B). The sheets describe how things work today. They are not a target or a benchmark.

**S1. The shared shape: one row per budget head, one column block per month.**
- Every workbook lists budget heads as rows, grouped into sections by blank rows. Heads are the only classification: there is no separate category layer.
- Each month is a block of columns. Members use paired columns, "deposit / allocation" plus a description and "spend" plus a description. The household workbook has a single total per head per month.
- Several spends go into one cell as a typed sum (`=a+b+c…`), with a free-text description next to it. There is no per-transaction date, account or person. Some cells use quantity × price.
- Refunds and withdrawals are negative numbers inside those sums.

**S2. Two kinds of head (stories 2 and 7).**
- *Monthly (regular):* housing, utilities, staff salaries, groceries, dining, transport, health, personal care, pets, hobbies, miscellaneous, and so on. Each has a monthly amount.
- *Long-term (irregular):* family support, property tax, insurance premiums, vehicle upkeep, festivals and gifts, memberships, medical extras, travel, home upgrades, charity, goal savings, and a large purchase repeated every few years. Each has a yearly amount (monthly = yearly ÷ 12), or "amount every N years" spread monthly.
- Long-term heads are funded by real transfers. Each month's allocation is recorded together with the account or fund it was moved to. So long-term budgets are sinking funds held in real instruments (bank, liquid fund, PPF, other funds).

**S3. Household quota → member share (story 3).**
- The household workbook holds a "combined" amount per head. Each member's workbook takes the combined amount and divides it by a fixed divisor to get that member's monthly amount. Hypothesis: the split is equal today. The prompt asks for any ratio.

**S4. Ledgers (story 7).**
- *Expected so far* = months elapsed in the period × monthly amount. The number of elapsed months is counted from the filled month header cells.
- *Monthly heads:* ledger = expected − total spent.
- *Long-term heads:* ledger = previous ledger + allocations − spends. The sums pick every Nth column (a `SUMIF(MOD(COLUMN()…))` trick), because each month block repeats the same column pattern.
- Each month also has a row showing total monthly budget − total monthly spend, which is the over or under for that month (story 8 analysis).

**S5. Budget model versions are tabs (stories 8 and 9).**
- A new tab starts whenever the model changes. Tab names record the period or the event: a salary hike, a staff salary change, adjustments, a medical change.
- Each tab carries the cumulative expected amount and ledger forward from the previous tab through cross-tab references. Older tabs are hidden.
- When heads were added or removed, the references had to be re-pointed by hand. A reference shifted by a row shows that happened.
- Heads drift between versions: renamed, merged, added and removed.

**S6. A review column is how a model change gets drafted (story 8).**
- The household workbook has a notes column per head with proposed changes: increase or reduce by an amount, merge two heads, hold a head for a period, and close a head and move its surplus to another head. A value column next to it holds the proposed amounts.
- So a draft model needs per-head change notes and these operations: change the amount, merge, pause or hold, and close with a surplus transfer.

**S7. A what-if tab (story 8).**
- It holds several scenarios side by side. Each one splits income across destinations: savings accounts, funds, PPF, fixed costs (rent, staff, utilities) and a "life" remainder, with totals and a target. The heads are listed above.

**S8. Income vs allocation (story 6).**
- An older member layout had, per month, total allocated vs a target (the income), with the difference shown. That's the story 6 check.
- Month blocks are labelled "spent from salary of <month>". The budget month follows the pay cycle, not the calendar month.

**S9. Side income with tax set-asides.**
- A member tracks a second income source: income, minus tax withheld at a %, minus a pending-tax provision at a %, minus spends, giving the remaining amount. This isn't in the user stories yet.

**S10. Accounts and cards.**
- The sheets don't track account balances. Accounts and funds appear only as where long-term money was parked, plus one balance list in an older layout.
- A member keeps a list of credit cards (several issuers, some with more than one card). There are no card ledgers or dues.
- Stories 12 and 13 (match the bank to the cent) are therefore new capability, not a copy of the sheets.

**S11. Cumulative ledger across tabs (corrected).**
- In the household workbook, "remaining balance" = previous tab's remaining balance + this tab's current ledger (expected − spends). It is the running ledger carried across model versions. The member workbooks do the same with "Expected" and "Ledger".
- An earlier version of this note said spends weren't subtracted. That was a misreading: the masked output prints only the first cell of a grouped formula range, and the "remaining balance" column's formula is shifted one column from the one printed.

### Questions raised by the sheets (open)

- Q1. **Budget period:** follow the pay cycle ("spent from salary of <month>") or the calendar month? Can two members have different pay dates?
- Q2. **Household → member split:** a per-head ratio, one ratio for all heads, or equal by default?
- Q3. **Sinking funds:** should the app record which account or fund holds each long-term head's money, and check that the holdings add up to the long-term ledgers? For funds, track the amount contributed or the market value?
- Q4. **Periodic goals:** support "amount every N years" heads (spread monthly), alongside monthly and yearly ones?
- Q5. **Head groups:** make the blank-row sections a real level (group → head)? Should spends also carry tags for slicing (story 8), separate from heads?
- Q6. **Quantity × price** on a spend (medicines): needed, or is the amount enough?
- Q7. **Model change operations** from S6: merge heads, pause or hold, close and move the surplus to another head, per-head notes on drafts. Is that the full set? Should a model change record its reason ("salary hike")?
- Q8. **Mid-period changes:** do model changes always start at a period boundary?
- Q9. **Side income:** model income sources with tax withheld and a pending-tax set-aside?
- Q10. **Opening balances:** at go-live, carry today's ledgers and fund holdings over as opening balances, or start fresh? Import the sheets' history?
- Q11. **What-if output:** is a scenario "income split across destinations" (as in S7), a full budget model draft (story 8), or both?
- Q12. ~~S11 quirk~~ resolved: not a quirk, see S11.
- Q13. **Transfers between members:** an older layout had a "giving to spouse" head. Is money moving between members part of "expense splitting" (C11)?

## Decisions

Final, after nine rounds of questions.

**Architecture**
- Encryption: full, on the device, for every workspace. The server stores encrypted changes plus a readable envelope (workspace, row ID, author, time, entity type, action), so it can still enforce membership and entity × action scopes. It never sees content.
  - Stops a stolen disk or backup, and an admin reading the data. Can't stop an admin who changes the code the server sends (true of every web app); this is documented.
  - Recovery: device approval, plus a recovery code per user, plus a key derived from the password.
  - Password: the device runs it through Argon2id and splits the result; one half signs in, the other unlocks the data key and never leaves the device. The server never sees the password. A minimum strength is enforced.
  - Passkey-only users unlock with device approval or the recovery code (no WebAuthn PRF in v1).
  - Crypto: libsodium (WebAssembly, the "sumo" build, which is the one that includes Argon2id) for everything.
  - Consequences, accepted with the choice:
    - Money logic runs only on the device, in TypeScript, so nothing is duplicated on the server.
    - Devices check content rules on receipt.
    - Recurring entries: when a rule is saved, the device writes and signs the occurrences due in the next 60 days, and the server adds each to the change log at its due time. "Confirm first" rules release as pending items. Editing or deleting a rule withdraws its queued occurrences. On key rotation the rotating device rewrites the queue; a revoked device's queued items are dropped and the next earner's device re-queues them. Fallback: the first device to open the app posts anything due; fixed IDs prevent duplicates.
    - Push texts are encrypted on the device.
    - The console and exports are built on the device.
    - Pay-from entries are written once with each workspace's key.
    - Analytics are metadata only.
    - When a member leaves, the workspace key is rotated.
- Full local-first from v1: a client app with a build step, a full local copy, and all views computed on the device. This replaces the carried-over "importmap, no build step" default. Local store: SQLite (official WebAssembly build) in the browser's private file system. Framework: Lit / Web Components, in TypeScript.
  - Sync: our own encrypted change log. The server gives each workspace's changes a sequence number and every device applies them in that order. Changes are signed by the device that made them. Devices upload encrypted snapshots so new devices start from a snapshot plus recent changes. Field-level history comes from the log.
  - Works offline: adding, editing and deleting spends and refunds; all read views; budget model drafts.
  - Online only: members, roles, making a model live, reconciliation.
  - Two offline edits to the same entry: last write wins per field, both versions are kept in the history, and the entry is flagged for review.
  - An offline change that's no longer allowed when it syncs is not applied; it goes to its author's "needs attention" list.
  - The device copy sits in plain browser storage, protected by the device's own lock, and is wiped on sign-out or device revocation. Viewers get no offline copy.
- Database: SQLite on the server, replicated with Litestream. No Postgres.
- Backend: Django. It handles sign-in, passkeys, invites, membership and scopes, ordering and relaying changes, storing locked keys and snapshots, and scheduled push. Background and scheduled work: Celery, with Valkey (a Redis-compatible store) as the queue.
  - Services: `web` (async Django + Litestream), `worker` (Celery worker + beat, same image) and `redis` (the Valkey image; queue only). `web` and `worker` share the data volume. Due items are SQLite rows that beat queues every few seconds; Redis is never backed up and can be wiped without loss. Plain Compose (works as a Portainer-style stack); no Swarm.
  - Live updates: Server-Sent Events, one connection per device (a leader tab, sharing changes with other tabs), only while the app is visible.
  - On open or wake, the app first checks for updates and syncs, showing a loading state. Offline, it shows the saved copy straight away with an "offline" marker.
- Backups: continuous replication to another disk on the home server, plus an off-site copy (any S3-compatible bucket) that's built in but optional.
- Users' own safety net:
  - Every user gets a recovery code at sign-up and can't skip it: they confirm it's saved, and can view or replace it later from a signed-in device.
  - A monthly "export your data" reminder goes, per workspace, to that workspace's earners (so everyone, for their personal workspace). It can be snoozed, not switched off.
  - Automated exports: the settings structure is in v1; the spec and build come later.
- Tenancy: flat workspaces, with no tenant level, and people belong to several. Every user gets a personal workspace automatically; it can't be deleted, and others can join it as viewers only.
  - Household workspaces hold shared heads, joint accounts and debts between members.
  - "Pay-from" grant: a household can pay from a member's personal account. It sees the account's name only. The entry is made once and mirrored into the payer's personal workspace.
  - A member's share of each household head shows up as a linked head in their personal workspace.
  - When a grant is revoked, past entries are kept and the account can't be used for new ones.
- Roles: scopes (entity × action) are the base. Viewer, spender and earner are built-in presets, and earners can create custom roles.
  - Spender: add, edit and delete any spend or refund. Income entries are earner-only.
  - At least one active earner per workspace.
  - No OAuth in v1; scopes are named so they can become OAuth scopes later.
- Any signed-in user can create a workspace. Open sign-up, which the server admin can switch on or off.
- Opt-in analytics go to a collector endpoint run by the project; both the server admin and each user can opt in. The collector is a separate small service, built after v1's core. Its payload is documented and shown before anyone opts in.
- Web + PWA only.
- Hosting: the same setup as Meal Planner. Hostname and port are in private memory only, never in this repo.

**Defaults carried over:** section B, except importmap / no build step (see above). Also:
- Decisions are recorded here.
- Long-form usage docs can go in the GitHub Wiki.
- Install: one `compose.yaml` with three services (see Architecture). Secrets (`DJANGO_SECRET_KEY`, `VAPID_*`) are generated into the data volume on first boot unless set in `.env`; losing them loses no data.
- Settings go in `.env`. Names: `IRONBANK_*` for the app, `DJANGO_*` for Django settings, and standard tools keep theirs (`WEB_CONCURRENCY`, `CELERY_WORKER_CONCURRENCY`, `REDIS_URL`, `VAPID_*`, `LITESTREAM_*`). Rails internals don't carry over.
  - The README documents every setting, including those with defaults: the default, how it works and how to override it. `REDIS_URL`, for example, is filled in by Compose to point at the queue service.
  - No SSL variables: `IRONBANK_URL` decides. With `https://`, the app trusts the reverse proxy's HTTPS header, marks cookies secure, sends HSTS and redirects HTTP. With `http://localhost`, none of that. With any other `http://` address, the app refuses to start and points to the README.
  - The port is published on `127.0.0.1` by default, so only a proxy on the same machine reaches it; the README says how to change that for a proxy elsewhere.
  - Concurrency: `WEB_CONCURRENCY` and `CELERY_WORKER_CONCURRENCY` default to 2. No hard maximum; the README advises web ≤ CPU cores and worker 1–2, and the app logs a warning on boot if either is above the core count.
- Images: ours builds on Docker's hardened Python image (CI logs in to pull it; users pull ours from GHCR with no login). The queue uses the official `valkey` image.
- Sign-in: a device stays signed in until it's signed out or revoked; the session renews quietly when used, and expires after long disuse (about 6 months). The data key stays on the device, under the device's own lock. A "Signed-in devices" list lets any device revoke others. Optional app lock on open: a PIN or a passkey prompt.
- HTTPS is required (`localhost` exempt): passkeys, the offline app, push and the device's saved copy need it. The README shows the easiest ways to get it (Caddy, Tailscale). No plain-HTTP mode.

**Repo, CI, licence**
- GitHub Actions + GHCR, multi-arch images on native runners. Check that public-repo minutes are free first.
- CI jobs: tests, image build + boot check, secret detection, Ruff with its security (Bandit) rules, `manage.py check --deploy`, pip-audit, npm audit, release on a `vX.Y.Z` tag, scheduled security scan.
- Dependabot: alerts plus weekly grouped version-update PRs, never auto-merged.
- Add the CI job names to the ruleset's required checks once CI exists.
- Licences: AGPL-3.0-or-later for code; CC BY-NC-SA 4.0 for everything else (docs, logo, design assets).
- Repo files: a `.gitignore` for Python and Node; README from `readme-template` with badges; CHANGELOG, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY.
- This file is the decision record. `init_prompt.md` and `architecture.md` stay unchanged, as a record of the starting point.

**Money and accounts**
- Currency:
  - A workspace picks a default currency when it's created. A personal workspace takes its default from the user's profile.
  - Each account and each head has one currency.
  - Entries can be in any currency and are never converted.
  - A cross-currency entry stores both amounts, as typed by the user; no rate is involved.
  - The member split, rounding, the income = outgoing check and the holdings check all run per currency.
  - Reports, charts and summaries are broken down by currency by default (this can be switched off).
- Account types: savings, current, credit card, cash, wallet, fixed/recurring deposit, provident fund, mutual funds, loans, and user-defined types, all with generic labels. Every account must match its institution to the cent.
- Investments:
  - Tracked on a contributions basis only.
  - They reconcile against the invested (cost) amount.
  - Credited interest is entered as income.
  - Gains or losses are entered only when money actually comes out.
- Loan and card EMIs: the app works out the principal/interest split from the rate and tenure, and the user can adjust it.
- Joint accounts: shared access only, no ownership shares.
- Credit cards: billing cycle, statement balance, due-date reminders, card EMIs, several cards per issuer.
- Reconciliation:
  - Enter the institution's balance on a date; the app shows the difference and helps find it.
  - Debts between members must net to zero on both sides.
  - The app also checks continuously that money in accounts = head balances + unallocated money.
- Import: the app generates a CSV template for the accounts the user picks (with an account column when several are picked). Unassigned rows go to an "uncategorised" list, and likely duplicates are flagged.
- Double-entry underneath, hidden in the interface. Every spend touches an account and a budget. Transfers, card payments, refunds, fees, interest and cashback aren't counted as spend.
- Amounts are stored as integers in each currency's minor unit.

**Budgets**
- Periods: set per workspace, as a fixed day of the month, a rule, or started by hand.
  - Members can have different pay dates.
  - The household has its own period, and member shares are posted when it starts.
  - Recurring due dates that fall on a weekend can stay, move earlier or move later. There are no holiday calendars.
- Head types: monthly, yearly (spread monthly), every N years (spread monthly), and target by a date. A target's monthly amount is recalculated each period.
- Structure: group → head, plus free tags on spends. Each spend goes to one head.
- Household → member split:
  - One ratio, which a head can override. A new head's form pre-fills the default ratio, and the user confirms or overrides it.
  - When members change, ask how to readjust.
  - Shares use largest-remainder rounding.
- Deficits: a new allocation repays a deficit first; positive balances keep accumulating.
- Long-term heads ↔ accounts: many-to-many, with an amount earmarked per account per head. The app checks holdings against ledgers.
- Amount only, no quantity × price.

**Members and income**
- Debts between members ("A paid for B") with settle-up, and transfers between members.
- No outsiders in splits.
- Income: expected income per period plus actuals.
- Per member, per period: income − allocations − leftovers = 0. Leftovers are income not allocated to any head, moved to an account chosen each period; unspent head balances stay in their head.
- No side-income tax set-asides for now.

**Entries:** full field-level edit history, and deleted entries can be restored. Recurring entries are auto-posted or confirmed, set per entry.
- Frequencies: daily through annually.
- Rules like "every 3rd Friday".

**Budget models**
- A model covers heads, amounts, splits and expected incomes. It changes only at a period start.
- Operations:
  - change amount, add, rename, merge, split, move group, change type, change ratio;
  - change expected income;
  - pause and resume;
  - close and move the surplus;
  - change the holding account;
  - change a target's amount or date;
  - per-head notes and a reason for the change.
- Drafts: several at once, compare against live, a projection over N periods, and a marker in views where a model took effect.
- What-if: full model drafts plus quick income-split scenarios, side by side.

**Views and analysis**
- Daily log, group/head pivot, ledger/balance view, multi-month wide view, over/under.
- Custom pivots, a read-only SQL console, clean exports. The console works on a read-only snapshot of what the user can see; it's a scope, and earners have it by default.
- Filters, plus saved views.

**Toolbox** (after v1): goal planner, loan/EMI calculator with prepayment, debt payoff planner, deposit/provident fund maturity, emergency fund runway, "can I afford it", recurring cost audit, savings rate and trend, inflation-adjusted goal, retirement/financial independence, rent vs buy, raise planner, net worth snapshot, year-end review.
- The retirement tool covers inflation, earnings, retirement age, life expectancy and withdrawal plans, with linear and inflation-adjusted (purchasing power) options. It solves both ways: target corpus ↔ withdrawal amount.

**Design**
- Handwritten style for headings and decoration only.
- A monospace font (OFL licence) for amounts, right-aligned.
- Keep the name "ironbank", with an original logo.

**Migration:** start fresh with opening balances; no history import.

**Scope:** v1 is everything except the toolbox. Build order:
1. Workspaces, auth, members, roles, plus the sync engine and client shell
2. Accounts, double-entry, reconciliation, import
3. Heads, budgets, ledgers, splits, income check
4. Recurring entries, history, debts, reminders
5. Models
6. Views, analysis, exports, console

**Reminders:** in-app, plus Web Push with details (going through the browser makers' push services is fine). Each device writes upcoming reminder texts ahead of time, encrypted for each push subscription; the server only sends them at the scheduled time.

**Cleanup:** the Excel exports are deleted (verified). The scratchpad masked outputs stay until the plan is final.
