// The recurring entries (step 4, part 3): the dates that a rule makes. This
// file has no side effects, thus each device gives the same answer.

import {
  addPeriod,
  plan,
  readLoan,
  unitOf,
  type Loan,
  type Unit,
} from './loan.ts';
import {fields, fieldsList, type Fields} from './wire.ts';
import {LOAN_TYPES} from './limits.ts';
import * as readers from './check.ts';

export type Weekends = 'keep' | 'before' | 'after';
export const WEEKENDS: Weekends[] = ['keep', 'before', 'after'];
export const REPEAT_KINDS = ['spend', 'income', 'transfer', 'emi'];
export const QUEUE_DAYS = 60; // the queue goes this far ahead (16a)
export const EVERY_MAX = 999; // a rule repeats every 1 to this many units
// What the entry of an EMI rule keeps (7b).
export const EMI_RULE_KEYS = ['loan', 'account', 'head', 'whose', 'note'];

// How often a rule repeats: every so many units from the first date.
// - The 29th to the 31st go to the last day of a shorter month.
// - last_day keeps the date on the last day of the month.
// - ends: the rule makes no date on or after it.
// An EMI rule does not use these. It follows the schedule of its loan.
export type Dates = {
  every?: number;
  unit?: Unit;
  start: string;
  last_day?: boolean;
  ends?: string;
};

const DAY = 86_400_000;
/**
 * Change a date into a time.
 *
 * @param iso - The date, as YYYY-MM-DD.
 * @returns The milliseconds at the start of the day, in UTC.
 */
const ms = (iso: string) =>
  Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));

/**
 * Tell if the rule makes a date, before a weekend move.
 *
 * @param r - The dates of the rule.
 * @param due - The date.
 * @param loan - The loan of an EMI rule, if there is one.
 * @returns True if the rule makes the date.
 */
export function makes(r: Dates, due: string, loan?: Loan | null): boolean {
  if (due < r.start || (r.ends && due >= r.ends)) return false;
  if (loan) return plan(loan).some(x => x.date === due);
  const {every = 0, unit = 'm'} = r;
  if (!(every > 0)) return false;
  if (unit === 'd' || unit === 'w') {
    const days = Math.round((ms(due) - ms(r.start)) / DAY);
    return days % (every * (unit === 'w' ? 7 : 1)) === 0;
  }
  const months =
    (+due.slice(0, 4) - +r.start.slice(0, 4)) * 12 +
    (+due.slice(5, 7) - +r.start.slice(5, 7));
  const per = every * (unit === 'y' ? 12 : 1);
  return months % per === 0 && nth(r, months / per) === due;
}

/**
 * Find the k-th date after the first date.
 *
 * @param r - The dates of the rule.
 * @param k - The number of the date. 0 is the first date.
 * @returns The date.
 */
export function nth(r: Dates, k: number): string {
  const day = r.last_day ? 31 : +r.start.slice(8, 10);
  return addPeriod(r.start, k * (r.every ?? 1), r.unit ?? 'm', day);
}

/**
 * List the dates of the rule from `from` to `to`, with the oldest first.
 *
 * The list includes `from` and `to`.
 *
 * @param r - The dates of the rule.
 * @param from - The first day.
 * @param to - The last day.
 * @param loan - The loan of an EMI rule, if there is one.
 * @returns The dates, with a maximum of 1000 for a rule that is not an EMI
 *   rule.
 */
export function dates(
  r: Dates,
  from: string,
  to: string,
  loan?: Loan | null
): string[] {
  const end = r.ends && r.ends <= to ? prevDay(r.ends) : to;
  if (loan)
    return plan(loan)
      .map(x => x.date)
      .filter(d => d >= r.start && d >= from && d <= end);
  const out: string[] = [];
  if (!((r.every ?? 0) > 0)) return out;
  // Go directly to a date near `from`. Do not walk from the first date.
  const per = (r.every ?? 1) * {d: 1, w: 7, m: 30.44, y: 365.25}[r.unit ?? 'm'];
  let k = Math.max(0, Math.floor((ms(from) - ms(r.start)) / DAY / per) - 1);
  for (let d = nth(r, k); d <= end && out.length < 1000; d = nth(r, ++k))
    if (d >= from && d >= r.start) out.push(d);
  return out;
}

/**
 * Find the day before a day.
 *
 * @param iso - The day, as YYYY-MM-DD.
 * @returns The day before, as YYYY-MM-DD.
 */
export const prevDay = (iso: string): string =>
  new Date(ms(iso) - DAY).toISOString().slice(0, 10);

/**
 * Find the day of an entry.
 *
 * If the rule tells it to, a Saturday or a Sunday moves to the Friday before or
 * to the Monday after.
 *
 * @param due - The date that the rule makes.
 * @param weekends - How the rule moves a date on a weekend, if it does.
 * @returns The day.
 */
export function shift(due: string, weekends: Weekends | undefined): string {
  const wd = new Date(ms(due)).getUTCDay();
  if (!weekends || weekends === 'keep' || (wd !== 0 && wd !== 6)) return due;
  const by = weekends === 'before' ? (wd === 6 ? -1 : -2) : wd === 6 ? 2 : 1;
  return new Date(ms(due) + by * DAY).toISOString().slice(0, 10);
}

