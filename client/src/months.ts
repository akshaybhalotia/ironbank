// A workspace's months (build.md, Months): each starts on its day, or on a shorter month's last day, and runs to the day
// before the next one starts.
import {addPeriod} from './loan.ts';
import {HOME_KIND} from './limits.ts';
import * as readers from './check.ts';

// Today on this device, as an ISO day.
export const localDay = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const startIn = (iso: string, n: number, day: number) =>
  addPeriod(`${iso.slice(0, 7)}-01`, n, 'm', day);

// The month's day (step 5, part 4; version 23): one day, or a schedule: the day from a month on, or the last working day
// (Monday to Friday) of the month before (16a; 3a in round 2), and months started early (16a). Months are keyed "YYYY-MM"
// by name; a month's start is its first day.
export type DaySet = {from: string; day?: number; rule?: 'last_working'};

/**
 * Read a month's day from a month on.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The day set.
 * @throws Malformed if a field is of the wrong type.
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
 * @returns The month and the day it started on.
 * @throws Malformed if a field is missing or of the wrong type.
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

const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const dayBefore = (iso: string) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
// The last Monday-to-Friday of month `ym`.
export function lastWorking(ym: string): string {
  let d = monthEnd(ym);
  while (weekday(d) === 0 || weekday(d) === 6) d = dayBefore(d);
  return d;
}
// Where month `ym` starts with one setting, not counting early starts: a day from the 16th starts the month it's named after
// in the month before (build.md, Months).
const startWith = (ym: string, d: number | 'last_working') =>
  d === 'last_working'
    ? lastWorking(addMonths(ym, -1))
    : startIn(`${ym}-01`, d <= 15 ? 0 : -1, d);
// The setting month `ym` has: the latest that's from it or before.
export const settingAt = (ym: string, s: Schedule): number | 'last_working' => {
  const x = s.days.findLast(y => y.from <= ym);
  return x ? (x.rule ?? x.day!) : s.base;
};
// Where month `ym` starts as planned, not started early.
export const plannedStart = (ym: string, d: Day): string =>
  startWith(ym, typeof d === 'number' ? d : settingAt(ym, d));
// The first day of the month named `ym` ("YYYY-MM"): where a target "by" that month ends.
export const namedStart = (ym: string, d: Day): string =>
  (typeof d === 'number' ? undefined : d.early.find(e => e.month === ym)?.on) ??
  plannedStart(ym, d);

// A schedule's answers, kept per schedule object: working them out walks several months each time (review C.4.2).
const memo = new WeakMap<Schedule, Map<string, string>>();
const kept = (day: Schedule, key: string, work: () => string): string => {
  let m = memo.get(day);
  if (!m) memo.set(day, (m = new Map()));
  let v = m.get(key);
  if (v === undefined) m.set(key, (v = work()));
  return v;
};

// The first day of the month that holds `iso`.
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

// A month's name, as "YYYY-MM": from the 1st to the 15th, the month it starts in; from the 16th, the month it ends in. With a
// schedule, the month whose start it is (or that holds it).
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

// The first day of the month after the one starting on `start`.
export const nextStart = (start: string, day: Day): string =>
  typeof day === 'number'
    ? startIn(start, 1, day)
    : namedStart(addMonths(monthName(start, day), 1), day);

/**
 * The whole days from one ISO date to another.
 * @param a - The earlier date.
 * @param b - The later date.
 * @returns The days between them.
 */
const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

// Where `iso` falls in its month, and how many days the month has: "Day 16 of 31".
export function dayOf(iso: string, day: Day): {n: number; of: number} {
  const start = monthStart(iso, day);
  return {
    n: daysBetween(start, iso) + 1,
    of: daysBetween(start, nextStart(start, day)),
  };
}

// A workspace's day as its record has it: month_day, then days and early (version 23). None set: the 1st.
export function monthDays(
  w: {month_day?: unknown; days?: unknown; early?: unknown} | undefined
): Day {
  const base = readers.opt(readers.num)(w?.month_day) ?? 1;
  const days = readers.listOf(w?.days ?? [], readDaySet, 'days');
  const early = readers.listOf(w?.early ?? [], readEarly, 'early');
  return days.length || early.length ? {base, days, early} : base;
}

// What's wrong with a schedule, if anything: each month must start after the one before, and an early start comes up to 7
// days before its month's planned start (16a). Checked over the months around each change.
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

// Month arithmetic on "YYYY-MM" (or a day in it), written once (review C.2.4).
export const monthIndex = (ym: string): number =>
  +ym.slice(0, 4) * 12 + +ym.slice(5, 7) - 1;
const index = monthIndex;
export const addMonths = (ym: string, n: number): string => {
  const i = monthIndex(ym) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
};
// The month's last day: where a target's "by" falls.
export const monthEnd = (ym: string): string =>
  `${ym.slice(0, 7)}-${String(new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).getDate()).padStart(2, '0')}`;
// What a head's month got: given, and moved in less moved out.
export const got = (m: {
  given: number;
  movedIn: number;
  movedOut: number;
}): number => m.given + m.movedIn - m.movedOut;
// An entry's amount in the main currency: its own when its currency is the main one, else what it says it is there (0:
// none). Your income check and Home's read entries through this one (review C.3.1).
export const inMain = (
  currency: unknown,
  main: unknown,
  amount: number,
  amountMain: unknown
): number =>
  currency === main ? amount : (readers.opt(readers.num)(amountMain) ?? 0);
