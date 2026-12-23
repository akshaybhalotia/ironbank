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

// --- step 6, part 2: tags and pivots ---------------------------------------------------------------------------------

// A pivot's rows, columns and figure (6a; round 2 4a; 13a): who recorded an entry, or whose account it came out of.
export const ROWS: [key: string, label: string][] = [["group", "Group"], ["head", "Budget head"], ["account", "Account"], ["recorded", "Who recorded it"], ["whose", "Whose account"], ["tag", "Tag"]];
export const COLS: [key: string, label: string][] = [["month", "Month"], ["quarter", "Quarter"], ["year", "Year"], ["none", "None"]];
export const FIGURES: [key: string, label: string][] = [["spent", "Spent"], ["got", "Got"], ["left", "Left"], ["over", "Over or under"], ["count", "How many"], ["in", "Came in"], ["moved", "Moved"]];
export const BUDGET_FIGURES = ["got", "left", "over"]; // a head's, so blank for other rows (7b)
export const pick = (list: [string, string][], key: unknown): string => (list.some(([k]) => k === key) ? (key as string) : list[0][0]);

// A tag as typed (1a): lower case, spaces as hyphens, other marks dropped, at most TAG_MAX characters; "" if none's left.
export function normTag(s: string, max = 50): string {
  const t = s.normalize("NFC").toLowerCase().replace(/[\s_]+/g, "-").replace(/[^\p{Ll}\p{Lo}\p{Lm}\p{M}\p{N}-]/gu, "").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return [...t].slice(0, max).join("").replace(/-$/, "");
}
// Typed tags, split on commas, semicolons or spaces after a "#": each normalised, once, in order (an import's column too).
export const splitTags = (s: string): string[] => [...new Set(s.split(/[;,]|\s+#|^#/).map((x) => normTag(x)).filter(Boolean))];

// The column a budget month falls in.
export const colOf = (month: string, cols: string): string =>
  cols === "month" ? month : cols === "quarter" ? `${month.slice(0, 4)}-Q${Math.floor((+month.slice(5, 7) - 1) / 3) + 1}` : cols === "year" ? month.slice(0, 4) : "all";

// One thing a pivot counts: under each of its rows (an entry with two tags, both), in one column and currency. src and
// month: for "left", what a head holds at the end of each column (the latest month's), summed over heads.
export interface Fact { rows: string[]; col: string; currency: string; n: number; src?: string; month?: string }
export interface PivotRow { key: string; cells: (number | null)[]; total: number | null }
export interface PivotTable { currency: string; rows: PivotRow[]; foot: { cells: (number | null)[]; total: number | null } }

// Facts into a table per currency. Each fact counts once in each of its rows, once in its column's foot, and once in the
// totals, however many rows it's under (6a: two tags, the total once).
export function pivotTables(facts: Fact[], cols: string[], last = false): PivotTable[] {
  const at = new Map(cols.map((c, i) => [c, i]));
  const by = new Map<string, Fact[]>(); // grouped once, by currency, row and column: no rescans (review C.4.11)
  for (const x of facts) if (at.has(x.col)) (by.get(x.currency) ?? by.set(x.currency, []).get(x.currency)!).push(x);
  const byCol = (xs: Fact[]) => {
    const m = new Map<string, Fact[]>();
    for (const x of xs) (m.get(x.col) ?? m.set(x.col, []).get(x.col)!).push(x);
    return m;
  };
  return [...by].map(([currency, list]) => {
    const sum = (xs: Fact[]): number | null => {
      if (!xs.length) return null;
      if (!last) return xs.reduce((t, x) => t + x.n, 0);
      const latest = new Map<string, Fact>(); // each head's latest month
      for (const x of xs) if (!latest.has(x.src!) || latest.get(x.src!)!.month! < x.month!) latest.set(x.src!, x);
      return [...latest.values()].reduce((t, x) => t + x.n, 0);
    };
    const byRow = new Map<string, Fact[]>();
    for (const x of list) for (const key of new Set(x.rows)) (byRow.get(key) ?? byRow.set(key, []).get(key)!).push(x);
    const rows = [...byRow].map(([key, mine]): PivotRow => {
      const cells = byCol(mine);
      return { key, cells: cols.map((c) => sum(cells.get(c) ?? [])), total: sum(mine) };
    });
    const foot = byCol(list);
    return { currency, rows, foot: { cells: cols.map((c) => sum(foot.get(c) ?? [])), total: sum(list) } };
  });
}
