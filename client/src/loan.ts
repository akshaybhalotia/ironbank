// The plan of a loan (build.md, Step 2: Loans): its EMIs, the principal and the
// interest of each EMI, and what is left after it. Each device calculates the
// same result. The code uses whole paise and rounds interest half up. It uses
// no fractions that browsers can round differently. A compounded rate needs a
// fractional power. Thus the code calculates it one time and keeps it with the
// terms.

import * as readers from './check.ts';

export type Unit = 'd' | 'w' | 'm' | 'y';
export const UNITS: Unit[] = ['d', 'w', 'm', 'y'];

/**
 * Read a unit of time.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The value, as a unit.
 * @throws Malformed if the value is not one of the units.
 */
export function unitOf(v: unknown, what = 'a unit'): Unit {
  const u = UNITS.find(x => x === v);
  if (u === undefined) throw new readers.Malformed(`${what}: expected a unit`);
  return u;
}

// One set of terms, from an EMI and after it (4b).
// - rate: in units of 0.0001 percent, for each rate_per.
// - There is an EMI every `every` every_unit.
// - split: "p" is in proportion, "c" is compounded. period_rate is the rate for
//   one EMI, in units of 10^-12.
// - emis: the number of EMIs for these terms, from `from`. The last EMI clears
//   what is left.
export type Segment = {
  from: number;
  rate: number;
  rate_per: Unit;
  every: number;
  every_unit: Unit;
  split: 'p' | 'c';
  period_rate?: number;
  emi: number;
  emis: number;
};
export type Loan = {principal: number; first_emi: string; terms: Segment[]};

/**
 * Read one set of the terms of a loan.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The terms.
 * @throws Malformed if a field is missing or has an incorrect type.
 */
export function readSegment(v: unknown, what = 'terms'): Segment {
  const r = readers.rec(v, what);
  const split = r.split;
  if (split !== 'p' && split !== 'c')
    throw new readers.Malformed(`${what}.split: expected p or c`);
  return {
    from: readers.num(r.from, `${what}.from`),
    rate: readers.num(r.rate, `${what}.rate`),
    rate_per: unitOf(r.rate_per, `${what}.rate_per`),
    every: readers.num(r.every, `${what}.every`),
    every_unit: unitOf(r.every_unit, `${what}.every_unit`),
    split,
    ...(r.period_rate === undefined
      ? {}
      : {period_rate: readers.num(r.period_rate, `${what}.period_rate`)}),
    emi: readers.num(r.emi, `${what}.emi`),
    emis: readers.num(r.emis, `${what}.emis`),
  };
}

/**
 * Read the fields of a loan account as a loan: its amount, first EMI and terms.
 *
 * @param f - The fields of the account.
 * @returns The loan.
 * @throws Malformed if a field is missing or has an incorrect type.
 */
export function readLoan(f: Record<string, unknown>): Loan {
  const terms = readers.listOf(f.terms, readSegment, 'terms');
  return {
    principal: readers.num(f.principal, 'principal'),
    // With no terms, there is no schedule, and possibly no first EMI.
    first_emi: terms.length
      ? readers.str(f.first_emi, 'first_emi')
      : (readers.opt(readers.str)(f.first_emi) ?? ''),
    terms,
  };
}
export type Row = {
  k: number;
  date: string;
  emi: number;
  principal: number;
  interest: number;
  left: number;
};

// A hundred years of daily EMIs. The plan stops there, for all terms.
export const MAX_EMIS = 36500;

// The periods, in units of 1/12 of a day. Thus a month is 1/12 of a 365-day
// year, and each ratio is a whole number (8a).
const LEN: Record<Unit, number> = {d: 12, w: 84, m: 365, y: 4380};
const RATE = 1_000_000; // rate is in units of 10^-6, which is 0.0001 percent
const TRILLION = 1_000_000_000_000n;

/**
 * Divide a by b and round half up.
 *
 * @param a - A whole number, a ≥ 0.
 * @param b - A whole number.
 * @returns The result.
 */
const halfUp = (a: bigint, b: bigint): number =>
  Number((2n * a + b) / (2n * b));

/**
 * Calculate the interest of one EMI on what is left.
 *
 * @param left - What is left of the loan.
 * @param s - The terms.
 * @returns The interest, or 0 if nothing is left.
 */
