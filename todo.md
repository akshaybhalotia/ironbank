# Later

Everything deliberately left out of v1. Decisions behind each item are in `prompt_enhancement.md` → `## Decisions`.

## After v1

- **Toolbox:** spec each tool separately, then build:
  - goal planner;
  - loan/EMI calculator with prepayment;
  - debt payoff planner;
  - deposit/provident fund maturity;
  - emergency fund runway;
  - "can I afford it";
  - recurring cost audit;
  - savings rate and trend;
  - inflation-adjusted goal;
  - retirement/financial independence (inflation, earnings, retirement age, life expectancy, withdrawal plans; linear and inflation-adjusted options; solves target corpus ↔ withdrawal amount);
  - rent vs buy;
  - raise planner;
  - net worth snapshot;
  - year-end review.
- **Automated exports:** v1 stores only the schedule and destination settings. Still to spec and build:
  - **Destinations:** a download, a cloud folder, or an encrypted copy to the off-site bucket.
  - **How they run:** on a device, the next time one opens the app after the due date, since the server can't read the data.
- **Analytics collector:** a small separate service, built after v1's core. Nothing is sent until it exists. The app documents the payload and shows it before anyone opts in.

## Not in v1, designed to allow later

- **OAuth:** scopes (entity × action) are already named so they can become OAuth scopes.
- **Unlocking with a passkey** (WebAuthn PRF extension): an extra unlock option for passkey-only users once browser support is even. v1 uses device approval or the recovery code.
- **Side-income tax set-asides:** left out for now.

## When CI exists

- Check that GitHub Actions minutes are free for public repos before relying on native multi-arch runners.
- Add the CI job names to the branch ruleset's required checks.

## Not planned; revisit only if needed

- **Native apps** (iOS, Android, desktop). v1 is web + PWA only. Native apps from a separate store are the only way to close the "admin changes the code the server sends" limit.
- **Plain-HTTP use:** HTTPS is required. A session-only HTTP mode, or saving data in IndexedDB, was considered and dropped.
- **Holiday calendars** for moving recurring due dates (v1 handles weekends only).
- **Importing history** from the old sheets (v1 starts fresh with opening balances).
- **Currency conversion** (v1 never converts; cross-currency entries store both amounts).
- **Market value of investments** (v1 tracks contributions only).
