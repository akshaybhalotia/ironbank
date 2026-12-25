// The months of a workspace (build.md, Months). Each month starts on its day,
// or on the last day of a shorter month. It continues until the day before the
// next month starts.
import {addPeriod} from './loan.ts';
import {HOME_KIND} from './limits.ts';
import * as readers from './check.ts';

/**
 * Get the day today on this device, as an ISO day.
 *
 * @param d - The time. The default is now.
 * @returns The day, as YYYY-MM-DD, in the local time zone.
 */
export const localDay = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Find the start of a month, n months after the month of a day.
 *
 * @param iso - A day in the first month.
 * @param n - The number of months to add.
 * @param day - The day of the month on which the month starts.
 * @returns The start, on the last day of the month if the month is shorter.
 */
const startIn = (iso: string, n: number, day: number) =>
  addPeriod(`${iso.slice(0, 7)}-01`, n, 'm', day);

// The month's day (step 5, part 4, version 23). It is one day, or a schedule.
// A schedule has a day from a month and after it. Or it has the last working
// day (Monday to Friday) of the month before (16a, 3a in round 2). It also has
// the months that started early (16a).
// The key of a month is its name, "YYYY-MM". The start of a month is its first
// day.
export type DaySet = {from: string; day?: number; rule?: 'last_working'};

/**
 * Read the month's day from a month and after it.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The day set.
 * @throws Malformed if a field has an incorrect type.
 */
export function readDaySet(v: unknown, what = 'days'): DaySet {
  const r = readers.rec(v, what);
  const day = readers.opt(readers.num)(r.day, `${what}.day`);
  if (r.rule !== undefined && r.rule !== 'last_working')
    throw new readers.Malformed(`${what}.rule: expected last_working`);
  return {
    from: readers.str(r.from, `${what}.from`),
    ...(day === undefined ? {} : {day}),
    ...(r.rule === undefined ? {} : {rule: r.rule}),
  };
}

/**
 * Read a month started early.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The month and the day on which it started.
 * @throws Malformed if a field is missing or has an incorrect type.
 */
export function readEarly(
  v: unknown,
  what = 'early'
): {month: string; on: string} {
  const r = readers.rec(v, what);
  return {
    month: readers.str(r.month, `${what}.month`),
    on: readers.str(r.on, `${what}.on`),
  };
}
export type Schedule = {
  base: number;
  days: DaySet[];
  early: Array<{month: string; on: string}>;
};
export type Day = number | Schedule;

/**
 * Get the day of the week of a date.
 *
 * @param iso - The date, as YYYY-MM-DD.
 * @returns 0 for Sunday to 6 for Saturday.
 */
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
/**
 * Find the day before a date.
 *
 * @param iso - The date, as YYYY-MM-DD.
 * @returns The day before, as YYYY-MM-DD.
 */
const dayBefore = (iso: string) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
/**
 * Find the last Monday-to-Friday day of month `ym`.
 *
 * @param ym - The month, as "YYYY-MM".
 * @returns The day, as YYYY-MM-DD.
 */
export function lastWorking(ym: string): string {
  let d = monthEnd(ym);
  while (weekday(d) === 0 || weekday(d) === 6) d = dayBefore(d);
  return d;
}
/**
 * Find where month `ym` starts with one setting, without early starts.
 *
 * With a day from the 16th, the month that has the name starts in the month
 * before it (build.md, Months).
 *
 * @param ym - The month, as "YYYY-MM".
 * @param d - The day, or "last_working".
 * @returns The start, as YYYY-MM-DD.
 */
const startWith = (ym: string, d: number | 'last_working') =>
  d === 'last_working'
    ? lastWorking(addMonths(ym, -1))
    : startIn(`${ym}-01`, d <= 15 ? 0 : -1, d);
/**
 * Find the setting of month `ym`: the latest setting from that month or before.
 *
 * @param ym - The month, as "YYYY-MM".
 * @param s - The schedule.
 * @returns The day, or "last_working". If no setting applies, the base day.
 */
export const settingAt = (ym: string, s: Schedule): number | 'last_working' => {
  const x = s.days.findLast(y => y.from <= ym);
  return x ? (x.rule ?? x.day!) : s.base;
};
/**
 * Find where month `ym` starts as planned, without an early start.
 *
 * @param ym - The month, as "YYYY-MM".
 * @param d - The month's day.
 * @returns The start, as YYYY-MM-DD.
 */
