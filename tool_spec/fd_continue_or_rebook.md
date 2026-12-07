# Build a Reusable Fixed Deposit Break-or-Continue Calculator (India)

I want you to design and build a comprehensive, reusable Excel calculator (.xlsx) that helps determine whether it is financially beneficial to prematurely close an existing fixed deposit (FD) and reinvest the proceeds into a new FD offering a higher interest rate.

The workbook should be suitable for personal use as well as distribution to other people. It should be bank-agnostic, meaning it must not rely on the rules of any specific bank.

## 1. Background and objective

The scenario involves cumulative/reinvestment fixed deposits in India, where:

- Interest is compounded quarterly.
- Interest is accumulated and paid at maturity rather than periodically.
- The existing FD may have been booked at a lower interest rate and for a longer tenure.
- A certain amount of time may already have elapsed since the existing FD was booked.
- New FDs may offer higher interest rates but for different tenures.
- Premature closure may result in:
  - A lower applicable interest rate based on the actual holding period.
  - A premature withdrawal penalty.
  - A resulting reduction in the interest payable.
- Despite the penalty and reduction in interest, the entire amount received on premature closure (original principal plus interest payable after adjustments) will be reinvested into the new FD.

The objective is to compare the financial outcome of:

**Option A: Continue**
Keep the existing FD until its contractual maturity.

**Option B: Break and rebook**
Close the existing FD today, reinvest the entire closure proceeds into a new cumulative FD, and compare the resulting value against Option A.

The calculator must determine which option produces the higher financial value.

## 2. Core financial principle

The comparison must be performed from today's date onwards, not from the original FD booking date.

The original FD's historical performance is not the decision variable. What matters is the future value of the two alternatives, taking into account:

- Existing FD's remaining tenure.
- New FD's tenure.
- Existing FD's contractual interest rate.
- New FD's interest rate.
- Actual or estimated premature closure proceeds.
- Reinvestment returns when maturity dates differ.
- Tax implications.

Do not compare interest rates in isolation.

## 3. Input requirements

### A. Existing FD details

Provide editable inputs for:

1. Original principal amount (INR).
2. Original annual interest rate (%).
3. Original tenure (months or years).
4. FD booking date (optional, if date-based calculations are supported).
5. Proposed premature closure date / comparison starting date.
6. Actual elapsed tenure.
7. Remaining tenure.

The remaining tenure should be calculated as:

Original tenure − elapsed tenure.

Allow users to enter dates or durations, but avoid inconsistent inputs. If both dates and durations are supplied, validate that they agree.

### B. Premature closure details

Support two methods.

**Method A — Actual bank-quoted closure proceeds (preferred)**

Allow the user to enter the exact amount the bank confirms will be payable upon premature closure.

This amount must include:
- Original principal.
- Interest payable based on the applicable slab rate.
- Any premature withdrawal penalty.
- Any other applicable adjustments made by the bank.

The entire amount must be treated as the principal of the new FD.

Do not deduct the penalty again if the user has already entered the final closure proceeds.

**Method B — Estimated closure proceeds (optional)**

Allow users to estimate closure proceeds by entering:

1. Applicable annual interest rate for the actual holding period (%).
2. Premature closure penalty (%).
3. Penalty calculation methodology.

Provide at least these two configurable penalty methods:

- Subtract penalty percentage points from the applicable interest rate.
- Reduce the calculated interest amount by the penalty percentage.

For the first method:

Effective rate = Applicable slab rate − Penalty percentage points.

For the second method:

Calculate interest at the applicable slab rate and reduce the calculated interest by the penalty percentage.

Make the methodology selectable rather than assuming all banks follow the same rules.

The estimator should also include validation to prevent negative effective interest rates or invalid inputs.

Clearly state that this is an approximation, because banks may use actual-day calculations, specific rate slabs, minimum holding periods, special rules and different compounding conventions.

Where possible, allow users to enter the actual applicable slab rate rather than attempting to infer it from a generic bank rule.

The actual bank-quoted closure proceeds should remain the preferred method.

### C. New FD details

Provide editable inputs for:

1. New annual interest rate (%).
2. New FD tenure (months or years).
3. Compounding frequency (quarterly by default).
4. New FD booking date (optional).

The new FD principal must automatically equal the entire premature closure proceeds.

Do not use the original FD principal as the new FD principal.

### D. Reinvestment assumptions

The two FDs may have different maturity dates.

Provide an editable assumed reinvestment interest rate for the period following the maturity of whichever FD matures earlier.

For example:

- Existing FD has 30 months remaining.
- New FD has a 24-month tenure.
- New FD matures six months before the existing FD.
- Reinvest the new FD's maturity proceeds for the additional six months using the assumed reinvestment rate.

Also support the reverse situation, where the existing FD matures first.

The common comparison date should be the later of the two maturity dates.

Clearly identify reinvestment assumptions as estimates, not guaranteed future returns.

## 4. Calculation methodology

### A. Quarterly compounding

Use the following formula for cumulative FD calculations:

FV = P × (1 + r/4)^(4t)

Where:

- FV = Future value.
- P = Principal.
- r = Annual nominal interest rate in decimal form.
- t = Tenure in years.

For monthly tenure inputs, convert months into years or use the equivalent fractional-quarter exponent.

Use a configurable compounding frequency where practical, with quarterly compounding as the default.

Be careful to distinguish nominal annual interest rates from effective annual yields.

### B. Option A — Continue existing FD

Calculate the contractual maturity amount of the existing FD using:

- Original principal.
- Original contracted interest rate.
- Original contractual tenure.

The continuation value at the common comparison date should include any additional reinvestment required if its maturity occurs before the common comparison date.

