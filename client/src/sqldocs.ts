// The tables of the SQL console in words (step 6, part 4). This file has no
// side effects. It gives these items:
// - What each table and column holds, and some of its values, as the data
//   reference of Metabase shows them.
// - Examples to start from (12a).

import {specOf, type Cell, type Table} from './exports.ts';

export type ConsoleTable = {
  name: string;
  about: string;
  columns: Array<{
    name: string;
    type: string;
    about: string;
    samples: string[];
  }>;
};

/**
 * Get the words for a column, from the schema (review C.3.1).
 *
 * @param table - The name of the table.
 * @param column - The name of the column.
 * @returns The words, or an empty string if the schema has none.
 */
export const columnAbout = (table: string, column: string): string =>
  specOf(table)?.columns.find(c => c.name === column)?.about ?? '';

/**
 * Find some different values that a column has, as a hint.
 *
 * This is the same as the sample values of Metabase. A long value is cut.
 *
 * @param t - The table.
 * @param column - The name of the column.
 * @param n - The maximum number of values. The default is three.
 * @returns The values, shortened, with no empty values.
 */
export function samples(t: Table, column: string, n = 3): string[] {
  const i = t.columns.indexOf(column);
  const out: string[] = [];
  for (const r of t.rows) {
    const v: Cell = r[i];
    if (v === null || v === '') continue;
    let s = String(v);
    if (s.length > 24) s = `${s.slice(0, 12)}…`;
    if (!out.includes(s)) out.push(s);
    if (out.length === n) break;
  }
  return out;
}

export const EXAMPLES: Array<{name: string; sql: string}> = [
  {
    name: 'Spends by budget head this year',
    sql: "select head, currency, sum(amount) / 100.0 as spent\nfrom entries\nwhere kind = 'spend' and date >= strftime('%Y', 'now') || '-01-01'\ngroup by head, currency\norder by spent desc",
  },
  {
    name: 'The 20 biggest spends',
    sql: "select date, head, note, amount / 100.0 as amount, currency\nfrom entries\nwhere kind = 'spend'\norder by amount desc\nlimit 20",
  },
  {
    name: "Each month's spends",
    sql: "select substr(date, 1, 7) as month, currency, sum(amount) / 100.0 as spent\nfrom entries\nwhere kind = 'spend'\ngroup by month, currency\norder by month",
  },
];