export const plannedStart = (ym: string, d: Day): string =>
  startWith(ym, typeof d === 'number' ? d : settingAt(ym, d));
/**
 * Find the first day of the month with the name `ym` ("YYYY-MM").
 *
 * A target "by" that month ends there.
 *
 * @param ym - The month, as "YYYY-MM".
 * @param d - The month's day.
 * @returns The first day, as YYYY-MM-DD.
 */
export const namedStart = (ym: string, d: Day): string =>
  (typeof d === 'number' ? undefined : d.early.find(e => e.month === ym)?.on) ??
  plannedStart(ym, d);

// The answers of a schedule, kept for each schedule object. To calculate them,
// the code walks through several months each time (review C.4.2).
const memo = new WeakMap<Schedule, Map<string, string>>();
/**
 * Get a kept answer of a schedule, or calculate and keep it.
 *
 * @param day - The schedule.
 * @param key - The key of the answer.
 * @param work - The function that calculates the answer.
 * @returns The answer.
 */
const kept = (day: Schedule, key: string, work: () => string): string => {
  let m = memo.get(day);
  if (!m) memo.set(day, (m = new Map()));
  let v = m.get(key);
  if (v === undefined) m.set(key, (v = work()));
  return v;
};

/**
 * Find the first day of the month that holds `iso`.
 *
 * @param iso - The day, as YYYY-MM-DD.
 * @param day - The month's day.
 * @returns The first day, as YYYY-MM-DD.
 */
export function monthStart(iso: string, day: Day): string {
  if (typeof day === 'number') {
    const here = startIn(iso, 0, day);
    return iso >= here ? here : startIn(iso, -1, day);
  }
  return kept(day, `s${iso}`, () => {
    for (let k = 2; k >= -2; k--) {
      const s = namedStart(addMonths(iso, k), day);
      if (s <= iso) return s;
    }
    return namedStart(addMonths(iso, -2), day);
  });
}

/**
 * Find the name of a month, as "YYYY-MM".
 *
 * From the 1st to the 15th, the name is the month in which it starts. From the
 * 16th, the name is the month in which it ends. With a schedule, the name is
 * the month whose start it is (or that holds it).
 *
 * @param start - The first day of the month.
 * @param day - The month's day.
 * @returns The name.
 */
export function monthName(start: string, day: Day): string {
  if (typeof day === 'number')
    return (day <= 15 ? start : startIn(start, 1, 1)).slice(0, 7);
  return kept(day, `n${start}`, () => {
    const at = monthStart(start, day);
    for (let k = -1; k <= 2; k++)
      if (namedStart(addMonths(at, k), day) === at) return addMonths(at, k);
    return at.slice(0, 7);
  });
}

/**
 * Find the first day of the month after the month that starts on `start`.
 *
 * @param start - The first day of the month.
 * @param day - The month's day.
 * @returns The first day of the next month.
 */
export const nextStart = (start: string, day: Day): string =>
  typeof day === 'number'
    ? startIn(start, 1, day)
    : namedStart(addMonths(monthName(start, day), 1), day);

/**
 * Count the whole days from one ISO date to a different ISO date.
 *
 * @param a - The earlier date.
 * @param b - The later date.
 * @returns The days between them.
 */
const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

/**
 * Find the number of `iso` in its month, and the number of days in the month.
 *
 * For example: "Day 16 of 31".
 *
 * @param iso - The day, as YYYY-MM-DD.
 * @param day - The month's day.
 * @returns The number of the day, and the number of days in the month.
 */
export function dayOf(iso: string, day: Day): {n: number; of: number} {
  const start = monthStart(iso, day);
  return {
    n: daysBetween(start, iso) + 1,
    of: daysBetween(start, nextStart(start, day)),
  };
}

/**
 * Read the month's day of a workspace from its record.
 *
 * The record has month_day, and then days and early (version 23). If none is
 * set, the day is the 1st.
 *
 * @param w - The record of the workspace, if there is one.
 * @returns The day, or a schedule if there are days or early starts.
 * @throws Malformed if a field has an incorrect type.
 */