Do not incorrectly calculate the existing FD's continuation value by simply compounding the original principal for the remaining tenure. The existing FD's original maturity value must reflect its full original tenure.

### C. Option B — Break and rebook

Calculate:

New FD principal = Actual or estimated premature closure proceeds.

Then calculate the new FD's maturity value using:

- New FD principal.
- New FD interest rate.
- New FD tenure.

If the new FD matures before the common comparison date, reinvest its maturity proceeds at the assumed reinvestment rate for the remaining period.

### D. Common comparison date

Compare both options at the same future date.

Common comparison horizon = Maximum of:

- Existing FD's remaining tenure.
- New FD's tenure.

For either option that matures before this date, apply the assumed reinvestment rate to its maturity proceeds.

### E. Final comparison

Calculate:

1. Option A value at common comparison date.
2. Option B value at common comparison date.
3. Incremental gain/loss before tax.
4. Incremental gain/loss after tax (simplified illustration).
5. Percentage difference between the alternatives.
6. Indicative winner:
   - Break and rebook.
   - Continue existing FD.
   - Financially equal.

Also calculate the effective annualised return from today's date for both alternatives, if possible.

## 5. Tax treatment — India

Tax should be incorporated, but it must be handled carefully.

My initial understanding is that if the same marginal tax rate applies to both scenarios, taxation should not materially change which option is better.

For example, if Option A produces ₹1 lakh of incremental interest and Option B produces ₹1.10 lakh, taxation at the same marginal rate reduces both returns proportionately but generally does not reverse their ranking.

However, account for the following nuances:

- Cumulative FD interest is generally taxable annually on an accrual basis, even if received only at maturity.
- Tax should not automatically be treated as payable only at maturity.
- TDS is not the same as the final tax liability.
- Different maturity dates and interest accrual patterns may affect tax timing.
- The additional interest could potentially affect the taxpayer's applicable slab or surcharge.

Provide two comparison outputs:

**Pre-tax comparison:** The primary financial comparison.

**Simplified after-tax comparison:** Apply the marginal tax rate, including cess, to the incremental interest difference.

Where feasible, develop an additional annual accrual-based tax model that calculates tax cash flows by financial year, rather than assuming tax is payable at maturity.

Allow the user to enter their marginal tax rate, including cess and applicable surcharge.

Clearly label simplified tax calculations as estimates, not a complete Indian income-tax computation.

## 6. Excel workbook structure

Create a professional, easy-to-use Excel workbook with at least these sheets:

### Sheet 1: FD Calculator

Include:

- Clearly grouped input sections.
- Existing FD inputs.
- Premature closure inputs.
- New FD inputs.
- Reinvestment assumptions.
- Tax assumptions.
- Automatically calculated results.
- Clear indication of the financially preferable option.

Use:
- Yellow cells for editable inputs.
- Green cells for key outputs.
- Neutral colours for supporting calculations.
- Appropriate currency formatting (INR).
- Percentage formatting.
- Data validation.
- Input comments explaining what each field means.
- Formula protection where practical, without preventing users from editing inputs.

### Sheet 2: Read Me / Instructions

Explain:

- What the calculator does.
- How to use it.
- Definitions of every important input.
- How actual closure proceeds should be obtained.
- How the optional penalty estimator works.
- Why both FD values must be compared at a common future date.
- Tax assumptions and limitations.
- Reinvestment assumptions.
- Important caveats concerning bank-specific rules.

### Sheet 3: Detailed Calculations (recommended)

Show the intermediate calculations for both options, including:

- Original FD maturity value.
- Estimated accrued value at the proposed closure date.
- Premature closure proceeds.
- Applicable slab rate.
- Penalty calculation.
- New FD principal.
- New FD maturity value.
- Additional reinvestment period.
- Final values at the common comparison date.

Make the calculations transparent and auditable.

## 7. User experience and distribution requirements

The workbook must be suitable for someone who has never used it before.

Requirements:

- No macros or VBA.
- Compatible with Microsoft Excel.
- Prefer formulas compatible with Google Sheets where practical.
- Avoid unnecessary complexity in the main calculator sheet.
- Include sensible illustrative default values.
- Clearly distinguish user inputs from calculated fields.
- Include validation for invalid or contradictory tenures and dates.
- Do not require users to understand bank-specific penalty policies.
- Include a clear disclaimer that the estimator is not a substitute for the bank's official premature-closure quote.

## 8. Important calculation checks

Before delivering the workbook, independently verify:

1. The existing FD's maturity value uses its full original tenure.
2. The new FD starts with the full closure proceeds, including interest payable after penalties.
3. The premature closure penalty is not deducted twice.
4. The applicable slab rate is used for estimated closure proceeds, not the original contracted rate.
5. Both alternatives are compared at exactly the same future date.
6. The earlier-maturing FD receives the assumed rollover treatment.
7. The tax calculation is not incorrectly presented as a complete Indian tax computation.
8. Zero or negative effective rates and invalid tenures are handled appropriately.
9. The workbook recalculates correctly when inputs are changed.
10. All formulas and references are correct after inserting or moving rows.

Include at least three test cases:

- Same remaining and new FD tenure.
- New FD matures earlier.
- Existing FD matures earlier.

Check the results independently using manual calculations or a separate calculation script.

## 9. Deliverable

Generate the actual Excel workbook (.xlsx), not just a description of how to build it.

Provide a downloadable link.

Also briefly explain:

- What sheets are included.
- Which inputs users should edit.
- How the calculator handles premature closure.
- What assumptions remain approximate.
- Any known limitations.

Prioritise mathematical correctness, transparency and reusability over visual complexity.

If any essential assumption is unclear, ask me a clarifying question before making it. Do not silently invent financial or banking rules.