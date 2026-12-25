// Analytics (step 6, part 1): the ranges of budget months, and the sums that
// the views show. The sums come from the months that the engine calculates.
import {addMonths, monthIndex} from './months.ts';
import * as readers from './check.ts';

// A range is a preset, or a "YYYY-MM..YYYY-MM" that a person selects (round 2:
// 2b, 7a). The presets move with time.
export const PRESETS: Array<[key: string, label: string]> = [
  ['12', 'Last 12 months'],
  ['year', 'This year'],
  ['lastyear', 'Last year'],
  ['6', 'Last 6 months'],
];
export const RANGE_MAX = 120; // the months that a selected range can cover

/**
 * Find the first and the last month of a range.
 *
 * @param range - The key of a preset, or "YYYY-MM..YYYY-MM". If it is not
 *   valid, the range is the last 12 months.
 * @param now - The month now, as "YYYY-MM".
 * @returns The key, the first month and the last month.
 */
export function resolveRange(
  range: string | null | undefined,
  now: string
): {key: string; from: string; to: string} {
  const y = now.slice(0, 4);
  const picked = /^(\d{4}-\d{2})\.\.(\d{4}-\d{2})$/.exec(range ?? '');
  if (
    picked &&
    picked[1] <= picked[2] &&
    monthIndex(picked[2]) - monthIndex(picked[1]) < RANGE_MAX
  )
    return {key: range!, from: picked[1], to: picked[2]};
  if (range === '6') return {key: '6', from: addMonths(now, -5), to: now};
  if (range === 'year') return {key: 'year', from: `${y}-01`, to: now};
  if (range === 'lastyear')
    return {key: 'lastyear', from: `${+y - 1}-01`, to: `${+y - 1}-12`};
  return {key: '12', from: addMonths(now, -11), to: now};
}

/**
 * List the months from one month to a different month, both included.
 *
 * @param from - The first month, as "YYYY-MM".
 * @param to - The last month, as "YYYY-MM".
 * @returns The months, with the oldest first.
 */