export function interest(left: number, s: Segment): number {
  if (left <= 0) return 0;
  if (s.split === 'c')
    return halfUp(BigInt(left) * BigInt(s.period_rate ?? 0), TRILLION);
  return halfUp(
    BigInt(left) * BigInt(s.rate) * BigInt(s.every * LEN[s.every_unit]),
    BigInt(RATE) * BigInt(LEN[s.rate_per])
  );
}

/**
 * Get the rate for one EMI, as a fraction.
 *
 * The code uses it to calculate an EMI, and then it keeps the EMI. Thus a float
 * is satisfactory here.
 *
 * @param s - The terms.
 * @returns The rate.
 */
export function periodRate(
  s: Pick<
    Segment,
    'rate' | 'rate_per' | 'every' | 'every_unit' | 'split' | 'period_rate'
  >
): number {
  return s.split === 'c'
    ? (s.period_rate ?? 0) / 1e12
    : (s.rate * s.every * LEN[s.every_unit]) / (RATE * LEN[s.rate_per]);
}

/**
 * Calculate the compounded rate for one EMI, in units of 10^-12, to keep with
 * the terms (8b).
 *
 * @param rate - The rate, in units of 0.0001 percent.
 * @param ratePer - The unit of time of the rate.
 * @param every - The number of units between EMIs.
 * @param everyUnit - The unit of time between EMIs.
 * @returns The rate for one EMI.
 */
export function compounded(
  rate: number,
  ratePer: Unit,
  every: number,
  everyUnit: Unit
): number {
  return Math.round(
    ((1 + rate / RATE) ** ((every * LEN[everyUnit]) / LEN[ratePer]) - 1) * 1e12
  );
}

/**
 * Calculate the EMI that clears `left` in n EMIs at the rate r for each
 * period, to the paisa.
 *
 * @param left - What is left of the loan.
 * @param r - The rate for one period, as a fraction.
 * @param n - The number of EMIs.
 * @returns The EMI, or `left` if n is 0 or less.
 */
export function emiFor(left: number, r: number, n: number): number {
  if (n <= 0) return left;
  if (r === 0) return Math.round(left / n);
  const g = (1 + r) ** n;
  return Math.round((left * r * g) / (g - 1));
}

/**
 * Calculate the number of EMIs in a tenure (7a).
 *
 * @param tenure - The length of the tenure.
 * @param tenureUnit - The unit of the tenure.
 * @param every - The number of units between EMIs.
 * @param everyUnit - The unit of time between EMIs.
 * @returns The number, or null if it is not a whole number.
 */
export function emiCount(
  tenure: number,
  tenureUnit: Unit,
  every: number,
  everyUnit: Unit
): number | null {
  const total = tenure * LEN[tenureUnit];
  const per = every * LEN[everyUnit];
  return Number.isInteger(tenure) &&
    tenure > 0 &&
    every > 0 &&
    total % per === 0
    ? total / per
    : null;
}

/**
 * Add n units to an ISO day.
 *
 * Months and years keep `day` of the month, or the last day of the month when
 * the month is shorter.
 *
 * @param iso - The day, as YYYY-MM-DD.
 * @param n - The number of units. It can be below zero.
 * @param unit - The unit.
 * @param day - The day of the month to keep.
 * @returns The new day, but not before 0001-01-01 or after 9999-12-31.
 */
export function addPeriod(
  iso: string,
  n: number,
  unit: Unit,
  day = +iso.slice(8, 10)
): string {
  const [y, m, d] = [+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)];
  let t: Date;
  if (unit === 'd' || unit === 'w')
    t = utc(y, m, d + n * (unit === 'w' ? 7 : 1));
  else {
    const months = m + n * (unit === 'y' ? 12 : 1);
    t = utc(y, months, Math.min(day, utc(y, months + 1, 0).getUTCDate()));
  }
  // The rules allow terms that go past the dates that a Date can hold. Thus
  // stop at the ends of four-digit years.
  const y2 = t.getUTCFullYear();
  if (!(y2 >= 1)) return FIRST_DAY;
  return y2 > 9999 ? LAST_DAY : t.toISOString().slice(0, 10);
}
const [FIRST_DAY, LAST_DAY] = ['0001-01-01', '9999-12-31'];
/**
 * Make a date in UTC.
 *
 * Date.UTC reads years 0-99 as 1900-1999. setUTCFullYear does not.
 *
 * @param y - The year.
 * @param m - The month, 0 to 11. It can go past these limits.
 * @param d - The day. It can go past the days of the month.
 * @returns The date.
 */
