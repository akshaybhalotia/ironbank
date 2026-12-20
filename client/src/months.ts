// A workspace's months (build.md, Months): each starts on its day, or on a shorter month's last day, and runs to the day
// before the next one starts.
import { addPeriod } from "./loan.ts";

// Today on this device, as an ISO day.
export const localDay = (d = new Date()): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const startIn = (iso: string, n: number, day: number) => addPeriod(`${iso.slice(0, 7)}-01`, n, "m", day);

// The first day of the month that holds `iso`.
export function monthStart(iso: string, day: number): string {
  const here = startIn(iso, 0, day);
  return iso >= here ? here : startIn(iso, -1, day);
}

// The first day of the month after the one starting on `start`.
export const nextStart = (start: string, day: number): string => startIn(start, 1, day);

// Where `iso` falls in its month, and how many days the month has: "Day 16 of 31".
export function dayOf(iso: string, day: number): { n: number; of: number } {
  const start = monthStart(iso, day);
  const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  return { n: days(start, iso) + 1, of: days(start, nextStart(start, day)) };
}

// A month's name, as "YYYY-MM": from the 1st to the 15th, the month it starts in; from the 16th, the month it ends in.
export const monthName = (start: string, day: number): string => (day <= 15 ? start : startIn(start, 1, 1)).slice(0, 7);

// The first day of the month named `ym` ("YYYY-MM"): where a target "by" that month ends.
export const namedStart = (ym: string, day: number): string => startIn(`${ym}-01`, day <= 15 ? 0 : -1, day);

const index = (start: string) => +start.slice(0, 4) * 12 + +start.slice(5, 7);

export interface Choice { month: string; choice: string; target?: number; by?: string }
export interface HeadDef { kind: string; amount?: number; every?: number; target?: number; by?: string; from: string; refill?: boolean; choices?: Choice[] }
// What an entry adds to a head, on its date: a move in or out, a spend (below zero) or a refund; for a Home head, a month's
// share (version 9; its date is the household's month's first day) and a copy of what you handed over or got back.
export interface Flow { date: string; type: string; n: number; main?: number } // main: a share's amount in your main currency
export interface Month {
  start: string; name: string; carried: number; given: number; movedIn: number; movedOut: number; spent: number; refunded: number;
  left: number; put: number; // what's in the head at its end, and all that's been put in by then
  // A target's: saving, reached (stopped until something's spent), stopped for good, or waiting for a choice. A month not started is ahead.
  state: "saving" | "reached" | "stopped" | "waiting" | "ahead";
  target?: number; by?: string; // a target's, as its choices left it: the amount, and its month as "YYYY-MM"
  ask?: "reached" | "short"; again?: boolean; need?: number; // the question a target waits on, and what it needs then; again: an earlier answer no longer fits
  handed?: number; // a Home head's: what you handed over that month, less what came back
  givenMain?: number; // a Home head's in another currency: its share in your main currency (answer 19b)
}

const FITS: Record<string, string[]> = { reached: ["pause", "raise", "stop"], short: ["rest", "more_time", "stop"] };