export function monthsIn(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

// What the month of a budget head counts here:
// - got is what the month gave, and the moves (1a, PR 1). It is never what the
//   head carried (3a, round 2).
// - spent is the spends minus the refunds (2a). For your share of Home, it is
//   what you gave (3a).
export interface Cell {
  given: number;
  got: number;
  spent: number;
  left: number;
  carried: number;
  paused: boolean;
  waiting: boolean;
  planned: number | null;
}
export interface MainCell {
  got: number | null;
  spent: number;
  missing: number;
} // got is null if the head has no amount in the main currency

export const MONTHLY = ['monthly', 'home'];
/**
 * Tell if a kind of budget head counts as monthly.
 *
 * @param kind - The kind.
 * @returns True for monthly heads and for Home.
 */
export const isMonthly = (kind: string): boolean => MONTHLY.includes(kind);

// The totals of each month for the given heads, in one currency or in the main
// currency. spent and got are for all heads. Over or under is for monthly heads
// only (4a). missing counts the entries (and heads) that a sum in the main
// currency does not include (7a).
export interface Row {
  kind: string;
  cells: Array<Cell | null>;
  main?: Array<MainCell | null>;
}
export interface Totals {
  got: number;
  spent: number;
  monthlyGot: number;
  monthlySpent: number;
  under: number;
  missing: number;
}

/**
 * Calculate the totals of each month for the given heads.
 *
 * @param rows - The rows of the heads.
 * @param months - The number of months.
 * @param inMain - True for the totals in the main currency.
 * @returns The totals, one for each month.
 */
export function totals(rows: Row[], months: number, inMain: boolean): Totals[] {
  const out: Totals[] = Array.from({length: months}, () => ({
    got: 0,
    spent: 0,
    monthlyGot: 0,
    monthlySpent: 0,
    under: 0,
    missing: 0,
  }));
  for (const r of rows) {
    for (let i = 0; i < months; i++) {
      const c = r.cells[i];
      if (!c) continue;
      const t = out[i];
      let got: number, spent: number;
      if (inMain) {
        const m = r.main?.[i];
        if (!m) continue;
        t.missing += m.missing;
        if (m.got === null) {
          t.missing += 1;
          continue;
        }
        [got, spent] = [m.got, m.spent];
      } else [got, spent] = [c.got, c.spent];
      t.got += got;
      t.spent += spent;
      if (isMonthly(r.kind))
        [t.monthlyGot, t.monthlySpent] = [
          t.monthlyGot + got,
          t.monthlySpent + spent,
        ];
    }
  }
  for (const t of out) t.under = t.monthlyGot - t.monthlySpent;
  return out;
}

/**
 * Calculate the values of a long-term budget head over the range (4a, PR 1).
 *
 * @param cells - The months of the head in the range.
 * @returns What the head got, what it spent, and what it holds at the end. Also
 *   how far behind its plan it went in months when it was paused, or when it
 *   waited for the answer of a target. Also if it waits now. What it holds
 *   at the end is null if no month has data.
 */
export function longTerm(cells: Array<Cell | null>): {
  got: number;
  spent: number;
  left: number | null;
  behind: number;
  waiting: boolean;
} {
  let [got, spent, behind, waiting, left] = [
    0,
    0,
    0,
    false,
    null as number | null,
  ];
  for (const c of cells) {
    if (!c) continue;
    got += c.got;
    spent += c.spent;
    left = c.left;
    if (c.waiting) waiting = true;
    if (c.planned !== null && c.planned > c.given)
      behind += c.planned - c.given;
  }
  return {got, spent, left, behind, waiting};
}

/**
 * List the calendar years of the months of a range, for over and under by year.
 *
 * @param months - The months, as "YYYY-MM".
 * @returns The years, in the order of the months.
 */
export const yearsOf = (months: string[]): string[] => [
  ...new Set(months.map(m => m.slice(0, 4))),
];

// --- Step 6, part 2: tags and pivots ---

// The rows, the columns and the figure of a pivot (6a, round 2 4a, 13a). A row
// can be the person who recorded an entry, or the owner of the account that the
// money came out of.
export const ROWS: Array<[key: string, label: string]> = [
  ['group', 'Group'],
  ['head', 'Budget head'],
  ['account', 'Account'],
  ['recorded', 'Who recorded it'],
  ['whose', 'Whose account'],
  ['tag', 'Tag'],
];
export const COLS: Array<[key: string, label: string]> = [
  ['month', 'Month'],
  ['quarter', 'Quarter'],
  ['year', 'Year'],
  ['none', 'None'],
];
export const FIGURES: Array<[key: string, label: string]> = [
  ['spent', 'Spent'],
  ['got', 'Got'],
  ['left', 'Left'],
  ['over', 'Over or under'],
  ['count', 'How many'],
  ['in', 'Came in'],
  ['moved', 'Moved'],
];
// These figures are for a budget head. Thus they are blank for other rows (7b).
export const BUDGET_FIGURES = ['got', 'left', 'over'];
/**
 * Get a key from a list of choices.
 *
 * @param list - The choices, as key and label.
 * @param key - The key to find.
 * @returns The key if the list has it, or the first key of the list.
 */
export const pick = (list: Array<[string, string]>, key: unknown): string =>
  list.some(([k]) => k === key) ? readers.str(key) : list[0][0];

/**
 * Find the column of a budget month.
 *
 * @param month - The month, as "YYYY-MM".
 * @param cols - The kind of column: month, quarter, year or none.
 * @returns The key of the column.
 */
export const colOf = (month: string, cols: string): string =>
  cols === 'month'
    ? month
    : cols === 'quarter'
      ? `${month.slice(0, 4)}-Q${Math.floor((+month.slice(5, 7) - 1) / 3) + 1}`
      : cols === 'year'
        ? month.slice(0, 4)
        : 'all';

// One item that a pivot counts. It counts under each of its rows (for an entry
// with two tags, under the two tags), in one column and currency. src and month
// are for "left". For "left", the pivot adds what each head holds at the end of
// each column (in the latest month).
export interface Fact {
  rows: string[];
  col: string;
  currency: string;
  n: number;
  src?: string;
  month?: string;
}
export interface PivotRow {
  key: string;
  cells: Array<number | null>;
  total: number | null;
}
export interface PivotTable {
  currency: string;
  rows: PivotRow[];
  foot: {cells: Array<number | null>; total: number | null};
}

/**
 * Put facts into a table for each currency.
 *
 * Each fact counts one time in each of its rows. It counts one time in the foot
 * of its column, and one time in the totals, for all its rows together. (6a: an
 * entry with two tags counts one time in the total.)
 *
 * @param facts - The facts.
 * @param cols - The keys of the columns, in order.
 * @param last - True for "left": add only the latest month of each head.
 * @returns The tables.
 */
export function pivotTables(
  facts: Fact[],
  cols: string[],
  last = false
): PivotTable[] {
  const at = new Map(cols.map((c, i) => [c, i]));
  // Put the facts into groups only one time, by currency, row and column. Thus
  // there is no second scan (review C.4.11).
  const by = new Map<string, Fact[]>();
  for (const x of facts)
    if (at.has(x.col))
      (by.get(x.currency) ?? by.set(x.currency, []).get(x.currency)!).push(x);
  /**
   * Put facts into groups by column.
   *
   * @param xs - The facts.
   * @returns The facts of each column.
   */
  const byCol = (xs: Fact[]) => {
    const m = new Map<string, Fact[]>();
    for (const x of xs) (m.get(x.col) ?? m.set(x.col, []).get(x.col)!).push(x);
    return m;
  };
  return [...by].map(([currency, list]) => {
    /**
     * Add the facts together.
     *
     * @param xs - The facts.
     * @returns The sum, or null if there are no facts.
     */
    const sum = (xs: Fact[]): number | null => {
      if (!xs.length) return null;
      if (!last) return xs.reduce((t, x) => t + x.n, 0);
      const latest = new Map<string, Fact>(); // the latest month of each head
      for (const x of xs)
        if (!latest.has(x.src!) || latest.get(x.src!)!.month! < x.month!)
          latest.set(x.src!, x);
      return [...latest.values()].reduce((t, x) => t + x.n, 0);
    };
    const byRow = new Map<string, Fact[]>();
    for (const x of list)
      for (const key of new Set(x.rows))
        (byRow.get(key) ?? byRow.set(key, []).get(key)!).push(x);
    const rows = [...byRow].map(([key, mine]): PivotRow => {
      const cells = byCol(mine);
      return {
        key,
        cells: cols.map(c => sum(cells.get(c) ?? [])),
        total: sum(mine),
      };
    });
    const foot = byCol(list);
    return {
      currency,
      rows,
      foot: {cells: cols.map(c => sum(foot.get(c) ?? [])), total: sum(list)},
    };
  });
}