export function monthDays(
  w: {month_day?: unknown; days?: unknown; early?: unknown} | undefined
): Day {
  const base = readers.opt(readers.num)(w?.month_day) ?? 1;
  const days = readers.listOf(w?.days ?? [], readDaySet, 'days');
  const early = readers.listOf(w?.early ?? [], readEarly, 'early');
  return days.length || early.length ? {base, days, early} : base;
}

/**
 * Find a problem with a schedule, if there is one.
 *
 * Each month must start after the month before it. An early start must be 7
 * days or less before the planned start of its month (16a). The check looks at
 * the months around each change.
 *
 * @param s - The schedule.
 * @returns "bad_field", or null if there is no problem.
 */
export function scheduleProblem(s: Schedule): string | null {
  for (const e of s.early) {
    const planned = plannedStart(e.month, s);
    if (!(e.on < planned) || daysBetween(e.on, planned) > 7) return 'bad_field';
  }
  const keys = new Set([
    ...s.days.map(x => x.from),
    ...s.early.map(e => e.month),
  ]);
  for (const k of keys) {
    for (let i = -1; i <= 1; i++) {
      const ym = addMonths(k, i);
      if (!(namedStart(addMonths(ym, -1), s) < namedStart(ym, s)))
        return 'bad_field';
    }
  }
  return null;
}

// Month arithmetic on "YYYY-MM" (or a day in it), written only one time
// (review C.2.4).
/**
 * Change a month into a number of months.
 *
 * @param ym - The month, as "YYYY-MM", or a day in it.
 * @returns The year × 12 plus the month, from 0.
 */
export const monthIndex = (ym: string): number =>
  +ym.slice(0, 4) * 12 + +ym.slice(5, 7) - 1;
const index = monthIndex;
/**
 * Add n months to a month.
 *
 * @param ym - The month, as "YYYY-MM", or a day in it.
 * @param n - The number of months. It can be below zero.
 * @returns The new month, as "YYYY-MM".
 */
export const addMonths = (ym: string, n: number): string => {
  const i = monthIndex(ym) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
};
/**
 * Find the last day of a calendar month: the day of the "by" of a target.
 *
 * @param ym - The month, as "YYYY-MM", or a day in it.
 * @returns The last day, as YYYY-MM-DD.
 */
export const monthEnd = (ym: string): string =>
  `${ym.slice(0, 7)}-${String(new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).getDate()).padStart(2, '0')}`;
/**
 * Calculate what the month of a budget head got: given, plus moved in, minus
 * moved out.
 *
 * @param m - The month.
 * @returns The amount.
 */
export const got = (m: {
  given: number;
  movedIn: number;
  movedOut: number;
}): number => m.given + m.movedIn - m.movedOut;
/**
 * Get the amount of an entry in the main currency.
 *
 * If its currency is the main currency, this is its own amount. If not, this is
 * the amount in the main currency that the entry gives (0 if none). Your income
 * check and the income check of Home read entries through this function
 * (review C.3.1).
 *
 * @param currency - The currency of the entry.
 * @param main - The main currency.
 * @param amount - The amount of the entry.
 * @param amountMain - The amount in the main currency that the entry gives.
 * @returns The amount in the main currency.
 * @throws Malformed if amountMain is not a number.
 */
export const inMain = (
  currency: unknown,
  main: unknown,
  amount: number,
  amountMain: unknown
): number =>
  currency === main ? amount : (readers.opt(readers.num)(amountMain) ?? 0);
/**
 * Change an amount of a budget head into the main currency, at the rate that
 * its two amounts give.
 *
 * @param h - The fields of the head.
 * @param n - The amount, in the currency of the head.
 * @returns The amount in the main currency, or 0 if the head has no amount in
 *   the main currency.
 * @throws Malformed if an amount of the head is not a number.
 */
export const headInMain = (
  h: {
    kind?: unknown;
    amount?: unknown;
    target?: unknown;
    amount_main?: unknown;
  },
  n: number
): number =>
  h.amount_main
    ? Math.round(
        (n * readers.num(h.amount_main)) /
          (readers.opt(readers.num)(
            h.kind === 'target' ? h.target : h.amount
          ) || 1)
      )
    : 0;

