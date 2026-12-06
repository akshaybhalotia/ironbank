# Goal

Building a self hosted web app for financial management on a home server

## User stories

1. this is accounting, budgeting and expense splitting - all in one
2. budgets have two main categories: monthly (regular) and long term (irregular)
3. for each budget (all types), there is first a household quota and then that can be distributed to the members in any ratio (percentage, parts or exact amount)
4. there are several bank accounts and credit cards to spend from, each member can manage their own (account for joint account ownership as well)
5. account for spends and refunds - each of them can be entered by anyone and then they can change spender, where it was spent from, what budget it falls under, etc. but maintain logs of who entered what and when (and the edits)
6. each members incoming amounts should match the outgoing amounts every month (there can be designated accounts for leftovers as well). The incoming amounts can change over time, highlight the difference from their incoming to the budget allocated (could be positive or negative)
7. maintain running ledgers for every budget, which can go to negative as well. That would just mean borrowing from the future of same budget and when it's again allocated in the subsequent month('s) it gradually climbs back to 0 or positive
8. data analysis is also a key part of this - slicing the spends by different budgets and categories, trend lines of spends in each budget, comparison of ovebudget and underbudget every month / year, etc. are basic must haves, but also ensure advanced analysis is possible
8. what if modeling capabilities would make this stand out of usual budgeting apps - if I know that either incomes or expenses/budgets are changing, I should be able to plan for it starting from the existing budget model without changing the one that works, this new model can then either be saved as draft, made live, or discarded. There can be more than one drafts at any point.
9. show some form of distinction when new budget model is applied, and maintain history of the previously used models as well
10. search, filters and views should allow one to look at and find historical entries as easily as it would be possible on a spreadsheet
11. different views of the same data, starting with simplest as just a daily log of expenses, to something customizable like a category grouped, budget wise pivot of expenses and balances, or something like a balance sheet/ledger view, to something as advanced as yearly/multi month view with 2 each columns for budgets and their account and expenses and their names separate for every month but summed up next to the budget name on a single row
12. at an individual level, whether part of a household or not, every balance should match down to the cent. If this happens, household balance would also match (state of eventual consistency).
13. Reliability/accuracy should be so high that I shouldn't need to look at my bank balance or credit card dues after the first time setup - the app numbers should track it as my bank would (of course provided I make all the entries diligently).
14. three roles overall - viewer, spender, earner. Viewers can look at and export data and charts, spenders can only add expense entries, and earners can do everything including user and role management.
15. expenses can be set to recurring, with various frequency options (and a way to change going forward or delete/stop)
16. Small financial toolbox to go with it - stuff like an EMI calculator, cost projector, repayment chart generator, FD continue vs rebook vs tenure comparison over different rates, etc. to help make day to day decisions (each of them will need to be specced out separately but also need more such ideas)
17. use bright colors with pencil stroke/handwritten sort of design language with background as a paper/diary feel, and design a logo fitting the design language and repo name

## Architecture

Refer [architecture.md](./architecture.md).

## Structure

- git platform based runners: include actions for test, build, secret-detection, SAST, and release
- register the container with the platform's native open registry
- copy the repo structure from [readme template repo](https://github.com/akshaybhalotia/readme-template)
- use badges for build, release deploy, test, etc. actions
- code license under AGPL, everything else under CC-BY-NC-SA
