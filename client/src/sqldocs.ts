// The SQL console's tables in words (step 6, part 4): what each table and column holds, a few of its values, as
// Metabase's data reference shows them, and examples to start from (12a). Pure.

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

// Each column's words, from the schema (review C.3.1).
export const columnAbout = (table: string, column: string): string =>
  specOf(table)?.columns.find(c => c.name === column)?.about ?? '';

// Up to three different values a column has, shortened, as a hint (Metabase's sample values).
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