// A target as an answer leaves it: the amount of a raise, the last day of a new
// month. (Review C.3.6: one fold, for the rule and the question.)
export type TargetNow = {target: number; by: string};
/**
 * Apply an answer to a target.
 *
 * @param x - The target before the answer.
 * @param c - The answer.
 * @returns The target after the answer.
 * @throws Malformed if a field of the answer has an incorrect type.
 */
export const afterChoice = (
  x: TargetNow,
  c: {target?: unknown; by?: unknown}
): TargetNow => ({
  target: readers.opt(readers.num)(c.target) ?? x.target,
  by: readers.opt(readers.str)(c.by) ?? x.by,
});
/**
 * Get a target as all its answers until now leave it.
 *
 * The rule compares the next answer with this target.
 *
 * @param h - The fields of the head.
 * @returns The target and its "by".
 * @throws Malformed if a field has an incorrect type.
 */
export const targetNow = (h: {
  target?: unknown;
  by?: unknown;
  choices?: unknown;
}): TargetNow =>
  readers.listOf(h.choices ?? [], readers.rec, 'choices').reduce(afterChoice, {
    target: readers.num(h.target),
    by: readers.str(h.by),
  });

/**
 * Find the month in which an entry counts, for a head whose first month starts
 * on `first`.
 *
 * @param date - The date of the entry.
 * @param first - The start of the first month of the head.
 * @param day - The month's day.
 * @returns The start of the month of the entry, or `first` if the date is
 *   before it.
 */
export const flowMonth = (date: string, first: string, day: Day): string =>
  date < first ? first : monthStart(date, day);

/**
 * Calculate what a monthly, yearly or every-few-years head gets each month.
 *
 * This is the only place that calculates it (review C.1.4).
 *
 * @param kind - The kind of the head.
 * @param amount - The amount of the head.
 * @param every - The number of years, for a head of the kind "years".
 * @returns The amount for each month, or null for other kinds.
 */
export function fixedMonth(
  kind: string,
  amount: number,
  every = 1
): number | null {
  if (kind === 'monthly') return amount;
  if (kind === 'yearly') return Math.round(amount / 12);
  if (kind === 'years') return Math.round(amount / (12 * every));
  return null;
}

/**
 * Calculate what the month of a target that starts on `start` gets.
 *
 * This is what remains to save, divided by the months until its "by" month,
 * with this month included. After that month, it is nothing.
 *
 * @param target - The target.
 * @param by - The "by" month, as "YYYY-MM".
 * @param counted - What went in before. With refill, what was left.
 * @param start - The start of the month.
 * @param day - The month's day.
 * @returns The amount, or 0.
 */
export function targetMonth(
  target: number,
  by: string,
  counted: number,
  start: string,
  day: Day
): number {
  const need = target - counted;
  const last = namedStart(by, day);
  return need > 0 && start <= last
    ? Math.ceil(need / (index(last) - index(start) + 1))
    : 0;
}

export interface Choice {
  month: string;
  choice: string;
  target?: number;
  by?: string;
  model?: boolean;
} // model: the answer came from a draft that a member made live.
// plans: what each budget model gave the head from its month (models.ts,
// version 20), with the oldest first.
// stopAt: the first month that the head does not have (version 21). Its months
// end before it, and later entries count in a different place.
export interface Plan {
  from: string;
  amount?: number;
  every?: number;
  target?: number;
  by?: string;
  paused?: boolean;
}
export interface HeadDef {
  kind: string;
  amount?: number;
  every?: number;
  target?: number;
  by?: string;
  from: string;
  refill?: boolean;
  choices?: Choice[];
  plans?: Plan[];
  stopAt?: string;
}
/**
 * Read a target's answer.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The answer.
 * @throws Malformed if a field is missing or has an incorrect type.
 */
function readChoice(v: unknown, what = 'choice'): Choice {
  const r = readers.rec(v, what);
  const c: Choice = {
    month: readers.str(r.month, `${what}.month`),
    choice: readers.str(r.choice, `${what}.choice`),
  };
  const target = readers.opt(readers.num)(r.target, `${what}.target`);
  const by = readers.opt(readers.str)(r.by, `${what}.by`);
  const model = readers.opt(readers.bool)(r.model, `${what}.model`);
  if (target !== undefined) c.target = target;
  if (by !== undefined) c.by = by;
  if (model !== undefined) c.model = model;
  return c;
}

