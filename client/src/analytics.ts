// Analytics (step 6, part 1): ranges of budget months and the sums the views show, from the months the engine works out.
import { addMonths, monthIndex } from "./months.ts";

// A range: a preset, or "YYYY-MM..YYYY-MM" picked (round 2: 2b, 7a). Presets move on with time.
export const PRESETS: [key: string, label: string][] = [["12", "Last 12 months"], ["year", "This year"], ["lastyear", "Last year"], ["6", "Last 6 months"]];
export const RANGE_MAX = 120; // months a picked range may cover

export function resolveRange(range: string | null | undefined, now: string): { key: string; from: string; to: string } {
  const y = now.slice(0, 4);
  const picked = /^(\d{4}-\d{2})\.\.(\d{4}-\d{2})$/.exec(range ?? "");
  if (picked && picked[1] <= picked[2] && monthIndex(picked[2]) - monthIndex(picked[1]) < RANGE_MAX) return { key: range!, from: picked[1], to: picked[2] };
  if (range === "6") return { key: "6", from: addMonths(now, -5), to: now };
  if (range === "year") return { key: "year", from: `${y}-01`, to: now };
  if (range === "lastyear") return { key: "lastyear", from: `${+y - 1}-01`, to: `${+y - 1}-12` };
  return { key: "12", from: addMonths(now, -11), to: now };
}

export function monthsIn(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

// What a head's month counts here: got is what the month gave and moves (1a, PR 1), never what was carried (3a, round
// 2); spent is spends less refunds (2a), and for your share of Home, what you handed over (3a).
export interface Cell { given: number; got: number; spent: number; left: number; carried: number; paused: boolean; waiting: boolean; planned: number | null }
export interface MainCell { got: number | null; spent: number; missing: number } // got null: the head has no main-currency amount

export const MONTHLY = ["monthly", "home"];
export const isMonthly = (kind: string): boolean => MONTHLY.includes(kind);

// Each month's totals for the heads given, in one currency or the main one: spent and got over all, and over or under
// for monthly heads only (4a). Missing: entries (and heads) left out of a main-currency sum (7a).
export interface Row { kind: string; cells: (Cell | null)[]; main?: (MainCell | null)[] }
export interface Totals { got: number; spent: number; monthlyGot: number; monthlySpent: number; under: number; missing: number }

export function totals(rows: Row[], months: number, inMain: boolean): Totals[] {
  const out: Totals[] = Array.from({ length: months }, () => ({ got: 0, spent: 0, monthlyGot: 0, monthlySpent: 0, under: 0, missing: 0 }));
  for (const r of rows) {
    for (let i = 0; i < months; i++) {
      const c = r.cells[i];
      if (!c) continue;
      const t = out[i]!;
      let got: number, spent: number;
      if (inMain) {
        const m = r.main?.[i];
        if (!m) continue;
        t.missing += m.missing;
        if (m.got === null) { t.missing += 1; continue; }
        [got, spent] = [m.got, m.spent];
      } else [got, spent] = [c.got, c.spent];
      t.got += got;
      t.spent += spent;
      if (isMonthly(r.kind)) [t.monthlyGot, t.monthlySpent] = [t.monthlyGot + got, t.monthlySpent + spent];
    }
  }
  for (const t of out) t.under = t.monthlyGot - t.monthlySpent;
  return out;
}

// A long-term head over the range (4a, PR 1): what it got, spent and holds at the end, and how far behind its plan it
// fell in months it was paused or waited on a target's answer.
export function longTerm(cells: (Cell | null)[]): { got: number; spent: number; left: number | null; behind: number; waiting: boolean } {
  let [got, spent, behind, waiting, left] = [0, 0, 0, false, null as number | null];
  for (const c of cells) {
    if (!c) continue;
    got += c.got;
    spent += c.spent;
    left = c.left;
    if (c.waiting) waiting = true;
    if (c.planned !== null && c.planned > c.given) behind += c.planned - c.given;
  }
  return { got, spent, left, behind, waiting };
}

// The calendar years a range's months fall in, for over and under by year.
export const yearsOf = (months: string[]): string[] => [...new Set(months.map((m) => m.slice(0, 4)))];