const utc = (y: number, m: number, d: number) => {
  const t = new Date(0);
  t.setUTCFullYear(y, m, d);
  return t;
};

/**
 * Find the day that is one period before the first EMI.
 *
 * The line of the plan starts there, with all of the loan owed.
 *
 * @param l - The loan.
 * @returns The day.
 */
export const planStart = (l: Loan): string => {
  const s = l.terms[0];
  return addPeriod(l.first_emi, -s.every, s.every_unit);
};

/**
 * Make the plan of a loan, EMI by EMI.
 *
 * @param l - The loan.
 * @param opts - `start` is what was owed on the day when the loan was added.
 *   The EMIs due from that day start from it (for a loan that already runs).
 *   `paid` is the part-payments. Each one comes off what is left on its day,
 *   and the EMI stays the same.
 * @returns The rows of the plan, or an empty list if there are no terms.
 */
export function plan(
  l: Loan,
  opts: {
    start?: {date: string; left: number};
    paid?: Array<{date: string; amount: number}>;
  } = {}
): Row[] {
  const terms = l.terms;
  if (!terms.length) return [];
  const paid = [...(opts.paid ?? [])]
    .filter(p => !opts.start || p.date >= opts.start.date)
    .toSorted((a, b) => a.date.localeCompare(b.date));
  const day = +l.first_emi.slice(8, 10);
  const lastK = terms.at(-1)!.from + terms.at(-1)!.emis - 1;
  const rows: Row[] = [];
  let left = l.principal;
  let si = 0;
  let segStart = l.first_emi;
  let segK = 1;
  let started = !opts.start;
  let p = 0;
  for (let k = 1; k <= lastK && rows.length < MAX_EMIS; k++) {
    if (si + 1 < terms.length && k === terms[si + 1].from) {
      segStart = addPeriod(
        segStart,
        (k - segK) * terms[si].every,
        terms[si].every_unit,
        day
      );
      [si, segK] = [si + 1, k];
    }
    const s = terms[si];
    const date = addPeriod(segStart, (k - segK) * s.every, s.every_unit, day);
    if (date === LAST_DAY) break; // a plan after year 9999
    if (!started && date >= opts.start!.date)
      [left, started] = [opts.start!.left, true];
    while (p < paid.length && paid[p].date <= date) left -= paid[p++].amount;
    if (left <= 0) break; // paid off early
    const i = interest(left, s);
    const pay = k === lastK ? left + i : Math.min(s.emi, left + i);
    left -= pay - i;
    rows.push({k, date, emi: pay, principal: pay - i, interest: i, left});
    // Paid off, or terms that make no sense and only increase the amount.
    if (left <= 0 || !Number.isSafeInteger(left)) break;
  }
  return rows;
}

/**
 * Calculate what is left after the EMIs due before a day.
 *
 * This is what was owed on that day, if each EMI was paid on time.
 *
 * @param l - The loan.
 * @param day - The day.
 * @returns What is left.
 */
export function leftBefore(l: Loan, day: string): number {
  const before = plan(l).filter(r => r.date < day);
  return before.length ? before.at(-1)!.left : l.principal;
}

/**
 * Find what is left just before EMI `from`, from the rows of the plan.
 *
 * Before the first EMI, this is the principal.
 *
 * @param l - The loan.
 * @param rows - The rows of the plan.
 * @param from - The number of the EMI.
 * @returns What is left, or 0 if the plan has no such row.
 */
export const leftAt = (
  l: Pick<Loan, 'principal'>,
  rows: Row[],
  from: number
): number => (from > 1 ? (rows[from - 2]?.left ?? 0) : l.principal);

/**
 * Make new terms from EMI `from` and after it (4b).
 *
 * The terms before that EMI stay. The terms from it and after it change. The
 * EMI keeps the end of the plan, unless the caller gives an EMI. Then the terms
 * run until the EMI clears what is left, and this moves the end.
 *
 * @param l - The loan.
 * @param from - The number of the first EMI of the new terms.
 * @param t - The new terms.
 * @param emi - The new EMI, if the person typed one.
 * @returns The full list of terms.
 */
export function changeTerms(
  l: Loan,
  from: number,
  t: Omit<Segment, 'from' | 'emi' | 'emis'>,
  emi?: number
): Segment[] {
  const before = l.terms.filter(s => s.from < from);
  const rows = plan(l);
  const lastK = l.terms.at(-1)!.from + l.terms.at(-1)!.emis - 1;
  const left = leftAt(l, rows, from);
  const keep = Math.max(1, lastK - from + 1);
  const seg: Segment = {
    ...t,
    from,
    emi: emi ?? emiFor(left, periodRate(t), keep),
    emis: keep,
  };
  if (emi !== undefined) seg.emis = emisToClear(left, seg);
  return [...before, seg];
}

