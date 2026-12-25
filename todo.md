# Later

This file lists all the items that v1 does not include, by decision. The decisions for each item are in `prompt_enhancement.md` → `## Decisions`.

## After v1

- **Toolbox:** write a spec for each tool independently, then build the tool:
  - Goal planner
  - Loan/EMI calculator with prepayment
  - Debt payoff planner
  - Deposit/provident fund maturity
  - Emergency fund runway
  - "can I afford it"
  - Recurring cost audit
  - Savings rate and trend
  - Inflation-adjusted goal
  - Retirement/financial independence: inflation, earnings, retirement age, life expectancy and withdrawal plans. It has linear and inflation-adjusted alternatives. It finds the target corpus from the withdrawal amount, or the withdrawal amount from the target corpus (target corpus ↔ withdrawal amount)
  - Rent vs buy
  - Raise planner
  - Net worth snapshot
  - Year-end review.
- **Automated exports:** v1 keeps only the settings for the schedule and the destination. These items do not have a spec or a build at this time:
  - **Destinations:** a download, a cloud folder, or an encrypted copy to the off-site bucket.
  - **How they run:** on a device, at the next time that a person opens the app after the due date. This is because the server cannot read the data.
- **Analytics collector:** a small separate service, which comes after the core of v1. The app sends nothing until this service exists. The app documents the payload, and shows it before a person opts in.

## Not in v1, designed to allow later

- **OAuth:** the scopes (entity × action) have names from the start, thus they can become OAuth scopes.
- **Unlocking with a passkey** (WebAuthn PRF extension): one more alternative to unlock, for users who have only a passkey. It can come when the support in all browsers is equal. v1 uses device approval or the recovery code.
- **Side-income tax set-asides:** not included at this time.

## CI

CI is in `.github/workflows`. The two items that waited for CI are done:
- **Runner minutes:** the release workflow builds each architecture on a native runner (`ubuntu-24.04` and `ubuntu-24.04-arm`). These are standard runners. GitHub does not charge for standard runners in public repositories (examined 2026-12-25).
- **Required checks:** the branch ruleset requires the CI jobs `tests`, `e2e`, `lint`, `boot` and `secrets`. It does not require the jobs `docs` and `reproducible` at this time.

## Not planned; revisit only if needed

- **Native apps** (iOS, Android, desktop). v1 is only web + PWA. Native apps from a separate store are the only way to close the "admin changes the code the server sends" limit.
- **Plain-HTTP use:** HTTPS is necessary. The project examined a session-only HTTP mode, or a mode that keeps data in IndexedDB, and rejected them.
- **Holiday calendars**, to move recurring due dates (v1 does this only for weekends).
- **Importing history** from the old sheets (v1 starts with no history, only with opening balances).
- **Currency conversion** (v1 does not convert at all. A cross-currency entry keeps the two amounts).
- **Market value of investments** (v1 records only the contributions).
