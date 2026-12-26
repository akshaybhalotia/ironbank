// Loans (build.md, Step 2: Loans). This file holds the terms in the form, and
// the page of a loan with its burndown and numbers. It also holds the sheet
// that changes the terms from an EMI. The math is in loan.ts.
// From step 3, EMIs and part-payments change the amount that is left (4a).
import {html, nothing, svg, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type * as wire from '../../wire.ts';
import {call, error, offline, saved, screenState} from '../util.ts';
import {ACCENTS, DEFAULT_ACCENT} from '../colours.ts';
import {isoDay, owedSign, localDay} from '../words.ts';
import {LOAN_TYPES, NAME_MAX} from '../../content.ts';
import {formatAmount, parseAmount, typedAmount} from '../../money.ts';
import {
  changeTerms,
  compounded,
  emiSplit,
  fromBase,
  reworkEmis,
  emiCount,
  emiFor,
  interest,
  leftAt,
  leftBefore,
  type Loan,
  type Paid,
  MAX_EMIS,
  periodRate,
  plan,
  planStart,
  readSegment,
  segmentAt,
  type Row,
  type Segment,
  type Unit,
  unitOf,
  UNITS,
} from '../../loan.ts';
import * as readers from '../../check.ts';

/**
 * The fields of an account, as the engine gives them. The code reads the terms
 * of a loan and the other fields where it uses them.
 */
export type LoanFields = Readonly<Record<string, unknown>>;
/** An account, with only the fields for the amount owed on it. */
type Owed = {side?: string; opening: number};
/** The account of a loan, as its page reads it. */
export type LoanAccount = LoanFields &
  Owed & {
    id: string;
    name: string;
    type: string;
    currency: string;
    minor: number;
    opened: string;
    balance: number;
    emiDues?: readonly string[];
  };
/** The currency of an amount, to write the amount as text. */
type Priced = {currency: string; minor: number};
/**
 * An entry on the account of a loan, with only the fields for the amount
 * owed. The code reads its date and due day where it uses them.
 */
export type LoanEntry = LoanFields & {id: string; type: string; moved: number};
/**
 * A rate and the time between EMIs, as a form holds them while the user types
 * them.
 */
type RateTerms = {
  rate: string;
  rate_per: Unit;
  every: string;
  every_unit: Unit;
  split: 'p' | 'c';
};
/**
 * The terms of a loan, as the add form holds them while the user types them.
 */
export type LoanDraft = RateTerms & {
  lent_to: string;
  nameTouched: boolean;
  principal: string;
  emis: boolean;
  tenure: string;
  tenure_unit: Unit;
  first_emi: string;
  emi: string;
  emiOpen: boolean;
  opening: string;
  openingTouched: boolean;
  type?: string;
  base?: string;
};
/** A text field of a form for the terms of a loan. */
export type TermsKey =
  | 'principal'
  | 'opening'
  | 'rate'
  | 'every'
  | 'tenure'
  | 'first_emi'
  | 'emi';
/** A field of a form that selects a unit of time. */
type UnitKey = 'rate_per' | 'every_unit' | 'tenure_unit';
/**
 * The state of a loan chart on the page: the EMI that the pointer is on, and
 * if the numbers of the chart show.
 */
type ChartState = {loanHover?: number | null; loanNumbers?: boolean};
const chartState = screenState<ChartState>(() => ({}));
const optStr = readers.opt(readers.str);
const optNum = readers.opt(readers.num);
const DAYS: Record<Unit, number> = {d: 1, w: 7, m: 365 / 12, y: 365};

/**
 * Read the terms of a loan from its account.
 *
 * @param a - The fields of the account.
 * @returns The sets of terms, or an empty list if the loan has no schedule.
 * @throws `Malformed` if the terms are not correct.
 */
const termsOf = (a: LoanFields): Segment[] =>
  a.terms === undefined ? [] : readers.listOf(a.terms, readSegment, 'terms');
/**
 * Read the date of an entry.
 *
 * @param e - The entry.
 * @returns The date.
 * @throws `Malformed` if the date is not text.
 */
const dateOf = (e: LoanFields): string => readers.str(e.date, 'date');
/**
 * Read the value of a field: an input or a select.
 *
 * @param t - The target of the event.
 * @returns The value of the field.
 * @throws `Malformed` if the target is not a field.
 */
const valueOf = (t: EventTarget | null): string =>
  t instanceof HTMLSelectElement ? t.value : readers.fieldValue(t);

/**
 * Find if an account is a loan.
 *
 * @param a - The account.
 * @returns `true` if the type of the account is a loan type.
 */
export const isLoan = (a: {type: string}): boolean =>
  LOAN_TYPES.includes(a.type);
const UNIT: Record<Unit, [one: string, many: string, adj: string]> = {
  d: ['day', 'days', 'daily'],
  w: ['week', 'weeks', 'weekly'],
  m: ['month', 'months', 'monthly'],
  y: ['year', 'years', 'yearly'],
};
const MON = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const MONTH = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * Write the period of a rate, for example "a year".
 *
 * @param u - The unit of time.
 * @returns The period.
 */
const per = (u: Unit) => `a ${UNIT[u][0]}`;
/**
 * Write the time between EMIs, for example "every month" or "every 2 weeks".
 *
 * @param n - The number of units.
 * @param u - The unit of time.
 * @returns The text.
 */
export const everyText = (n: number, u: Unit): string =>
  n === 1 ? `every ${UNIT[u][0]}` : `every ${n} ${UNIT[u][1]}`;
/**
 * Write a rate as a percent.
 *
 * The rate 90000 is "9.00%". The text has 2 to 4 decimal places.
 *
 * @param r - The rate, in units of 0.0001 percent.
 * @returns The rate as text.
 */
export const rateText = (r: number): string =>
  `${(r / 10000).toFixed(4).replace(/0{1,2}$/, '')}%`;
/**
 * Write a month and its year, for example "Jan 2026".
 *
 * @param iso - The date, as "YYYY-MM-DD".
 * @returns The month and the year.
 */
const monYear = (iso: string) =>
  `${MON[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
/**
 * Write a date, for example "1 Jan 2026".
 *
 * @param iso - The date, as "YYYY-MM-DD".
 * @returns The date as text.
 */
export const fullDay = (iso: string): string =>
  `${+iso.slice(8, 10)} ${MON[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
/**
 * Format an amount in its currency.
 *
 * @param a - The currency and its decimal places.
 * @param units - The amount, in the smallest unit of the currency.
 * @returns The amount as text.
 */
const money = (a: Priced, units: number) =>
  formatAmount(units, a.currency, a.minor);

/**
 * Read the loan in the form that loan.ts reads (3a).
 *
 * If the EMIs were calculated on the amount that was left, the loan uses
 * `emi_base` (12b).
 *
 * @param a - The fields of the account.
 * @returns The loan, or null if the loan has no schedule.
 * @throws `Malformed` if a field of the loan has an incorrect type.
 */
export const loanOf = (a: LoanFields): Loan | null => {
  const terms = termsOf(a);
  const first = optStr(a.first_emi, 'first_emi');
  return terms.length && first
    ? {
        principal:
          optNum(a.emi_base, 'emi_base') ??
          readers.num(a.principal, 'principal'),
        first_emi: first,
        terms,
      }
    : null;
};
/**
 * Get the starting balance as an amount owed.
 *
 * @param a - The account.
 * @returns The amount owed at the start. An amount that is owed is more than 0.
 */
const owedOpening = (a: Owed) => owedSign(a) * a.opening;
/**
 * Find if a loan is paid off, or paid back.
 *
 * A loan is paid off if nothing is owed. This includes a loan with more paid
 * than owed. The sticker "Loan paid off" uses the same rule (stickers.ts,
 * `paidOffOn`).
 *
 * @param a - The account.
 * @returns `true` if nothing is owed.
 */
export const paidOff = (a: {side?: string; balance: number}): boolean =>
  owedSign(a) * a.balance <= 0;
/**
 * Calculate the amount owed at the end of a day.
 *
 * The amount comes from the starting balance and the entries that are
 * recorded at this time.
 *
 * @param a - The account.
 * @param entries - The entries of the account.
 * @param day - The day.
 * @returns The amount owed.
 * @throws `Malformed` if the date of an entry is not text.
 */
export const owedAt = (
  a: Owed,
  entries: readonly LoanEntry[],
  day: string
): number =>
  owedSign(a) *
  (a.opening +
    entries.filter(e => dateOf(e) <= day).reduce((sum, e) => sum + e.moved, 0));
/**
 * Calculate the amount owed before a day, without the entries in `skip`.
 *
 * The principal and the interest of an EMI paid on that day come from this
 * amount (3a). The page and the sheet use it.
 *
 * @param a - The account.
 * @param entries - The entries of the account.
 * @param date - The day.
 * @param skip - The ids of the entries that the sum does not include.
 * @returns The amount owed.
 * @throws `Malformed` if the date of an entry is not text.
 */
export const owedBefore = (
  a: Owed,
  entries: readonly LoanEntry[],
  date: string,
  skip: string[] = []
): number =>
  owedSign(a) *
  (a.opening +
    entries
      .filter(e => dateOf(e) < date && !skip.includes(e.id))
      .reduce((sum, e) => sum + e.moved, 0));

/**
 * List the EMIs of the loan that are not recorded, oldest first (2a).
 *
 * The list starts from the day that the loan started in tallybound. Only this
 * code calculates the list.
 *
 * @param a - The fields of the account.
 * @param entries - The entries of the account.
 * @param skip - The id of an EMI entry that does not count, if there is one.
 * @returns The due dates of the EMIs.
 * @throws `Malformed` if a field of the loan or an entry has an incorrect type.
 */
export function unrecorded(
  a: LoanFields & {opened: string},
  entries: readonly LoanEntry[],
  skip?: string
): string[] {
  const l = loanOf(a);
  if (!l) return [];
  const dues = new Set(
    entries
      .filter(e => e.type === 'emi' && e.id !== skip && e.due)
      .map(e => readers.str(e.due))
  );
  return plan(l)
    .map(r => r.date)
    .filter(d => d >= a.opened && !dues.has(d));
}

/**
 * Write the line of a loan in Books, which is also the start of the line on
 * its page. Example: "Loan given to Friend".
 *
 * @param a - The fields of the account.
 * @returns The line.
 * @throws `Malformed` if `lent_to` is not text.
 */
export const loanLabel = (a: LoanFields & {type: string}): string => {
  const lentTo = optStr(a.lent_to, 'lent_to');
  return a.type === 'loan_given'
    ? lentTo
      ? `Loan given to ${lentTo}`
      : 'Loan given'
    : 'Loan taken';
};
/**
 * Write the meta line of a loan in Books.
 *
 * @param a - The account of the loan.
 * @returns The label, then "Paid off", "Paid back", "No schedule", or the
 * number of EMIs paid.
 * @throws `Malformed` if a field of the loan has an incorrect type.
 */
export function loanMeta(a: LoanAccount): string {
  if (paidOff(a))
    return `${loanLabel(a)}. ${a.type === 'loan_given' ? 'Paid back' : 'Paid off'}`;
  const l = loanOf(a);
  if (!l) return `${loanLabel(a)}. No schedule`;
  const rows = plan(l);
  const dues = new Set(readers.listOf(a.emiDues ?? [], readers.str));
  return `${loanLabel(a)}. ${rows.filter(r => dues.has(r.date)).length} of ${rows.length} EMIs paid`;
}

const termsAt = segmentAt; // The terms that apply to an EMI.

/**
 * Write the terms of a loan in one line.
 *
 * Example: "9.00% a year, 60 EMIs of ₹12,455.01 from Jan 2026". If the EMIs
 * are not monthly, the end is "every 2 weeks from 1 Jan 2026".
 *
 * @param a - The currency and its decimal places.
 * @param l - The loan.
 * @param rows - The plan.
 * @param next - The next EMI, if there is one.
 * @returns The line.
 */
function termsLine(a: Priced, l: Loan, rows: Row[], next?: Row): string {
  const s = termsAt(l, next?.k ?? rows.length);
  const monthly = s.every === 1 && s.every_unit === 'm';
  return `${rateText(s.rate)} ${per(s.rate_per)}, ${rows.length} EMIs of ${money(a, s.emi)} ${monthly ? `from ${monYear(l.first_emi)}` : `${everyText(s.every, s.every_unit)} from ${fullDay(l.first_emi)}`}`;
}

/**
 * Write the line of the Log for new terms, with the terms before the change,
 * as the drawing shows.
 *
 * Example: "Loan's terms changed by you, from EMI 13. Was 9.00% a year,
 * ₹12,455.01 every month".
 *
 * @param by - The name of the person who changed the terms.
 * @param was - The terms before the change.
 * @param now - The terms after the change.
 * @param a - The account, for its currency.
 * @returns The line, or "EMIs added by …" if there were no terms before.
 * @throws `Malformed` if the terms are not correct.
 */
export function termsChange(
  by: string,
  was: unknown,
  now: unknown,
  a: Priced
): string {
  const wasList = was === undefined ? [] : readers.listOf(was, x => x, 'was');
  if (!wasList.length) return `EMIs added by ${by}`;
  const nowList = readers.listOf(now, x => x, 'terms');
  const i = Math.max(
    0,
    nowList.findIndex(
      (s, k) => JSON.stringify(s) !== JSON.stringify(wasList[k])
    )
  );
  const old = readSegment(wasList[Math.min(i, wasList.length - 1)], 'was');
  const at = nowList[i];
  const from = readers.isRec(at) ? optNum(at.from, 'from') : undefined;
  return `Loan's terms changed by ${by}, from EMI ${from ?? 1}. Was ${rateText(old.rate)} ${per(old.rate_per)}, ${money(a, old.emi)} ${everyText(old.every, old.every_unit)}`;
}

// --- The page of a loan ------------------------------------------------------

/**
 * The facts of a loan, for its page.
 *
 * `missing` is the EMIs that were due before today and are not recorded (23a,
 * 5b). `done` is the number of EMIs that are recorded. `ahead` is the amount
 * left today in the plan, less the amount left from the entries. A value less
 * than 0 is behind the plan.
 */
type Facts = {
  l: Loan;
  rows: Row[];
  proj: Row[];
  next?: Row;
  paid: Paid[];
  missing: string[];
  done: number;
  ahead: number;
};

/**
 * Calculate the facts of a loan, for its page.
 *
 * @param a - The account of the loan.
 * @param entries - The entries of the account.
 * @param today - The date of today.
 * @returns The facts, or null if the loan has no schedule.
 * @throws `Malformed` if a field of the loan or an entry has an incorrect type.
 */
function facts(
  a: LoanAccount,
  entries: readonly LoanEntry[],
  today: string
): Facts | null {
  const l = loanOf(a);
  if (!l) return null;
  const emis = entries.filter(e => e.type === 'emi');
  // Part-payments are the other entries. They are in date sequence, from the
  // first to the last, as `plan()` reads them. The page shows the entries from
  // the last to the first.
  const paid = entries
    .filter(e => e.type !== 'emi')
    .map(e => ({date: dateOf(e), amount: owedSign(a) * -e.moved}))
    .filter(p => p.amount !== 0)
    .toSorted((x, y) => x.date.localeCompare(y.date));
  const baseOn = optStr(a.emi_base_on, 'emi_base_on');
  const p = baseOn
    ? fromBase(l, paid, baseOn, owedAt(a, entries, baseOn))
    : {
        rows: plan(l, {start: {date: a.opened, left: owedOpening(a)}, paid}),
        paid,
      };
  const rows = plan(l);
  const dues = new Set(emis.map(e => readers.str(e.due)));
  const planned = rows.filter(r => r.date <= today).at(-1)?.left ?? l.principal;
  const left = owedAt(a, entries, today);
  const next = rows.find(r => r.date >= today && !dues.has(r.date));
  // Divide the next EMI as the EMI sheet divides it, if it is paid today
  // (review C.1.3).
  const split = next && emiSplit(l, next.date, owedBefore(a, entries, today));
  return {
    l,
    rows,
    proj: p.rows,
    paid: p.paid,
    next:
      next && split
        ? {
            ...next,
            emi: split.amount,
            principal: split.principal,
            interest: split.interest,
          }
        : undefined,
    missing: unrecorded(a, entries).filter(d => d < today),
    done: rows.filter(r => dues.has(r.date)).length,
    ahead: planned - left,
  };
}

/**
 * Write if the loan is "ahead of plan" or "behind plan", and by how much.
 *
 * Examples: "₹51,903.00 ahead of plan." Or, as the drawing shows, "A
 * ₹50,000.00 part-payment in June puts you ₹51,903.00 ahead of plan."
 *
 * @param a - The account of the loan.
 * @param f - The facts of the loan.
 * @param today - The date of today.
 * @returns The text, with a space at the start, or "" if the loan is on plan
 * or the plan did not start.
 */
function againstPlan(
  a: Priced & {type: string},
  f: Facts,
  today: string
): string {
  if (!f.ahead || today < planStart(f.l)) return '';
  const amount = money(a, Math.abs(f.ahead));
  if (f.ahead < 0) return ` ${amount} behind plan.`;
  const ins = f.paid.filter(p => p.amount > 0);
  const one = ins.length === 1 && !ins[0].late ? ins[0] : null;
  if (!one) return ` ${amount} ahead of plan.`;
  const what =
    a.type === 'loan_given'
      ? `${money(a, one.amount)} back early in ${MONTH[+one.date.slice(5, 7) - 1]}`
      : `A ${money(a, one.amount)} part-payment in ${MONTH[+one.date.slice(5, 7) - 1]}`;
  return ` ${what} puts you ${amount} ahead of plan.`;
}

/**
 * Show the top of the page of a loan.
 *
 * It shows the amount that is left, the part-payment button, the burndown and
 * the next EMI.
 *
 * @param app - The app.
 * @param a - The account of the loan.
 * @param entries - The entries of the account.
 * @param status - The status of the account, after the terms.
 * @param partPayment - The function that records a part-payment, or null.
 * @param reconcile - The buttons that the account page shows (Reconcile),
 * after the part-payment button.
 * @param recordEmi - The function for "Record an EMI", or null. Only a person
 * who can record EMIs gets it. With a day, it fills in that EMI.
 * @returns The top of the page.
 * @throws `Malformed` if a field of the loan or an entry has an incorrect type.
 */
export function loanHead(
  app: App,
  a: LoanAccount,
  entries: readonly LoanEntry[],
  status: string | TemplateResult,
  partPayment: (() => void) | null,
  reconcile: TemplateResult | typeof nothing,
  recordEmi: ((due?: string) => void) | null = null
): TemplateResult {
  const today = localDay();
  const f = facts(a, entries, today);
  const done = paidOff(a);
  const record = done ? null : recordEmi;
  // As the drawing shows: a loan with no schedule reads as an account does.
  // It tells if it was never reconciled.
  return html`<p class="lede">${loanLabel(a)}. ${f ? termsLine(a, f.l, f.rows, f.next) : 'No schedule'}${status || (f ? '' : '. Not reconciled yet')}</p>
    <p class="big-amt">${money(a, owedSign(a) * a.balance)} <span class="big-sub">left</span></p>
    ${
      record || partPayment || reconcile !== nothing
        ? html`<p class="row-l wrap">${record ? html`<button class="pill" @click=${() => record()}>Record an EMI</button>` : nothing}
      ${partPayment ? html`<button class=${record ? 'link' : 'pill'} @click=${partPayment}>${a.type === 'loan_given' ? 'Record money back' : 'Record a part-payment'}</button>` : nothing}${reconcile}</p>`
        : nothing
    }
    ${!done && f ? f.missing.map(d => html`<div class="notice info"><i></i><p>Nobody recorded the EMI due ${isoDay(d)}.</p>${record ? html`<button class="link" @click=${() => record(d)}>Record it</button>` : nothing}</div>`) : nothing}
    ${
      done
        ? html`<p class="body-t">${a.type === 'loan_given' ? 'Paid back.' : 'Paid off.'}</p>`
        : f
          ? html`<p class="body-t">${f.done} of ${f.rows.length} EMIs paid.${againstPlan(a, f, today)}</p>`
          : html`<p class="small-note">No EMIs, so there is no plan to chart. Edit can add them.</p>`
    }
    ${f ? burndown(app, a, f, entries, today) : nothing}
    ${
      f?.next && !done
        ? html`<div class="group kv">
      <div class="field ro"><span>Next EMI, ${isoDay(f.next.date)}</span><span class="line amt">${money(a, f.next.emi)}</span></div>
      <div class="field ro"><span>Principal, then interest</span><span class="line amt">${money(a, f.next.principal)} + ${money(a, f.next.interest)}</span></div></div>`
        : nothing
    }`;
}

/**
 * Find a round value for the top of the scale of the chart.
 *
 * The scale has 3 equal parts. Each part is 1, 2, 2.5 or 5 times a power of
 * 10.
 *
 * @param max - The largest value on the chart.
 * @returns The top of the scale.
 */
function niceTop(max: number): number {
  const raw = Math.max(max, 1) / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return 3 * pow * ([1, 2, 2.5, 5, 10].find(m => m * pow >= raw) ?? 10);
}
/**
 * Change a date to a number of days.
 *
 * @param iso - The date, as "YYYY-MM-DD".
 * @returns The number of days after 1 January 1970.
 */
const dayNo = (iso: string) =>
  Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5;

/**
 * Make the burndown of a loan (design.md, Charts).
 *
 * The plan is a dashed line in the secondary ink. The amount that is left is a
 * solid line in the text color of the accent. The pointer on the chart shows
 * the numbers of an EMI. The arrow keys also do this, after the chart has
 * focus. "Show the numbers" opens all the numbers.
 *
 * @param app - The app.
 * @param a - The account of the loan.
 * @param f - The facts of the loan.
 * @param entries - The entries of the account.
 * @param today - The date of today.
 * @returns The chart.
 * @throws `Malformed` if a field of the loan or an entry has an incorrect type.
 */
function burndown(
  app: App,
  a: LoanAccount,
  f: Facts,
  entries: readonly LoanEntry[],
  today: string
): TemplateResult {
  const v = chartState(app);
  const narrow = matchMedia('(max-width: 600px)').matches;
  const [W, H, X0] = narrow ? [340, 200, 70] : [600, 220, 84];
  const [X1, Y0, Y1] = [W - 10, 12, H - 28];
  // If the EMIs are on the amount that was left (12), the plan starts on the
  // day that the EMIs were added.
  const start = optStr(a.emi_base_on, 'emi_base_on') ?? planStart(f.l);
  // The line has steps. It is flat between entries, and it goes down with each
  // EMI and part-payment.
  const real = [{d: a.opened, v: owedAt(a, entries, a.opened)}];
  for (const d of [...new Set(entries.map(e => dateOf(e)))]
    .filter(day => day > a.opened && day <= today)
    .toSorted())
    real.push({d, v: real.at(-1)!.v}, {d, v: owedAt(a, entries, d)});
  if (today > a.opened) real.push({d: today, v: real.at(-1)!.v});
  const lo = Math.min(dayNo(start), dayNo(a.opened));
  const hi = Math.max(dayNo(f.rows.at(-1)!.date), dayNo(today));
  const top = niceTop(Math.max(f.l.principal, ...real.map(p => p.v)));
  /**
   * Find the x position of a date.
   *
   * @param iso - The date.
   * @returns The x position.
   */
  const x = (iso: string) =>
    X0 + ((X1 - X0) * (dayNo(iso) - lo)) / Math.max(hi - lo, 1);
  /**
   * Find the y position of an amount.
   *
   * An amount less than 0 or more than the top stays at the edge of the chart.
   *
   * @param n - The amount.
   * @returns The y position.
   */
  const y = (n: number) =>
    Y0 + (Y1 - Y0) * (1 - Math.max(0, Math.min(n, top)) / top);
  /**
   * Make the SVG path through some points.
   *
   * @param pts - The points: a date and an amount for each.
   * @returns The data of the path.
   */
  const path = (pts: Array<{d: string; v: number}>) =>
    'M' + pts.map(p => `${x(p.d).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' L');
  const planPts = [
    {d: start, v: f.l.principal},
    ...f.rows.map(r => ({d: r.date, v: r.left})),
  ];
  /**
   * Format an amount for the chart, with no ".00" at the end.
   *
   * @param n - The amount.
   * @returns The amount as text.
   */
  const label = (n: number) => money(a, n).replace(/\.0+$/, '');
  const firstDay = dayNo(start) < dayNo(a.opened) ? start : a.opened;
  const years: string[] = [];
  for (
    let yr = +firstDay.slice(0, 4) + 1;
    yr <= +f.rows.at(-1)!.date.slice(0, 4);
    yr++
  ) {
    const d = `${yr}-01-01`;
    if (
      x(d) - X0 > 48 &&
      X1 - x(d) > 48 &&
      (!years.length || x(d) - x(years.at(-1)!) > (narrow ? 70 : 44))
    )
      years.push(d);
  }
  const hover =
    typeof v.loanHover === 'number'
      ? f.rows[Math.min(v.loanHover, f.rows.length - 1)]
      : null;
  /**
   * Show the tip for the EMI that is nearest to the pointer.
   *
   * @param e - The pointer event.
   * @throws Malformed if the chart is not an SVG element.
   */
  const move = (e: PointerEvent) => {
    const box = readers
      .elementOf(e.currentTarget, SVGElement)
      .getBoundingClientRect();
    const at = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    f.rows.forEach((r, i) => {
      if (Math.abs(x(r.date) - at) < Math.abs(x(f.rows[best].date) - at))
        best = i;
    });
    if (v.loanHover !== best) {
      v.loanHover = best;
      app.requestUpdate();
    }
  };
  /**
   * Move the tip from EMI to EMI with the arrow keys, Home and End.
   *
   * @param e - The keyboard event.
   */
  const key = (e: KeyboardEvent) => {
    const steps: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      Home: -f.rows.length,
      End: f.rows.length,
    };
    const step = steps[e.key];
    if (!step) return;
    e.preventDefault();
    const now =
      typeof v.loanHover === 'number'
        ? v.loanHover
        : f.rows.filter(r => r.date <= today).length - 1;
    v.loanHover = Math.max(0, Math.min(f.rows.length - 1, now + step));
    app.requestUpdate();
  };
  /**
   * Calculate the amount left on the day of an EMI, from the entries.
   *
   * @param r - The EMI in the plan.
   * @returns The amount, or null if the day is before the account starts or
   * after today.
   */
  const leftOn = (r: Row) =>
    r.date >= a.opened && r.date <= today ? owedAt(a, entries, r.date) : null;
  /**
   * Make the tip for an EMI: its date, the amount left, and the planned amount.
   *
   * @param r - The EMI in the plan.
   * @returns The tip.
   */
  const tip = (r: Row) => {
    const tx = x(r.date) < W / 2 ? x(r.date) + 10 : x(r.date) - 182;
    const left = leftOn(r);
    return svg`<g class="tip" transform="translate(${tx.toFixed(1)} ${Y0 + 4})"><rect width="172" height=${left === null ? 40 : 58} rx="10"/>
      <text x="10" y="17" class="tip-h">${fullDay(r.date)}</text>
      ${left === null ? nothing : svg`<text x="10" y="35">Left</text><text x="162" y="35" text-anchor="end" class="tip-n">${label(left)}</text>`}
      <text x="10" y=${left === null ? 33 : 51}>Planned</text><text x="162" y=${left === null ? 33 : 51} text-anchor="end" class="tip-n">${label(r.left)}</text></g>`;
  };
  const labelAt = f.rows[Math.floor(f.rows.length * 0.8)] ?? f.rows.at(-1)!;
  const now = real.at(-1)!;
  // The color of the chart, kept on this device for each loan. The plan uses
  // the partner of the accent (--acc-pair).
  const picked = saved.get(`chart:${a.id}`) ?? undefined;
  const shown = picked ?? saved.get('accent') ?? DEFAULT_ACCENT;
  /**
   * Make an event handler that keeps the color of the chart.
   *
   * @param id - The id of the accent.
   * @returns The handler.
   */
  const pick = (id: string) => () => {
    saved.set(`chart:${a.id}`, id);
    app.requestUpdate();
  };
  return html`<div class="chart">
    <div class="legend" data-accent=${picked ?? nothing}><span><i class="k-act"></i>${a.type === 'loan_given' ? 'Left to get' : 'Left to pay'}</span><span><i class="k-plan"></i>Planned</span></div>
    <svg class="burn" data-accent=${picked ?? nothing} viewBox="0 0 ${W} ${H}" role="img" tabindex="0" aria-label="The remaining amount of ${a.name}, planned against recorded. Use the arrow keys to go from one EMI to the next."
      @pointermove=${move} @pointerleave=${() => {
        v.loanHover = null;
        app.requestUpdate();
      }} @keydown=${key} @blur=${() => {
        v.loanHover = null;
        app.requestUpdate();
      }}>
      <g class="grid">${[0, 1, 2, 3].map(i => svg`<path d="M${X0} ${y((top * i) / 3).toFixed(1)}H${X1}"/>`)}</g>
      <g class="axis">${[0, 1, 2, 3].map(i => svg`<text x=${X0 - 6} y=${(y((top * i) / 3) + 4).toFixed(1)} text-anchor="end">${label((top * i) / 3)}</text>`)}
        <text x=${X0} y=${H - 8} text-anchor="start">${monYear(firstDay)}</text>
        ${years.map(d => svg`<text x=${x(d).toFixed(1)} y=${H - 8} text-anchor="middle">${d.slice(0, 4)}</text>`)}
        <text x=${X1} y=${H - 8} text-anchor="end">${monYear(f.rows.at(-1)!.date)}</text></g>
      <path class="plan" d=${path(planPts)}/>
      <path class="actual" d=${path(real)}/>
      <circle class="now" cx=${x(now.d).toFixed(1)} cy=${y(now.v).toFixed(1)} r="4.5"/>
      <text class="dl" x=${(x(labelAt.date) + 6).toFixed(1)} y=${(y(labelAt.left) - 8).toFixed(1)}>Planned</text>
      ${hover ? svg`<path class="cross" d="M${x(hover.date).toFixed(1)} ${Y0}V${Y1}"/>${tip(hover)}` : nothing}
    </svg>
    <button class="link" aria-expanded=${v.loanNumbers ? 'true' : 'false'} @click=${() => {
      v.loanNumbers = !v.loanNumbers;
      app.requestUpdate();
    }}>${v.loanNumbers ? 'Hide the numbers' : 'Show the numbers'}</button>
    <div class="swatches" role="radiogroup" aria-label="The chart's color">${ACCENTS.map(
      ([id, name]) =>
        html`<label class="sw" data-accent=${id} title=${name}><input type="radio" name="chart-colour" aria-label=${name} .checked=${shown === id} @change=${pick(id)}><i></i></label>`
    )}</div>
    ${v.loanNumbers ? numbers(a, f, leftOn, today) : nothing}
  </div>`;
}

/**
 * Show the table for "Show the numbers".
 *
 * The table shows the plan, EMI by EMI. It also shows the amount left from the
 * entries on the day of each EMI, up to today.
 *
 * @param a - The account of the loan.
 * @param f - The facts of the loan.
 * @param leftOn - The function that gives the amount left for an EMI.
 * @param today - The date of today.
 * @returns The table.
 */
function numbers(
  a: Priced & {name: string},
  f: Facts,
  leftOn: (r: Row) => number | null,
  today: string
): TemplateResult {
  const nowK = f.rows.filter(r => r.date <= today).at(-1)?.k;
  return html`<div class="numbers" tabindex="0" role="region" aria-label="${a.name}'s EMIs"><table>
    <thead><tr><th scope="col">EMI</th><th scope="col">Due</th><th scope="col">Amount</th><th scope="col">Principal</th><th scope="col">Interest</th><th scope="col">Planned left</th><th scope="col">Left</th></tr></thead>
    <tbody>${f.rows.map(r => {
      const left = leftOn(r);
      return html`<tr class=${r.k === nowK ? 'now-r' : ''}><td>${r.k}</td><td>${fullDay(r.date)}</td><td>${money(a, r.emi)}</td><td>${money(a, r.principal)}</td>
        <td>${money(a, r.interest)}</td><td>${money(a, r.left)}</td><td>${left === null ? html`<span class="dim">–</span>` : money(a, left)}</td></tr>`;
    })}</tbody></table></div>`;
}

// --- The terms in the form ---------------------------------------------------

/**
 * Make the draft of a new loan. The form keeps the draft while the form is
 * open.
 *
 * @param type - "loan_taken" or "loan_given".
 * @returns The draft.
 */
export function loanDraft(type: string): LoanDraft {
  const today = localDay();
  return {
    lent_to: '',
    nameTouched: false,
    principal: '',
    emis: type === 'loan_taken',
    rate: '',
    rate_per: 'y',
    every: '1',
    every_unit: 'm',
    tenure: '',
    tenure_unit: 'm',
    first_emi: today,
    split: 'p',
    emi: '',
    emiOpen: false,
    opening: '',
    openingTouched: false,
  };
}

type Worked = {
  seg?: Segment;
  P: number | null;
  n: number | null;
  computed?: number;
  problem?: string;
};

/** The rate and the time between EMIs, as the terms of a segment. */
type Terms = Omit<Segment, 'from' | 'emi' | 'emis'>;
/**
 * Read the rate and the time between EMIs, as the user typed them, as the
 * terms of a segment.
 *
 * @param v - The rate and the time between EMIs, as text.
 * @returns The terms, or the problem with them.
 */
function termsFrom(
  v: RateTerms
): {terms: Terms; problem?: undefined} | {terms?: undefined; problem: string} {
  const rate = parseAmount(v.rate.replace('%', ''), 4);
  const every = Number(v.every);
  if (rate === null || rate < 0 || rate > 100_000_000)
    return {problem: 'Type the rate as a number, like 9.00'};
  if (!Number.isInteger(every) || every < 1 || every > 1000)
    return {problem: 'Type how often as a whole number, like 1'};
  const base = {
    rate,
    rate_per: v.rate_per,
    every,
    every_unit: v.every_unit,
    split: v.split,
  };
  return {
    terms:
      v.split === 'c'
        ? {
            ...base,
            period_rate: compounded(
              rate,
              base.rate_per,
              every,
              base.every_unit
            ),
          }
        : base,
  };
}

/**
 * Calculate the terms that the user typed.
 *
 * The EMI comes from the rate and the tenure. Or it is the EMI that the user
 * typed after "Change".
 *
 * @param v - The draft.
 * @param minor - The number of decimal places of the currency.
 * @returns The segment, the amount and the number of EMIs, with the
 * calculated EMI. Or a problem, if the terms are not correct.
 */
function worked(v: LoanDraft, minor: number): Worked {
  const P = parseAmount(v.principal, minor);
  const t = termsFrom(v);
  if (t.problem !== undefined) return {P, n: null, problem: t.problem};
  const {terms} = t;
  const tenure = Number(v.tenure);
  const every = terms.every;
  if (!Number.isInteger(tenure) || tenure < 1)
    return {P, n: null, problem: 'Type the tenure as a whole number, like 5'};
  const n = emiCount(tenure, v.tenure_unit, every, v.every_unit);
  const tu = UNIT[v.tenure_unit];
  if (n === null)
    return {
      P,
      n,
      problem: `${tenure} ${tenure === 1 ? tu[0] : tu[1]} is not a whole number of EMIs ${everyText(every, v.every_unit)}`,
    };
  const days = tenure * DAYS[v.tenure_unit];
  if (n > MAX_EMIS || days > 36500)
    return {P, n: null, problem: 'Keep the tenure to 100 years'};
  const computed = P && P > 0 ? emiFor(P, periodRate(terms), n) : undefined;
  const emi = v.emiOpen ? parseAmount(v.emi, minor) : computed;
  if (!emi || emi <= 0)
    return {
      P,
      n,
      computed,
      problem: v.emiOpen ? 'Type the EMI as a number' : undefined,
    };
  return {seg: {from: 1, ...terms, emi, emis: n}, P, n, computed};
}

/**
 * Write a problem if the EMI is not more than the interest of the first EMI.
 *
 * Example: "At ₹4,000.00 a month the loan never gets smaller: …".
 *
 * @param a - The currency and its decimal places.
 * @param s - The terms.
 * @param left - The amount left at the start of the terms.
 * @returns The problem, or null if the EMI is more than the interest.
 */
function tooSmall(a: Priced, s: Segment, left: number): string | null {
  const i = interest(left, s);
  if (s.emi > i) return null;
  const monthly = s.every === 1 && s.every_unit === 'm';
  return `At ${money(a, s.emi)} ${monthly ? 'a month' : everyText(s.every, s.every_unit)} the loan never gets smaller: the first ${monthly ? "month's" : "EMI's"} interest is ${money(a, i)}.`;
}

/**
 * Show the selection of how a rate becomes the rate of an EMI, when their
 * periods are different (8).
 *
 * The user can select "In proportion" or "Compounded".
 *
 * @param app - The app.
 * @param v - The terms in the form.
 * @returns The selection, or `nothing` if the periods are the same.
 */
function splitChoice(app: App, v: RateTerms): TemplateResult | typeof nothing {
  const every = Number(v.every) || 1;
  if (v.rate_per === v.every_unit && every === 1) return nothing;
  const rate = parseAmount(v.rate.replace('%', ''), 4);
  const to =
    every === 1
      ? `a ${UNIT[v.every_unit][2]} EMI`
      : `an EMI ${everyText(every, v.every_unit)}`;
  const one =
    every === 1 ? `a ${UNIT[v.every_unit][0]}` : everyText(every, v.every_unit);
  const r =
    rate === null
      ? null
      : periodRate(
          v.split === 'c'
            ? {
                rate,
                rate_per: v.rate_per,
                every,
                every_unit: v.every_unit,
                split: 'c',
                period_rate: compounded(rate, v.rate_per, every, v.every_unit),
              }
            : {
                rate,
                rate_per: v.rate_per,
                every,
                every_unit: v.every_unit,
                split: 'p',
              }
        );
  /**
   * Make an event handler that selects how the rate is divided.
   *
   * @param s - "p" for "In proportion", or "c" for "Compounded".
   * @returns The handler.
   */
  const pick = (s: 'p' | 'c') => () => {
    v.split = s;
    app.requestUpdate();
  };
  return html`<p class="sub-h">From a ${UNIT[v.rate_per][2]} rate to ${to}</p>
    <div class="seg" role="radiogroup" aria-label="How the rate is split">
      <label><input type="radio" name="split" .checked=${v.split !== 'c'} @change=${pick('p')}><span>In proportion</span></label>
      <label><input type="radio" name="split" .checked=${v.split === 'c'} @change=${pick('c')}><span>Compounded</span></label></div>
    ${r === null ? nothing : html`<p class="help">${rateText(rate!)} ${per(v.rate_per)} is ${rateText(Math.round(r * 1e6))} ${one}${v.split === 'c' ? ', compounded.' : ', as most lenders in India work it out.'}</p>`}`;
}

/**
 * Show a list to select a unit of time: for the period of a rate, for the
 * time between EMIs, or for a tenure.
 *
 * @param app - The app.
 * @param v - The form.
 * @param k - The field of the form.
 * @param label - The function that gives the words for each unit.
 * @param aria - The name of the list.
 * @returns The list.
 */
const unitSelect = (
  app: App,
  v: Partial<Record<UnitKey, Unit>>,
  k: UnitKey,
  label: (u: Unit) => string,
  aria: string
) =>
  html`<select class="unit" aria-label=${aria} @change=${(e: Event) => {
    v[k] = unitOf(readers.elementOf(e.target, HTMLSelectElement).value, k);
    app.requestUpdate();
  }}>
    ${UNITS.map(u => html`<option value=${u} ?selected=${v[k] === u}>${label(u)}</option>`)}</select>`;

/**
 * Show the fields for the rate, the time between EMIs and the tenure, with
 * the day of the first EMI.
 *
 * The add form and "Add EMIs" use these fields.
 *
 * @param app - The app.
 * @param v - The draft.
 * @param set - The function that makes the event handler for a field.
 * @returns The fields.
 */
function termsFields(
  app: App,
  v: LoanDraft,
  set: (k: TermsKey) => (e: Event) => void
): TemplateResult {
  return html`<div class="field"><span>Rate</span><span class="line"><input inputmode="decimal" aria-label="Rate, in percent" .value=${v.rate} @input=${set('rate')} placeholder="9.00">
      ${unitSelect(app, v, 'rate_per', per, "The rate's period")}</span></div>
    <div class="field"><span>An EMI every</span><span class="line"><input inputmode="numeric" aria-label="An EMI every" .value=${v.every} @input=${set('every')}>
      ${unitSelect(app, v, 'every_unit', u => (Number(v.every) === 1 ? UNIT[u][0] : UNIT[u][1]), 'How often')}</span></div>
    <div class="field"><span>Tenure</span><span class="line"><input inputmode="numeric" aria-label="Tenure" .value=${v.tenure} @input=${set('tenure')} placeholder="5">
      ${unitSelect(app, v, 'tenure_unit', u => (Number(v.tenure) === 1 ? UNIT[u][0] : UNIT[u][1]), "The tenure's unit")}</span></div>
    <label class="field"><span>First EMI</span><input type="date" .value=${v.first_emi} @input=${set('first_emi')} required></label>`;
}

/**
 * Show the field for the EMI of the lender, below the terms, after "Change"
 * opened it.
 *
 * @param v - The draft.
 * @param a - The currency and its decimal places.
 * @param w - The calculated terms.
 * @param set - The function that makes the event handler for a field.
 * @returns The field, or `nothing` if "Change" is not open or the number of
 * EMIs is not known.
 */
function emiField(
  v: LoanDraft,
  a: Priced,
  w: Worked,
  set: (k: TermsKey) => (e: Event) => void
): TemplateResult | typeof nothing {
  if (!w.n || !v.emiOpen) return nothing;
  return html`<label class="field"><span>EMI</span><input class="amt-in" inputmode="decimal" .value=${v.emi} @input=${set('emi')}></label>
    ${w.computed ? html`<p class="help in-group">From the rate and tenure: ${money(a, w.computed)}. Type the lender's, and the plan follows it.</p>` : nothing}`;
}

/**
 * Show the result of the terms.
 *
 * Before "Change", it shows the calculated EMI, with "Change" to type the EMI
 * of the lender. After the user types that EMI, it shows where the plan ends.
 *
 * @param app - The app.
 * @param v - The draft.
 * @param a - The currency and its decimal places.
 * @param w - The calculated terms.
 * @param first - The day of the first EMI.
 * @returns The result, or `nothing` if the number of EMIs is not known.
 */
function emiSummary(
  app: App,
  v: LoanDraft,
  a: Priced,
  w: Worked,
  first: string
): TemplateResult | typeof nothing {
  if (!w.n) return nothing;
  const s = w.seg;
  if (!v.emiOpen) {
    return html`<div class="cause"><p>${w.n} EMIs${s ? html` of <b class="amt">${money(a, s.emi)}</b>` : nothing}, ${everyText(Number(v.every), v.every_unit)}, from the rate and tenure.
      <button type="button" class="link" @click=${() => {
        v.emiOpen = true;
        v.emi = s ? typedAmount(s.emi, a) : '';
        app.requestUpdate();
      }}>Change</button></p></div>`;
  }
  const rows =
    s && w.P ? plan({principal: w.P, first_emi: first, terms: [s]}) : [];
  return rows.length
    ? html`<div class="cause"><p>${rows.length} EMIs. The last, ${money(a, rows.at(-1)!.emi)}, on ${fullDay(rows.at(-1)!.date)}.</p></div>`
    : nothing;
}

/**
 * Calculate the starting balance from the amount (Q15).
 *
 * It is the amount left after the EMIs before that day, or the amount itself.
 *
 * @param a - The fields of the loan.
 * @param principal - The amount.
 * @param opened - The day that the account starts.
 * @param first - The day of the first EMI.
 * @returns The starting balance.
 * @throws `Malformed` if a field of the loan has an incorrect type.
 */
export function openingFor(
  a: LoanFields,
  principal: number,
  opened: string,
  first: string = optStr(a.first_emi, 'first_emi') ?? ''
): number {
  const had = termsOf(a);
  if (a.emi_base || !had.length) return principal;
  const was = readers.num(a.principal, 'principal');
  const terms =
    principal === was
      ? had
      : reworkEmis({principal: was, first_emi: first, terms: had}, principal);
  return leftBefore({principal, first_emi: first, terms}, opened);
}

/**
 * Find if the sheet shows the selection of the amount for new EMIs (12).
 *
 * This selection is for EMIs that the user adds to a loan with none. The EMIs
 * use the amount left today, or the amount of the loan. The selection shows
 * only while the day of the first EMI is after today. Also, the amount left
 * must be more than 0, and not the same as the amount.
 *
 * @param v - The draft, with the day of the first EMI.
 * @param a - The fields of the loan.
 * @param left - The amount left today.
 * @param today - The date of today.
 * @returns `true` if the selection shows.
 */
const baseShown = (
  v: {first_emi: string},
  a: LoanFields,
  left: number,
  today: string
) => left > 0 && left !== a.principal && v.first_emi > today;
/**
 * Show the selection of the amount for new EMIs: the amount left today, or the
 * amount of the loan (12).
 *
 * @param app - The app.
 * @param v - The draft.
 * @param a - The account of the loan.
 * @param left - The amount left today.
 * @param today - The date of today.
 * @returns The selection, or `nothing` if `baseShown` is `false`.
 */
function baseChoice(
  app: App,
  v: LoanDraft,
  a: LoanAccount,
  left: number,
  today: string
): TemplateResult | typeof nothing {
  if (!baseShown(v, a, left, today)) return nothing;
  /**
   * Make an event handler that selects the amount for new EMIs.
   *
   * @param b - "left" or "amount".
   * @returns The handler.
   */
  const pick = (b: string) => () => {
    v.base = b;
    app.requestUpdate();
  };
  return html`<p class="sub-h">Calculate the EMIs from</p>
    <div class="seg" role="radiogroup" aria-label="Calculate the EMIs from">
      <label><input type="radio" name="base" .checked=${v.base !== 'amount'} @change=${pick('left')}><span>The remaining amount</span></label>
      <label><input type="radio" name="base" .checked=${v.base === 'amount'} @change=${pick('amount')}><span>${a.type === 'loan_given' ? 'The amount lent' : 'The amount borrowed'}</span></label></div>
    ${v.base !== 'amount' ? html`<p class="help">${money(a, left)}, the remaining amount today.</p>` : nothing}`;
}

/**
 * Show the loan part of the sheet "Add an account".
 *
 * @param app - The app.
 * @param v - The draft of the sheet (name, opened).
 * @param loan - The draft of the loan.
 * @param a - The currency and its decimal places: { currency, minor }.
 * @param set - The function that makes the event handler for the name or the
 * day.
 * @param currencyRow - The row for the currency.
 * @returns The fields.
 */
export function loanFields(
  app: App,
  v: {name: string; opened: string},
  loan: LoanDraft,
  a: Priced,
  set: (k: 'name' | 'opened') => (e: Event) => void,
  currencyRow: TemplateResult | typeof nothing = nothing
): TemplateResult {
  const given = loan.type === 'loan_given';
  const w = loan.emis
    ? worked(loan, a.minor)
    : {P: parseAmount(loan.principal, a.minor), n: null};
  followOpening(loan, v.opened, a, w);
  const running = loan.emis && w.seg && v.opened > loan.first_emi;
  /**
   * Make an event handler that keeps a field of the loan.
   *
   * After a change to `opening`, the starting balance does not follow the
   * schedule.
   *
   * @param k - The name of the field.
   * @returns The handler.
   * @throws Malformed if the target of the event is not a form field.
   */
  const setL = (k: TermsKey) => (e: Event) => {
    loan[k] = readers.fieldValue(e.target);
    if (k === 'opening') loan.openingTouched = true;
    app.requestUpdate();
  };
  /**
   * Keep the name of the person that the loan is for.
   *
   * If the user did not type a name for the account, the name of the account
   * becomes "Lent to …". If "Lent to" is blank, the name of the account also
   * becomes blank.
   *
   * @param e - The input event.
   * @throws Malformed if the target of the event is not a form field.
   */
  const lentTo = (e: Event) => {
    loan.lent_to = readers.fieldValue(e.target);
    if (!loan.nameTouched)
      v.name = loan.lent_to.trim() ? `Lent to ${loan.lent_to.trim()}` : '';
    app.requestUpdate();
  };
  return html`<div class="group">
      ${given ? html`<label class="field"><span>Lent to</span><input .value=${loan.lent_to} @input=${lentTo} autofocus></label>` : nothing}
      <label class="field"><span>Name</span><input .value=${v.name} @input=${(
        e: Event
      ) => {
        loan.nameTouched = true;
        set('name')(e);
      }} required ?autofocus=${!given}></label>
      ${currencyRow}
      <label class="field"><span>${given ? 'Amount lent' : 'Amount borrowed'}</span><input class="amt-in" inputmode="decimal" .value=${loan.principal} @input=${setL('principal')}
        placeholder=${formatAmount(0, a.currency, a.minor)}></label>
      <label class="field switch"><span>Paid in EMIs</span><input type="checkbox" role="switch" .checked=${loan.emis} @change=${(
        e: Event
      ) => {
        loan.emis = readers.elementOf(e.target, HTMLInputElement).checked;
        app.requestUpdate();
      }}><i></i></label>
      ${loan.emis ? html`${termsFields(app, loan, setL)}${emiField(loan, a, w, setL)}` : nothing}
    </div>
    <div class="group">
      <label class="field"><span>${given ? 'Owed to you on the day you start' : 'Owed on the day you start'}</span><input class="amt-in" inputmode="decimal" .value=${loan.opening} @input=${setL('opening')}
        placeholder=${formatAmount(0, a.currency, a.minor)}></label>
      <label class="field"><span>That day</span><input type="date" .value=${v.opened} @input=${set('opened')} required></label>
    </div>
    ${running ? html`<p class="help">From the schedule. Change it to match the lender's statement.</p>` : nothing}
    ${loan.emis ? html`${splitChoice(app, loan)}${emiSummary(app, loan, a, w, loan.first_emi)}` : nothing}`;
}

/**
 * Set the amount owed on the starting day from the schedule, until the user
 * types it.
 *
 * The app also calculates it again when the user adds the loan. Thus a change
 * to the day immediately before that also counts.
 *
 * @param loan - The draft of the loan.
 * @param opened - The starting day.
 * @param a - The currency and its decimal places.
 * @param w - The calculated terms. If they are not given, the function
 * calculates them from the draft.
 */
export function followOpening(
  loan: LoanDraft,
  opened: string,
  a: Priced,
  w: Worked = loan.emis
    ? worked(loan, a.minor)
    : {P: parseAmount(loan.principal, a.minor), n: null}
): void {
  if (loan.openingTouched) return;
  const auto = autoOpening(loan, w, opened);
  loan.opening = auto === null ? '' : typedAmount(auto, a);
}

/**
 * Calculate the amount owed on the starting day from the schedule.
 *
 * @param loan - The draft of the loan.
 * @param w - The calculated terms.
 * @param opened - The starting day.
 * @returns The amount left before that day, or null if there is no amount.
 * If there are no EMIs, or the terms are not complete, the amount itself.
 */
function autoOpening(
  loan: LoanDraft,
  w: Worked,
  opened: string
): number | null {
  if (!w.P) return null;
  return loan.emis && w.seg
    ? leftBefore(
        {principal: w.P, first_emi: loan.first_emi, terms: [w.seg]},
        opened
      )
    : w.P;
}

/**
 * Get the fields of the loan to send from the add form.
 *
 * @param loan - The draft of the loan.
 * @param a - The currency and its decimal places.
 * @returns The fields.
 * @throws `Error` if a value is not correct. The message is for the user.
 */
export function loanSave(loan: LoanDraft, a: Priced): wire.Fields {
  const given = loan.type === 'loan_given';
  const P = parseAmount(loan.principal, a.minor);
  if (!P || P <= 0)
    throw new Error(
      `Type the amount as a number, like ${typedAmount(60000000, a)}`
    );
  const lent = loan.lent_to.trim();
  if (Array.from(lent).length > NAME_MAX)
    throw new Error(`Keep the name to ${NAME_MAX} characters`);
  const out: wire.Fields = {principal: P};
  if (given && lent) out.lent_to = lent;
  if (loan.emis) {
    const w = worked(loan, a.minor);
    if (w.problem || !w.seg)
      throw new Error(w.problem ?? "Check the loan's terms");
    if (!loan.first_emi) throw new Error("Pick the first EMI's day");
    const small = tooSmall(a, w.seg, P);
    if (small) throw new Error(small);
    Object.assign(out, {first_emi: loan.first_emi, terms: [w.seg]});
  } else {
    out.terms = [];
  }
  const owed = parseAmount(loan.opening, a.minor);
  if (owed === null)
    throw new Error(
      `Type what is owed as a number, for example ${typedAmount(60000000, a)}`
    );
  out.opening = given ? owed : -owed;
  return out;
}

// --- Change the terms (4b), or add EMIs to a loan that has none --------------

/**
 * Open the sheet to change the terms of a loan (4b), or to add EMIs to a loan
 * that has none.
 *
 * @param app - The app.
 * @param a - The account of the loan.
 * @param back - The function for "Back".
 * @throws `Malformed` if a field of the loan has an incorrect type.
 */
export function termsSheet(app: App, a: LoanAccount, back: () => void): void {
  const l = loanOf(a);
  const today = localDay();
  let leftToday = NaN; // No choice shows until the entries load.
  if (!l)
    void call('accountEntries', app.current, a.id).then(
      rows => {
        leftToday = owedAt(a, rows, today);
        app.requestUpdate();
      },
      () => {}
    );
  /**
   * Find if the new EMIs use the amount left today (12a).
   *
   * They do when the selection shows and the user did not change it.
   *
   * @returns `true` if the new EMIs use the amount left today.
   */
  const onLeft = () =>
    !l && v.base !== 'amount' && baseShown(v, a, leftToday, today);
  const rows = l ? plan(l) : [];
  const next = rows.find(r => r.date > today)?.k ?? 1;
  // ponytail: the list shows the first EMI, and 600 EMIs on each side of the
  // next EMI. Add a search if loans with more EMIs make it necessary.
  const cur = l ? termsAt(l, next) : null;
  // With a schedule, the form starts from the terms for the next EMI. Then the
  // form does not use the other fields of the draft.
  const v: LoanDraft & {from: string; emiTouched: boolean} = cur
    ? {
        ...loanDraft('loan_taken'),
        from: String(next),
        rate: rateText(cur.rate).replace('%', ''),
        rate_per: cur.rate_per,
        every: String(cur.every),
        every_unit: cur.every_unit,
        split: cur.split,
        emi: '',
        emiTouched: false,
      }
    : {
        ...loanDraft('loan_taken'),
        emis: true,
        first_emi: optStr(a.first_emi, 'first_emi') ?? today,
        base: 'left',
        from: '',
        emiTouched: false,
      };
  /**
   * Get the draft.
   *
   * For EMIs on a loan with none, this first sets the amount: the amount left
   * today, or the amount of the loan.
   *
   * @returns The draft.
   * @throws Malformed if a field has an incorrect type.
   */
  const draft = () => {
    if (!l)
      v.principal = typedAmount(
        onLeft() ? leftToday : readers.num(a.principal, 'principal'),
        a
      );
    return v;
  };
  /**
   * Make an event handler that keeps a field of the terms.
   *
   * @param k - The name of the field.
   * @returns The handler.
   */
  const set = (k: TermsKey) => (e: Event) => {
    v[k] = valueOf(e.target);
    if (k === 'emi') v.emiTouched = true;
    app.requestUpdate();
  };
  /**
   * Calculate the new terms from the form, and the plan they make.
   *
   * @returns The terms and the day of the first EMI, or a problem.
   */
  const result = (): {terms?: Segment[]; first?: string; problem?: string} => {
    if (!l) {
      const w = worked(draft(), a.minor);
      if (w.problem || !w.seg)
        return {problem: w.problem ?? "Check the loan's terms"};
      return {terms: [w.seg], first: v.first_emi};
    }
    const t = termsFrom(v);
    if (t.problem !== undefined) return {problem: t.problem};
    const emi = v.emiTouched ? parseAmount(v.emi, a.minor) : undefined;
    if (v.emiTouched && (!emi || emi <= 0))
      return {problem: 'Type the EMI as a number'};
    return {terms: changeTerms(l, Number(v.from), t.terms, emi ?? undefined)};
  };
  /**
   * Record the new terms.
   *
   * @returns `true` if the action worked.
   */
  const save = () =>
    app.run(async () => {
      const r = result();
      if (r.problem || !r.terms)
        throw new Error(r.problem ?? "Check the loan's terms");
      const seg = r.terms.at(-1)!;
      const base = onLeft();
      const left = l
        ? leftAt(l, rows, Number(v.from))
        : base
          ? leftToday
          : readers.num(a.principal, 'principal');
      const small = tooSmall(a, seg, left);
      if (small) throw new Error(small);
      await call('editAccount', app.current, a.id, {
        terms: r.terms,
        ...(r.first && r.first !== a.first_emi ? {first_emi: r.first} : {}),
        ...(base ? {emi_base: leftToday, emi_base_on: today} : {}),
      });
      app.closeSheet();
    });
  /**
   * Make the sheet.
   *
   * @returns The sheet.
   */
  const render = (): TemplateResult => {
    const r = result();
    if (!l) {
      const w = worked(draft(), a.minor);
      return html`<h2 class="title small">Add EMIs</h2>
        <div class="group">${termsFields(app, v, set)}${emiField(v, a, w, set)}</div>
        ${baseChoice(app, v, a, leftToday, today)}
        ${splitChoice(app, v)}
        ${emiSummary(app, v, a, w, v.first_emi)}
        ${error(r.problem && (v.rate || v.tenure) ? r.problem : '')}${offline(app, 'add EMIs')}${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${back}>Back</button>
          <button class="pill" ?disabled=${app.busy || !app.online} @click=${save}>Add EMIs</button></div>`;
    }
    const from = Number(v.from);
    const left = leftAt(l, rows, from);
    const seg = r.terms?.at(-1);
    if (seg && !v.emiTouched) v.emi = typedAmount(seg.emi, a);
    const after = r.terms ? plan({...l, terms: r.terms}) : [];
    const end = after.at(-1)?.date;
    return html`<h2 class="title small">Change the terms</h2>
      <div class="group">
        <label class="field"><span>From the EMI on</span><select @change=${(
          e: Event
        ) => {
          v.from = readers.elementOf(e.target, HTMLSelectElement).value;
          v.emiTouched = false;
          app.requestUpdate();
        }}>
          ${rows.filter(row => row.k === 1 || Math.abs(row.k - next) <= 600).map(row => html`<option value=${row.k} ?selected=${row.k === from}>${fullDay(row.date)}, ${row.k} of ${rows.length}</option>`)}</select></label>
        <div class="field ro"><span>Left then, from the plan</span><span class="line amt">${money(a, left)}</span></div>
        <div class="field"><span>Rate</span><span class="line"><input inputmode="decimal" aria-label="Rate, in percent" .value=${v.rate} @input=${set('rate')}>
          ${unitSelect(app, v, 'rate_per', per, "The rate's period")}</span></div>
        <div class="field"><span>An EMI every</span><span class="line"><input inputmode="numeric" aria-label="An EMI every" .value=${v.every} @input=${set('every')}>
          ${unitSelect(app, v, 'every_unit', u => (Number(v.every) === 1 ? UNIT[u][0] : UNIT[u][1]), 'How often')}</span></div>
        <label class="field"><span>EMI</span><input class="amt-in" inputmode="decimal" .value=${v.emi} @input=${set('emi')}></label>
      </div>
      ${splitChoice(app, v)}
      ${end ? html`<p class="help">${v.emiTouched ? `The last EMI moves to ${fullDay(end)}.` : `Keeps the last EMI on ${fullDay(end)}. Type the lender's EMI instead, and the end moves.`}</p>` : nothing}
      ${error(r.problem ?? '')}${offline(app, 'change the terms')}${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${back}>Back</button>
        <button class="pill" ?disabled=${app.busy || !app.online || !!r.problem} @click=${save}>Change terms</button></div>`;
  };
  app.openSheet(render);
}