export type Paid = {date: string; amount: number; late?: boolean};

/**
 * Calculate the EMIs on what was left on `day` (12).
 *
 * This is the plan from that day, with the money after it. Some money has a
 * date on or before that day, but someone recorded it after that day. Thus
 * what was left then is now different. This money counts as money on that day.
 *
 * @param l - The loan, with its principal as what was left on `day`.
 * @param paid - The money paid.
 * @param day - The day.
 * @param leftThen - What is left on that day now, from all records.
 * @returns The rows of the plan, and the money that the plan counts.
 */
export function fromBase(
  l: Loan,
  paid: Paid[],
  day: string,
  leftThen: number
): {rows: Row[]; paid: Paid[]} {
  const late = l.principal - leftThen;
  const counted = [
    ...(late ? [{date: day, amount: late, late: true}] : []),
    ...paid.filter(p => p.date > day),
  ];
  return {
    rows: plan(l, {start: {date: day, left: l.principal}, paid: counted}),
    paid: counted,
  };
}

/**
 * Calculate the EMIs again for a new amount borrowed or lent.
 *
 * The code calculates the EMI of each set of terms again, in order. Thus each
 * set still ends where it ended before. If a lender typed an EMI, the code does
 * not keep it (asked 2026-12-14).
 *
 * @param l - The loan.
 * @param principal - The new amount.
 * @returns The terms with the new EMIs.
 */
export function reworkEmis(l: Loan, principal: number): Segment[] {
  const terms: Segment[] = [];
  for (const s of l.terms) {
    const left =
      s.from === 1
        ? principal
        : (plan({...l, principal, terms}).find(r => r.k === s.from - 1)?.left ??
          0);
    terms.push({...s, emi: Math.max(1, emiFor(left, periodRate(s), s.emis))});
  }
  return terms;
}

/**
 * Change a loan that has EMIs on what was left (14a).
 *
 * @param l - The loan.
 * @param left - What is left on that day now.
 * @returns The amount and the terms for what is left, or null if nothing is
 *   left.
 */
export function rebase(
  l: Loan,
  left: number
): {emi_base: number; terms: Segment[]} | null {
  return left > 0 ? {emi_base: left, terms: reworkEmis(l, left)} : null;
}

/**
 * Count the EMIs that clear `left` with these terms, to a maximum of
 * MAX_EMIS.
 *
 * If the amount never decreases, the count goes to the maximum.
 *
 * @param left - What is left of the loan.
 * @param s - The terms.
 * @returns The number of EMIs, 1 or more.
 */
export function emisToClear(left: number, s: Segment): number {
  let n = 0;
  while (left > 0 && n < MAX_EMIS) {
    const i = interest(left, s);
    if (s.emi <= i) return MAX_EMIS;
    left -= s.emi - i;
    n++;
  }
  return Math.max(n, 1);
}

/**
 * Find the terms that apply to EMI k.
 *
 * @param l - The loan.
 * @param k - The number of the EMI.
 * @returns The terms.
 */
export const segmentAt = (l: Loan, k: number): Segment =>
  l.terms.findLast(s => s.from <= k) ?? l.terms[0];

/**
 * Calculate the EMI due on a day, as the device records it (3a, 13a).
 *
 * The interest is on what is really left, with the terms for that EMI. The
 * amount is the EMI of the plan. Some EMIs are different: the last EMI, and
 * an EMI when what is left plus its interest is less than the EMI of the
 * plan. For these, the amount is what is left plus its interest.
 *
 * @param l - The loan.
 * @param due - The day.
 * @param left - What is really left.
 * @returns The amount, the principal and the interest, or null if no EMI is due
 *   on that day.
 */
export function emiSplit(
  l: Loan,
  due: string,
  left: number
): {amount: number; principal: number; interest: number} | null {
  const rows = plan(l);
  const row = rows.find(r => r.date === due);
  if (!row) return null;
  const s = segmentAt(l, row.k);
  const i = interest(left, s);
  const clear = Math.max(0, left) + i;
  const amount = row.k === rows.at(-1)!.k || clear < s.emi ? clear : s.emi;
  return {amount, principal: amount - i, interest: i};
}