// A head's amount in the main currency, at the rate its two amounts give: 0 when it has none.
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

// A target as an answer leaves it: a raise's amount, a new month's last day (review C.3.6: one fold, for the rule and
// the question). targetNow: as all its answers so far leave it, what the rule checks the next answer against.
export type TargetNow = {target: number; by: string};
export const afterChoice = (
  x: TargetNow,
  c: {target?: unknown; by?: unknown}
): TargetNow => ({
  target: readers.opt(readers.num)(c.target) ?? x.target,
  by: readers.opt(readers.str)(c.by) ?? x.by,
});
export const targetNow = (h: {
  target?: unknown;
  by?: unknown;
  choices?: unknown;
}): TargetNow =>
  readers.listOf(h.choices ?? [], readers.rec, 'choices').reduce(afterChoice, {
    target: readers.num(h.target),
    by: readers.str(h.by),
  });

// The month an entry counts in, for a head whose first month starts `first`: its own, or the first if it's dated before.
export const flowMonth = (date: string, first: string, day: Day): string =>
  date < first ? first : monthStart(date, day);

// What a monthly, yearly or every-few-years head gets each month. The one place it's worked out (review C.1.4).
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

// A target's month starting `start`: what's still to save (the target less `counted`: what was put in before, or with
// refill what was left) over the months to its "by" month, this one included; nothing once that month has passed.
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
} // model: given in a draft made live
// plans: what each budget model gave it from its month (models.ts; version 20), oldest first.
// stopAt: the first month it no longer has (version 21): its months end before it, and later entries count elsewhere.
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
 * @throws Malformed if a field is missing or of the wrong type.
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
 * @throws Malformed if a field is missing or of the wrong type.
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
 * Read a budget head's fields as what its months are worked out from.
 *
 * @param h - The head's fields, with its plans from each model.
 * @param stopAt - The first month it no longer has, if it stopped.
 * @returns The head's definition.
 * @throws Malformed if a field is missing or of the wrong type.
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

// What an entry adds to a head, on its date: a move in or out, a spend (below zero) or a refund; for a Home head, a month's
// share (version 9; its date is the household's month's first day) and a copy of what you handed over or got back; or
// what a head that stopped carried into it (version 21; dated the first day of the month it stopped).
export interface Flow {
  date: string;
  type: string;
  n: number;
  main?: number;
} // main: a share's amount in your main currency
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
  put: number; // what's in the head at its end, and all that's been put in by then
  // A target's: saving, reached (stopped until something's spent), stopped for good, or waiting for a choice. A month not started is ahead.
  state: 'saving' | 'reached' | 'stopped' | 'waiting' | 'ahead';
  target?: number;
  by?: string; // a target's, as its choices left it: the amount, and its month as "YYYY-MM"
  ask?: 'reached' | 'short';
  again?: boolean;
  need?: number; // the question a target waits on, and what it needs then; again: an earlier answer no longer fits
  handed?: number; // a Home head's: what you handed over that month, less what came back
  mergedIn?: number;
  paused?: boolean; // version 21: carried in from a head that stopped; paused, so it got nothing
  givenMain?: number; // a Home head's in another currency: its share in your main currency (answer 19b)
}

const FITS: Record<string, string[]> = {
  reached: ['pause', 'raise', 'stop'],
  short: ['rest', 'more_time', 'stop'],
};

// A head's months, oldest first, from its first to today's, and on to the latest entry dated ahead. An entry dated before its
// first month counts in that month. A month gets its money when it starts, or at once with `ahead` (the Log's "went over").
// A target reached, or past its month short, waits for an answer given for that month; until then it gets nothing.
// until: a projection's last month (step 5, part 3): months to it are worked out, and after this one a monthly head spends
// what it gets (14a).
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
  const at = (date: string) => flowMonth(date, first, day);
  let last = now < first ? first : now;
  if (until && until > last) [last, ahead] = [until, true];
  else if (until) ahead = true;
  const byMonth = new Map<string, Flow[]>(); // each flow's month worked out once (review C.4.1)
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
      waiting = false; // an answer from a model's month (1b, round 2)
    if (start > now && !ahead) m.state = 'ahead';
    else if (h.kind === HOME_KIND) m.given = shared; // your share of the household's heads, as your device wrote it
    else if (plan?.paused) m.paused = true; // nothing new until resumed (7a)
    else if (h.kind !== 'target')
      m.given =
        fixedMonth(h.kind, plan?.amount ?? h.amount!, plan?.every || h.every) ??
        0;
    else if (stopped || waiting) m.state = stopped ? 'stopped' : 'waiting';
    else {
      const need = () => target - (h.refill ? m.carried : m.put);
      const lastStart = () => namedStart(by, day);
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
    if (until && start > now && h.kind === 'monthly') m.spent += m.given; // assumed spent (14a)
    m.put += got(m);
    m.left = m.carried + got(m) - m.spent + m.refunded - (m.handed ?? 0);
    months.push(m);
  }
  return months;
}

// Expected income (build.md, Income): your own books' check, month by month from the month it's set in to today's. Every
// amount is in the main currency: a head in another currency counts its month's money at the rate its two amounts give.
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

// moves: to or from what's not yet given to a budget head, in the main currency (into a head: above zero).
// came: income, in the main currency. Moves and income each count in the month their date falls in.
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
