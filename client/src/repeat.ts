// Recurring entries (step 4, part 3): the dates a rule makes. Pure, so every device gives the same answer.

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
export const QUEUE_DAYS = 60; // queued this far ahead (16a)
export const EVERY_MAX = 999; // a rule repeats every 1 to this many units
export const EMI_RULE_KEYS = ['loan', 'account', 'head', 'whose', 'note']; // what an EMI rule's entry keeps (7b)

// How often: every so many units from the first date; the 29th to 31st fall on a shorter month's last day, and
// last_day keeps to the month's last day. ends: no date on or after it. An EMI rule follows its loan's schedule instead.
export type Dates = {
  every?: number;
  unit?: Unit;
  start: string;
  last_day?: boolean;
  ends?: string;
};

const DAY = 86_400_000;
const ms = (iso: string) =>
  Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));

// Does the rule make this date (before any weekend move)?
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

// The k-th date after the first (0: the first).
export function nth(r: Dates, k: number): string {
  const day = r.last_day ? 31 : +r.start.slice(8, 10);
  return addPeriod(r.start, k * (r.every ?? 1), r.unit ?? 'm', day);
}

// Its dates from `from` to `to`, both included, oldest first.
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
  // Skip ahead to near `from` rather than walking from the first date.
  const per = (r.every ?? 1) * {d: 1, w: 7, m: 30.44, y: 365.25}[r.unit ?? 'm'];
  let k = Math.max(0, Math.floor((ms(from) - ms(r.start)) / DAY / per) - 1);
  for (let d = nth(r, k); d <= end && out.length < 1000; d = nth(r, ++k))
    if (d >= from && d >= r.start) out.push(d);
  return out;
}

export const prevDay = (iso: string): string =>
  new Date(ms(iso) - DAY).toISOString().slice(0, 10);

// The day an entry falls on: a Saturday or Sunday moved to the Friday before or the Monday after, if the rule says so.
export function shift(due: string, weekends: Weekends | undefined): string {
  const wd = new Date(ms(due)).getUTCDay();
  if (!weekends || weekends === 'keep' || (wd !== 0 && wd !== 6)) return due;
  const by = weekends === 'before' ? (wd === 6 ? -1 : -2) : wd === 6 ? 2 : 1;
  return new Date(ms(due) + by * DAY).toISOString().slice(0, 10);
}

// 00:05 on a day in a time zone, as a time (6a). A zone this device doesn't know counts as UTC.
export function releaseAt(day: string, tz: string): number {
  const guess = ms(day) + 5 * 60_000;
  let t = guess - offset(guess, tz);
  t = guess - offset(t, tz); // once more, for a day the clocks change
  return t;
}

// One formatter per zone: making one costs far more than using it (review C.4.1).
const formatters = new Map<string, Intl.DateTimeFormat>();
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

// --- what a rule posts (review A.4): the engine and the content rules both use these, so they can't drift apart ---

type Rec = {[key: string]: unknown};
// A date's one-off, if it has one: a skip, or fields that differ that once.
export const onceFor = (r: Fields, due: string): Fields | undefined =>
  (r.once === undefined ? [] : fieldsList(r.once, 'once')).find(
    o => o.due === due
  );

/**
 * Read how a rule moves a date on a weekend.
 *
 * @param v - The value: undefined if the rule doesn't say.
 * @returns The value, as a weekend move, or undefined.
 * @throws Malformed if the value is not one of the moves.
 */
export function weekendsOf(v: unknown): Weekends | undefined {
  if (v === undefined) return undefined;
  const w = WEEKENDS.find(x => x === v);
  if (w === undefined) throw new readers.Malformed('weekends: expected a move');
  return w;
}

// What a rule would post on a date: its entry, on the day (weekends moved), with that date's one-off.
export const ruleEntry = (r: Fields, due: string): Fields => {
  const once = onceFor(r, due)?.fields;
  return {
    ...fields(r.entry, 'entry'),
    date: shift(due, weekendsOf(r.weekends)),
    ...(once === undefined ? {} : fields(once, 'once.fields')),
  };
};

/**
 * Read a rule's dates: its start, end and how often it repeats.
 *
 * @param r - The rule's fields.
 * @returns The rule's dates.
 * @throws Malformed if a field is of the wrong type.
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

// An EMI rule's loan: an account of a loan's type, not deleted, with terms; null otherwise, or for other kinds.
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