/**
 * Read what a budget model gave a head from its month.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The plan.
 * @throws Malformed if a field is missing or has an incorrect type.
 */
function readPlan(v: unknown, what = 'plan'): Plan {
  const r = readers.rec(v, what);
  const num = readers.opt(readers.num);
  const p: Plan = {from: readers.str(r.from, `${what}.from`)};
  const amount = num(r.amount, `${what}.amount`);
  const every = num(r.every, `${what}.every`);
  const target = num(r.target, `${what}.target`);
  const by = readers.opt(readers.str)(r.by, `${what}.by`);
  const paused = readers.opt(readers.bool)(r.paused, `${what}.paused`);
  if (amount !== undefined) p.amount = amount;
  if (every !== undefined) p.every = every;
  if (target !== undefined) p.target = target;
  if (by !== undefined) p.by = by;
  if (paused !== undefined) p.paused = paused;
  return p;
}

/**
 * Read the fields of a budget head as the data for the calculation of its
 * months.
 *
 * @param h - The fields of the head, with its plans from each model.
 * @param stopAt - The first month that the head does not have, if it stopped.
 * @returns The definition of the head.
 * @throws Malformed if a field is missing or has an incorrect type.
 */
export function readHeadDef(
  h: Record<string, unknown>,
  stopAt?: string
): HeadDef {
  const num = readers.opt(readers.num);
  const d: HeadDef = {
    kind: readers.str(h.kind, 'kind'),
    from: readers.str(h.from, 'from'),
  };
  const amount = num(h.amount, 'amount');
  const every = num(h.every, 'every');
  const target = num(h.target, 'target');
  const by = readers.opt(readers.str)(h.by, 'by');
  const refill = readers.opt(readers.bool)(h.refill, 'refill');
  if (amount !== undefined) d.amount = amount;
  if (every !== undefined) d.every = every;
  if (target !== undefined) d.target = target;
  if (by !== undefined) d.by = by;
  if (refill !== undefined) d.refill = refill;
  if (h.choices !== undefined)
    d.choices = readers.listOf(h.choices, readChoice, 'choices');
  if (h.plans !== undefined)
    d.plans = readers.listOf(h.plans, readPlan, 'plans');
  if (stopAt !== undefined) d.stopAt = stopAt;
  return d;
}

// What an entry adds to a head, on its date:
// - A move in or out, a spend (below zero) or a refund.
// - For a Home head, the share of a month (version 9). Its date is the first
//   day of the month of the household. Also a copy of what you gave or got
//   back.
// - What a head that stopped carried into it (version 21). Its date is the
//   first day of the month in which the head stopped.
export interface Flow {
  date: string;
  type: string;
  n: number;
  main?: number;
} // main: the amount of a share in your main currency
export interface Month {
  start: string;
  name: string;
  carried: number;
  given: number;
  movedIn: number;
  movedOut: number;
  spent: number;
  refunded: number;
  left: number;
  // left: what is in the head at its end. put: all the money that went in until
  // then.
  put: number;
  // For a target: saving, reached (stopped until something is spent), stopped
  // permanently, or waiting for a choice. A month that did not start is ahead.
  state: 'saving' | 'reached' | 'stopped' | 'waiting' | 'ahead';
  // For a target, as its choices left it: the amount, and its month as
  // "YYYY-MM".
  target?: number;
  by?: string;
  // ask is the question that a target waits for, and need is what it needs
  // then. again: an earlier answer no longer fits the question of the month
  // (`FITS`).
  ask?: 'reached' | 'short';
  again?: boolean;
  need?: number;
  // For a Home head: what you gave that month, minus what came back.
  handed?: number;
  // Version 21. mergedIn: what a head that stopped carried into this head.
  // paused: the head is paused, thus it got nothing.
  mergedIn?: number;
  paused?: boolean;
  // For a Home head in a different currency: its share in your main currency
  // (answer 19b).
  givenMain?: number;
}

const FITS: Record<string, string[]> = {
  reached: ['pause', 'raise', 'stop'],
  short: ['rest', 'more_time', 'stop'],
};

