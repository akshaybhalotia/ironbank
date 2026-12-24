// A loan's plan (build.md, Step 2: Loans): its EMIs, each one's principal and interest, and what's left after it.
// Worked out the same on every device: whole paise, interest rounded half up, and no fractions that browsers could round
// differently. A compounded rate needs a fractional power, so it's worked out once and saved with the terms.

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

// One set of terms, from an EMI on (4b). rate: ten-thousandths of a percent, a rate_per. An EMI every `every` every_unit.
// split: "p" in proportion, "c" compounded (period_rate: the rate for one EMI, in trillionths). emis: how many EMIs these
// terms run for, counted from `from`; the last one clears what's left.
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
 * Read one set of a loan's terms.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The terms.
 * @throws Malformed if a field is missing or of the wrong type.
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
 * Read a loan account's fields as a loan: its amount, first EMI and terms.
 *
 * @param f - The account's fields.
 * @returns The loan.
 * @throws Malformed if a field is missing or of the wrong type.
 */
export function readLoan(f: Record<string, unknown>): Loan {
  const terms = readers.listOf(f.terms, readSegment, 'terms');
  return {
    principal: readers.num(f.principal, 'principal'),
    // no terms: no schedule, and maybe no first EMI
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

export const MAX_EMIS = 36500; // a hundred years of daily EMIs: the plan stops there whatever the terms say

// Periods in twelfths of a day, so a month is a twelfth of a 365-day year and every ratio is whole (8a).
const LEN: Record<Unit, number> = {d: 12, w: 84, m: 365, y: 4380};
const RATE = 1_000_000; // rate is in millionths: ten-thousandths of a percent
const TRILLION = 1_000_000_000_000n;

// a / b rounded half up, both whole and a ≥ 0.
const halfUp = (a: bigint, b: bigint): number =>
  Number((2n * a + b) / (2n * b));

// One EMI's interest on what's left.
export function interest(left: number, s: Segment): number {
  if (left <= 0) return 0;
  if (s.split === 'c')
    return halfUp(BigInt(left) * BigInt(s.period_rate ?? 0), TRILLION);
  return halfUp(
    BigInt(left) * BigInt(s.rate) * BigInt(s.every * LEN[s.every_unit]),
    BigInt(RATE) * BigInt(LEN[s.rate_per])
  );
}

// The rate for one EMI, as a fraction: for working out an EMI, which is then saved, so a float is fine here.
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

// The compounded rate for one EMI, in trillionths, to save with the terms (8b).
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

// The EMI that clears `left` in n EMIs at r a period, to the paisa.
export function emiFor(left: number, r: number, n: number): number {
  if (n <= 0) return left;
  if (r === 0) return Math.round(left / n);
  const g = (1 + r) ** n;
  return Math.round((left * r * g) / (g - 1));
}

// How many EMIs a tenure makes, or null if it doesn't come out whole (7a).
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

// An ISO day plus n units. Months and years keep `day` of the month, or the month's last when it's shorter.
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
  // Terms the rules allow can run past what dates hold: stop at the ends of four-digit years.
  const y2 = t.getUTCFullYear();
  if (!(y2 >= 1)) return FIRST_DAY;
  return y2 > 9999 ? LAST_DAY : t.toISOString().slice(0, 10);
}
const [FIRST_DAY, LAST_DAY] = ['0001-01-01', '9999-12-31'];
// Date.UTC reads years 0-99 as 1900-1999; setUTCFullYear doesn't.
const utc = (y: number, m: number, d: number) => {
  const t = new Date(0);
  t.setUTCFullYear(y, m, d);
  return t;
};

// The day before the first EMI by one period: where the plan line starts, with all of it owed.
export const planStart = (l: Loan): string => {
  const s = l.terms[0];
  return addPeriod(l.first_emi, -s.every, s.every_unit);
};

// The plan, EMI by EMI.
// start: what was owed on the day the loan was added; EMIs due from that day on start from it (a loan already running).
// paid: part-payments, taken off what's left on their day, at the same EMI.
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
    .sort((a, b) => a.date.localeCompare(b.date));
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
    if (date === LAST_DAY) break; // a plan past year 9999
    if (!started && date >= opts.start!.date)
      [left, started] = [opts.start!.left, true];
    while (p < paid.length && paid[p].date <= date) left -= paid[p++].amount;
    if (left <= 0) break; // paid off early
    const i = interest(left, s);
    const pay = k === lastK ? left + i : Math.min(s.emi, left + i);
    left -= pay - i;
    rows.push({k, date, emi: pay, principal: pay - i, interest: i, left});
    if (left <= 0 || !Number.isSafeInteger(left)) break; // paid off, or nonsense terms that only grow
  }
  return rows;
}

// What's left after the EMIs due before a day: what was owed that day, if every EMI was paid on time.
export function leftBefore(l: Loan, day: string): number {
  const before = plan(l).filter(r => r.date < day);
  return before.length ? before.at(-1)!.left : l.principal;
}

// What's left just before EMI `from`, by the plan's rows: the principal before the first.
export const leftAt = (
  l: Pick<Loan, 'principal'>,
  rows: Row[],
  from: number
): number => (from > 1 ? (rows[from - 2]?.left ?? 0) : l.principal);

// New terms from EMI `from` on (4b): those before it kept, those from it on replaced. The EMI keeps the plan's end
// unless one is given; then the terms run until it clears what's left, which moves the end.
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

// EMIs worked out on what was left on `day` (12): the plan from that day, with later money, and anything dated on or
// before it but recorded since (what was left then now differs) as money on that day.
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

// A new amount borrowed or lent: every set of terms' EMI worked out again, in order, so each still ends where it did. A
// lender's EMI that was typed is dropped (asked 2026-12-14).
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

// Edit on EMIs worked out on what was left (14a): the amount and terms for what's left that day now; null if nothing is.
export function rebase(
  l: Loan,
  left: number
): {emi_base: number; terms: Segment[]} | null {
  return left > 0 ? {emi_base: left, terms: reworkEmis(l, left)} : null;
}

// How many EMIs it takes to clear `left` at these terms, up to the cap (one that never gets smaller runs to it).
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

// The terms in effect for EMI k.
export const segmentAt = (l: Loan, k: number): Segment =>
  [...l.terms].reverse().find(s => s.from <= k) ?? l.terms[0];

// The EMI due on a day, as recorded (3a, 13a): its interest on what's actually left, at the terms for that EMI, and the
// plan's EMI; or what's left with its interest, for the last EMI or when that's less. null if no EMI falls due that day.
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