// A head's months, oldest first, from its first to today's, and on to the latest entry dated ahead. An entry dated before its
// first month counts in that month. A month gets its money when it starts, or at once with `ahead` (the Log's "went over").
// A target reached, or past its month short, waits for an answer given for that month; until then it gets nothing.
export function headMonths(h: HeadDef, flows: Flow[], day: number, today: string, ahead = false): Month[] {
  const first = monthStart(h.from, day);
  const now = monthStart(today, day);
  const at = (date: string) => (date < first ? first : monthStart(date, day));
  let last = now < first ? first : now;
  const byMonth = new Map<string, Flow[]>(); // each flow's month worked out once (review C.4.1)
  for (const f of flows) {
    const k = at(f.date);
    if (k > last) last = k;
    const list = byMonth.get(k);
    if (list) list.push(f);
    else byMonth.set(k, [f]);
  }
  const choices = h.choices ?? [];
  const used = new Set<number>();
  let [target, by] = [h.target ?? 0, (h.by ?? "").slice(0, 7)];
  let [paused, stopped, waiting] = [false, false, false];
  const months: Month[] = [];
  for (let start = first; start <= last; start = nextStart(start, day)) {
    const prev = months.at(-1);
    const carried = prev?.left ?? 0;
    const m: Month = { start, name: monthName(start, day), carried, given: 0, movedIn: 0, movedOut: 0, spent: 0, refunded: 0, left: 0, put: prev?.put ?? 0, state: "saving" };
    let shared = 0;
    for (const f of byMonth.get(start) ?? []) {
      if (f.type === "share") {
        shared += f.n;
        if (f.main !== undefined) m.givenMain = (m.givenMain ?? 0) + f.main;
      }
      else if (f.type === "moved") m.handed = (m.handed ?? 0) - f.n;
      else if (f.type === "move") f.n > 0 ? (m.movedIn += f.n) : (m.movedOut -= f.n);
      else if (f.type === "spend") m.spent -= f.n;
      else m.refunded += f.n;
    }
    if (start > now && !ahead) m.state = "ahead";
    else if (h.kind === "home") m.given = shared; // your share of the household's heads, as your device wrote it
    else if (h.kind === "monthly") m.given = h.amount!;
    else if (h.kind === "yearly") m.given = Math.round(h.amount! / 12);
    else if (h.kind === "years") m.given = Math.round(h.amount! / (12 * h.every!));
    else if (stopped || waiting) m.state = stopped ? "stopped" : "waiting";
    else {
      const need = () => target - (h.refill ? carried : m.put);
      const lastStart = () => namedStart(by, day);
      const save = () => (need() > 0 && start <= lastStart() ? Math.ceil(need() / (index(lastStart()) - index(start) + 1)) : 0);
      const ask = need() <= 0 ? (paused ? null : "reached") : start > lastStart() ? "short" : null;
      let i = -1;
      if (ask) for (let j = choices.length - 1; j >= 0 && i < 0; j--) if (choices[j].month === start && FITS[ask].includes(choices[j].choice)) i = j;
      const c = choices[i];
      if (ask && !c) [waiting, m.state, m.ask, m.again, m.need] = [true, "waiting", ask, choices.some((_, j) => !used.has(j)), need()];
      else if (need() <= 0 && !c) m.state = "reached";
      else if (!c) m.given = save();
      else {
        used.add(i);
        if (c.choice === "pause") [paused, m.state] = [true, "reached"];
        else if (c.choice === "stop") [stopped, m.state] = [true, "stopped"];
        else if (c.choice === "rest") [paused, m.given] = [true, need()];
        else {
          [target, by, paused] = [c.target ?? target, c.by?.slice(0, 7) ?? by, false];
          m.given = save();
        }
      }
    }
    if (h.kind === "target") [m.target, m.by] = [target, by];
    m.put += m.given + m.movedIn - m.movedOut;
    m.left = carried + m.given + m.movedIn - m.movedOut - m.spent + m.refunded - (m.handed ?? 0);
    months.push(m);
  }
  return months;
}

// Expected income (build.md, Income): your own books' check, month by month from the month it's set in to today's. Every
// amount is in the main currency: a head in another currency counts its month's money at the rate its two amounts give.
export interface IncomeHead { currency: string; kind: string; amount?: number; target?: number; amount_main?: number; months: Month[] }
export interface IncomeMonth { start: string; name: string; expected: number; given: number; cameIn: number; days: string[] }

// moves: to or from what's not yet given to a budget head, in the main currency (into a head: above zero).
// came: income, in the main currency. Moves and income each count in the month their date falls in.
export function incomeMonths(expected: { from: string; amount: number }[], main: string, heads: IncomeHead[], moves: { date: string; n: number }[],
  came: { date: string; n: number }[], day: number, today: string): IncomeMonth[] {
  const out: IncomeMonth[] = [];
  if (!expected.length) return out;
  const now = monthStart(today, day);
  for (let start = expected[0].from; start <= now; start = nextStart(start, day)) {
    const end = nextStart(start, day);
    const inMonth = (x: { date: string }) => x.date >= start && x.date < end;
    let given = moves.filter(inMonth).reduce((s, x) => s + x.n, 0);
    for (const h of heads) {
      const m = h.months.find((x) => x.start === start);
      if (!m) continue;
      if (h.currency === main) given += m.given;
      else if (m.givenMain !== undefined) given += m.givenMain;
      else if (h.amount_main) given += Math.round((m.given * h.amount_main) / ((h.kind === "target" ? h.target : h.amount) as number));
    }
    const ins = came.filter(inMonth);
    out.push({
      start, name: monthName(start, day), expected: expected.findLast((x) => x.from <= start)!.amount, given,
      cameIn: ins.reduce((s, x) => s + x.n, 0), days: [...new Set(ins.map((x) => x.date))].sort(),
    });
  }
  return out;
}