/**
 * Calculate the months of a budget head, with the oldest first.
 *
 * The months go from its first month to the month of today, and then to the
 * latest entry with a date in the future. An entry with a date before the first
 * month counts in that month. A month gets its money when it starts, or
 * immediately with `ahead` (the "went over" of the Log). A target that is
 * reached, or that is short after its month, waits for an answer for that
 * month. Until then, it gets nothing.
 *
 * @param h - The definition of the head.
 * @param flows - What each entry adds to the head.
 * @param day - The month's day.
 * @param today - The day today.
 * @param ahead - True to give each month its money immediately.
 * @param until - The last month of a projection (step 5, part 3). The code
 *   calculates the months until it. After the month of today, a monthly head
 *   spends what it gets (14a).
 * @returns The months.
 */
export function headMonths(
  h: HeadDef,
  flows: Flow[],
  day: Day,
  today: string,
  ahead = false,
  until?: string
): Month[] {
  const first = monthStart(h.from, day);
  const now = monthStart(today, day);
  /**
   * Find the month in which an entry counts.
   *
   * @param date - The date of the entry.
   * @returns The start of the month.
   */
  const at = (date: string) => flowMonth(date, first, day);
  let last = now < first ? first : now;
  if (until && until > last) [last, ahead] = [until, true];
  else if (until) ahead = true;
  // The code calculates the month of each flow only one time (review C.4.1).
  const byMonth = new Map<string, Flow[]>();
  for (const f of flows) {
    const k = at(f.date);
    if (h.stopAt && k >= h.stopAt) continue; // counted where it went (3a, PR 2)
    if (k > last) last = k;
    const list = byMonth.get(k);
    if (list) list.push(f);
    else byMonth.set(k, [f]);
  }
  const choices = h.choices ?? [];
  const used = new Set<number>();
  let [target, by] = [h.target ?? 0, (h.by ?? '').slice(0, 7)];
  let [paused, stopped, waiting] = [false, false, false];
  const months: Month[] = [];
  for (
    let start = first;
    start <= last && !(h.stopAt && start >= h.stopAt);
    start = nextStart(start, day)
  ) {
    const prev = months.at(-1);
    const carried = prev?.left ?? 0;
    const m: Month = {
      start,
      name: monthName(start, day),
      carried,
      given: 0,
      movedIn: 0,
      movedOut: 0,
      spent: 0,
      refunded: 0,
      left: 0,
      put: prev?.put ?? 0,
      state: 'saving',
    };
    let shared = 0;
    for (const f of byMonth.get(start) ?? []) {
      if (f.type === 'share') {
        shared += f.n;
        if (f.main !== undefined) m.givenMain = (m.givenMain ?? 0) + f.main;
      } else if (f.type === 'moved') m.handed = (m.handed ?? 0) - f.n;
      else if (f.type === 'carry')
        [m.carried, m.mergedIn, m.put] = [
          m.carried + f.n,
          (m.mergedIn ?? 0) + f.n,
          m.put + f.n,
        ];
      else if (f.type === 'move') {
        if (f.n > 0) m.movedIn += f.n;
        else m.movedOut -= f.n;
      } else if (f.type === 'spend') m.spent -= f.n;
      else m.refunded += f.n;
    }
    const plan = h.plans?.findLast(p => p.from <= start);
    if (plan?.from === start && h.kind === 'target')
      [target, by] = [plan.target ?? target, plan.by?.slice(0, 7) || by];
    if (waiting && choices.some(c => c.model && c.month === start))
      waiting = false; // an answer from the month of a model (1b, round 2)
    if (start > now && !ahead) m.state = 'ahead';
    // Your share of the heads of the household, as your device wrote it.
    else if (h.kind === HOME_KIND) m.given = shared;
    else if (plan?.paused) m.paused = true; // nothing new until it resumes (7a)
    else if (h.kind !== 'target')
      m.given =
        fixedMonth(h.kind, plan?.amount ?? h.amount!, plan?.every || h.every) ??
        0;
    else if (stopped || waiting) m.state = stopped ? 'stopped' : 'waiting';
    else {
      /**
       * Calculate what the target still needs.
       *
       * @returns The target minus what counts toward it.
       */
      const need = () => target - (h.refill ? m.carried : m.put);
      /**
       * Find the start of the "by" month.
       *
       * @returns The start.
       */
      const lastStart = () => namedStart(by, day);
      /**
       * Calculate what this month saves for the target.
       *
       * @returns The amount.
       */
      const save = () =>
        targetMonth(target, by, h.refill ? m.carried : m.put, start, day);
      const ask =
        need() <= 0
          ? paused
            ? null
            : 'reached'
          : start > lastStart()
            ? 'short'
            : null;
      let i = -1;
      if (ask)
        for (let j = choices.length - 1; j >= 0 && i < 0; j--)
          if (
            choices[j].month === start &&
            FITS[ask].includes(choices[j].choice)
          )
            i = j;
      const c = choices[i];
      if (ask && !c)
        [waiting, m.state, m.ask, m.again, m.need] = [
          true,
          'waiting',
          ask,
          choices.some((choice, j) => !used.has(j)),
          need(),
        ];
      else if (need() <= 0 && !c) m.state = 'reached';
      else if (!c) m.given = save();
      else {
        used.add(i);
        if (c.choice === 'pause') [paused, m.state] = [true, 'reached'];
        else if (c.choice === 'stop') [stopped, m.state] = [true, 'stopped'];
        else if (c.choice === 'rest') [paused, m.given] = [true, need()];
        else {
          [target, by, paused] = [
            c.target ?? target,
            c.by?.slice(0, 7) ?? by,
            false,
          ];
          m.given = save();
        }
      }
    }
    if (h.kind === 'target') [m.target, m.by] = [target, by];
    // The projection assumes that the head spends it (14a).
    if (until && start > now && h.kind === 'monthly') m.spent += m.given;
    m.put += got(m);
    m.left = m.carried + got(m) - m.spent + m.refunded - (m.handed ?? 0);
    months.push(m);
  }
  return months;
}