/**
 * Find the time of 00:05 on a day in a time zone (6a).
 *
 * If this device does not know the zone, the zone counts as UTC.
 *
 * @param day - The day, as YYYY-MM-DD.
 * @param tz - The time zone.
 * @returns The time, in milliseconds.
 */
export function releaseAt(day: string, tz: string): number {
  const guess = ms(day) + 5 * 60_000;
  let t = guess - offset(guess, tz);
  t = guess - offset(t, tz); // one more time, for a day when the clocks change
  return t;
}

// One formatter for each zone, because it costs much more to make a formatter
// than to use it (review C.4.1).
const formatters = new Map<string, Intl.DateTimeFormat>();
/**
 * Get the formatter for a time zone, and make it if it is new.
 *
 * @param tz - The time zone.
 * @returns The formatter.
 */
const formatter = (tz: string): Intl.DateTimeFormat => {
  let f = formatters.get(tz);
  if (!f)
    formatters.set(
      tz,
      (f = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }))
    );
  return f;
};

/**
 * Find the offset of a time zone from UTC at a time.
 *
 * @param t - The time, in milliseconds.
 * @param tz - The time zone.
 * @returns The offset, in milliseconds, or 0 if this device does not know the
 *   zone.
 */
function offset(t: number, tz: string): number {
  try {
    const p = Object.fromEntries(
      formatter(tz)
        .formatToParts(new Date(t))
        .map(x => [x.type, x.value])
    );
    return (
      Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) -
      Math.floor(t / 1000) * 1000
    );
  } catch {
    return 0;
  }
}

// --- What a rule posts (review A.4). The engine and the content rules both use
// these functions, thus they cannot become different. ---

type Rec = {[key: string]: unknown};
/**
 * Find the one-off of a date, if it has one.
 *
 * A one-off is a skip, or fields that are different on that date only.
 *
 * @param r - The fields of the rule.
 * @param due - The date.
 * @returns The one-off, or undefined if the date has none.
 * @throws Malformed if the list of one-offs is not correct.
 */
export const onceFor = (r: Fields, due: string): Fields | undefined =>
  (r.once === undefined ? [] : fieldsList(r.once, 'once')).find(
    o => o.due === due
  );

/**
 * Read how a rule moves a date on a weekend.
 *
 * @param v - The value, or undefined if the rule does not tell.
 * @returns The value, as a weekend move, or undefined.
 * @throws Malformed if the value is not one of the moves.
 */
export function weekendsOf(v: unknown): Weekends | undefined {
  if (v === undefined) return undefined;
  const w = WEEKENDS.find(x => x === v);
  if (w === undefined) throw new readers.Malformed('weekends: expected a move');
  return w;
}

/**
 * Make the entry that a rule posts on a date.
 *
 * This is the entry of the rule, on the day after a weekend move, with the
 * one-off of that date.
 *
 * @param r - The fields of the rule.
 * @param due - The date.
 * @returns The fields of the entry.
 * @throws Malformed if a field of the rule is not correct.
 */
export const ruleEntry = (r: Fields, due: string): Fields => {
  const once = onceFor(r, due)?.fields;
  return {
    ...fields(r.entry, 'entry'),
    date: shift(due, weekendsOf(r.weekends)),
    ...(once === undefined ? {} : fields(once, 'once.fields')),
  };
};

/**
 * Read the dates of a rule: its start, its end and how often it repeats.
 *
 * @param r - The fields of the rule.
 * @returns The dates of the rule.
 * @throws Malformed if a field has an incorrect type.
 */
export function datesOf(r: Fields): Dates {
  const every = readers.opt(readers.num)(r.every, 'every');
  const unit = r.unit === undefined ? undefined : unitOf(r.unit, 'unit');
  const lastDay = readers.opt(readers.bool)(r.last_day, 'last_day');
  const ends = readers.opt(readers.str)(r.ends, 'ends');
  return {
    start: readers.str(r.start, 'start'),
    ...(every === undefined ? {} : {every}),
    ...(unit === undefined ? {} : {unit}),
    ...(lastDay === undefined ? {} : {last_day: lastDay}),
    ...(ends === undefined ? {} : {ends}),
  };
}

/**
 * Find the loan of an EMI rule.
 *
 * The loan is an account of a loan type, not deleted, with terms.
 *
 * @param r - The fields of the rule.
 * @param account - The function that finds an account by its ID.
 * @returns The loan, or null if the account is not such a loan or if the rule
 *   is not an EMI rule.
 * @throws Malformed if a field of the rule or of the account is not correct.
 */
export function ruleLoan(
  r: Rec,
  account: (
    id: Uint8Array
  ) => {fields: Rec; deleted: boolean} | null | undefined
): Loan | null {
  if (r.kind !== 'emi') return null;
  const a = account(readers.bytes(readers.rec(r.entry, 'entry').loan));
  if (
    !a ||
    a.deleted ||
    !LOAN_TYPES.includes(readers.str(a.fields.type)) ||
    !(Array.isArray(a.fields.terms) && a.fields.terms.length)
  )
    return null;
  return readLoan(a.fields);
}