// Expected income (build.md, Income) is the check of your own books, month by
// month. It goes from the month in which it is set to the month of today.
// Each amount is in the main currency. A head in a different currency counts
// the money of its month at the rate that its two amounts give.
export interface IncomeHead {
  currency: string;
  kind: string;
  amount?: number;
  target?: number;
  amount_main?: number;
  months: Month[];
}
export interface IncomeMonth {
  start: string;
  name: string;
  expected: number;
  given: number;
  cameIn: number;
  days: string[];
}

/**
 * Calculate the expected income check, month by month.
 *
 * Moves and income each count in the month of their date.
 *
 * @param expected - The expected income, from each month.
 * @param main - The main currency.
 * @param heads - The budget heads, with their months.
 * @param moves - The moves to or from the money that is not given to a budget
 *   head yet, in the main currency. A move into a head is above zero.
 * @param came - The income, in the main currency.
 * @param day - The month's day.
 * @param today - The day today.
 * @returns The months, or an empty list if there is no expected income.
 */
export function incomeMonths(
  expected: Array<{from: string; amount: number}>,
  main: string,
  heads: IncomeHead[],
  moves: Array<{date: string; n: number}>,
  came: Array<{date: string; n: number}>,
  day: Day,
  today: string
): IncomeMonth[] {
  const out: IncomeMonth[] = [];
  if (!expected.length) return out;
  const now = monthStart(today, day);
  for (
    let start = expected[0].from;
    start <= now;
    start = nextStart(start, day)
  ) {
    const end = nextStart(start, day);
    /**
     * Tell if an item has a date in this month.
     *
     * @param x - The item.
     * @returns True if its date is in this month.
     */
    const inMonth = (x: {date: string}) => x.date >= start && x.date < end;
    let given = moves.filter(inMonth).reduce((s, x) => s + x.n, 0);
    for (const h of heads) {
      const m = h.months.find(x => x.start === start);
      if (!m) continue;
      if (h.currency === main) given += m.given;
      else if (m.givenMain !== undefined) given += m.givenMain;
      else given += headInMain(h, m.given);
    }
    const ins = came.filter(inMonth);
    out.push({
      start,
      name: monthName(start, day),
      expected: expected.findLast(x => x.from <= start)!.amount,
      given,
      cameIn: ins.reduce((s, x) => s + x.n, 0),
      days: [...new Set(ins.map(x => x.date))].toSorted(),
    });
  }
  return out;
}
