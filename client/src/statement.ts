// The functions that read the statement of a bank or the template of Tallybound
// (version 12). These functions have no side effects. The device reads the file
// and never keeps it (16a). An amount is a whole number of the smallest unit of
// the account, with a sign. Money in is above zero, and money out is below
// zero.

import {clip, NOTE_MAX} from './limits.ts';
import {splitTags} from './content.ts';
import {TAGS_MAX} from './content.ts';

export type Layout = 'two' | 'signed' | 'drcr';
export type DateFormat = 'dmy' | 'mdy' | 'ymd';
// Version 14: how amounts mark their decimals, "1,234.50" or "1.234,50".
export type Decimal = 'dot' | 'comma';
export type Columns = {
  amounts: Layout;
  names: Record<string, string>;
  date_format: DateFormat;
  decimal?: Decimal;
};
export type Table = {
  header: string[];
  rows: Array<{line: number; cells: string[]}>;
};
// tags: from a Tags column (version 24, 14a). cut: the number of tags after
// TAGS_MAX, which the row does not keep.
export type Row = {
  line: number;
  date: string;
  amount: number;
  note: string;
  kind?: string;
  head?: string;
  account?: string;
  tags?: string[];
  cut?: number;
};
// An entry that is already recorded, for duplicates and pairs. waiting: an
// imported spend or income that nobody changed after the import.
export type Known = {
  id: string;
  type: string;
  account: string;
  amount: number;
  date: string;
  waiting?: boolean;
};

export const MAX_ROWS = 5000; // 12a
export const TEMPLATE_KINDS = ['spend', 'refund', 'income', 'transfer'];

/**
 * Parse CSV text into cells, row by row.
 *
 * The parser reads quotes, doubled quotes, line breaks in quotes, CRLF and a
 * BOM. The separator is a comma, a semicolon or a tab: the one that the first
 * lines use most.
 *
 * @param text - The text.
 * @returns The cells of each row.
 */
export function parseCsv(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, '');
  const sample = t
    .split(/\r?\n/)
    .slice(0, 10)
    .join('\n')
    .replace(/"[^"]*"/g, '');
  const sep = [',', ';', '\t']
    .map(c => [c, sample.split(c).length] as const)
    .toSorted((a, b) => b[1] - a[1])[0][0];
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c === '"' && t[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (c === sep) {
      row.push(cell.trim());
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      row.push(cell.trim());
      out.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell.trim());
    out.push(row);
  }
  return out;
}

/**
 * Count the cells of a line that are not empty.
 *
 * @param r - The cells of the line.
 * @returns The count of non-empty cells.
 */
const filled = (r: string[]) => r.filter(c => c !== '').length;

/**
 * Find the header and the rows below it.
 *
 * Banks put lines above the table (the account, the period) and below it
 * (totals). The header is the first line with the width of most lines and with
 * three or more cells that are not empty. The rows are the lines below it with
 * that width.
 *
 * @param cells - The cells of each line.
 * @returns The header and the rows, or null if no line has two cells that are
 *   not empty.
 */
export function findTable(cells: string[][]): Table | null {
  const widths = new Map<number, number>();
  for (const r of cells)
    if (filled(r) >= 2) widths.set(r.length, (widths.get(r.length) ?? 0) + 1);
  if (!widths.size) return null;
  const width = [...widths].toSorted(
    (a, b) => b[1] - a[1] || b[0] - a[0]
  )[0][0];
  /**
   * Find the first line with the width of the table and with n or more cells
   * that are not empty.
   *
   * @param n - The minimum number of cells that are not empty.
   * @returns The index of the line, or -1 if there is none.
   */
  const wide = (n: number) =>
    cells.findIndex(r => r.length === width && filled(r) >= n);
  // "Date,Amount," has a width of 3, with 2 cells that are not empty (review
  // A.21).
  const at = wide(Math.min(3, width)) >= 0 ? wide(Math.min(3, width)) : wide(2);
  const rows = cells
    .map((c, i) => ({line: i + 1, cells: c}))
    .slice(at + 1)
    .filter(r => r.cells.length === width && filled(r.cells) >= 2);
  return {header: cells[at], rows};
}

/**
 * Tell if a header is the header of the template of Tallybound, as it was
 * downloaded.
 *
 * @param header - The headings.
 * @returns True if the header has date and amount, and only headings of the
 *   template.
 */
export const isTemplate = (header: string[]): boolean => {
  const h = header.map(x => x.toLowerCase());
  return (
    h.includes('date') &&
    h.includes('amount') &&
    h.every(x =>
      [
        'date',
        'amount',
        'note',
        'kind',
        'head',
        'account',
        'tags',
        '',
      ].includes(x)
    )
  );
};
export const TEMPLATE_COLUMNS: Columns = {
  amounts: 'signed',
  names: {date: 'date', amount: 'amount', note: 'note'},
  date_format: 'ymd',
};

/**
 * Make a first guess of which column is which, from the headings that banks
 * use.
 *
 * The Matching screen shows the guess, and the person can change it.
 *
 * @param header - The headings.
 * @returns The columns.
 */
export function guessColumns(header: string[]): Columns {
  if (isTemplate(header))
    return {
      ...TEMPLATE_COLUMNS,
      names: Object.fromEntries(
        Object.entries(TEMPLATE_COLUMNS.names)
          .filter(([, v]) => header.some(h => h.toLowerCase() === v))
          .map(([k, v]) => [k, header.find(h => h.toLowerCase() === v)!])
      ),
    };
  /**
   * Find the first heading that matches a pattern.
   *
   * @param re - The pattern to match.
   * @param not - A pattern that the heading must not match, if there is one.
   * @returns The heading, or undefined if there is none.
   */
  const find = (re: RegExp, not?: RegExp) =>
    header.find(h => re.test(h) && !(not && not.test(h)));
  const names: Record<string, string> = {};
  const date = find(/date/i, /value/i) ?? find(/date/i);
  const out = find(/withdraw|debit|money out|paid out|\bdr\b/i, /cr/i);
  const inn = find(/deposit|credit|money in|paid in|\bcr\b/i, /dr/i);
  const drcr = find(/^(dr\s*\/\s*cr|cr\s*\/\s*dr|type|debit\s*\/\s*credit)$/i);
  const amount = find(/amount|amt/i, /balance/i);
  const note = find(
    /narration|description|particulars|details|remarks|note|memo|payee/i
  );
  if (date) names.date = date;
  if (note) names.note = note;
  let amounts: Layout = 'signed';
  if (out && inn && out !== inn) {
    amounts = 'two';
    names.out = out;
    names.in = inn;
  } else if (amount && drcr) {
    amounts = 'drcr';
    names.amount = amount;
    names.drcr = drcr;
  } else if (amount) names.amount = amount;
  return {amounts, names, date_format: 'dmy'};
}

const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];
/**
 * Write a date as YYYY-MM-DD, if it is a real date.
 *
 * @param y - The year. A year below 100 is in the 2000s.
 * @param m - The month, 1 to 12.
 * @param d - The day.
 * @returns The date, or null if the date does not exist.
 */
const iso = (y: number, m: number, d: number): string | null => {
  if (y < 100) y += 2000;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (
    t.getUTCFullYear() !== y ||
    t.getUTCMonth() !== m - 1 ||
    t.getUTCDate() !== d
  )
    return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/**
 * Read a date as the bank writes it.
 *
 * If the date has the name of a month, the name sets the order. The function
 * ignores a time after the date.
 *
 * @param s - The text.
 * @param f - The order of the day, the month and the year.
 * @returns The date as YYYY-MM-DD, or null if it is not a date.
 */
export function parseDate(s: string, f: DateFormat): string | null {
  const parts = s
    .trim()
    .replace(/[T\s]+\d{1,2}:\d{2}.*$/, '')
    .split(/[\s/.,-]+/)
    .filter(Boolean);
  if (parts.length !== 3) return null;
  const named = parts.findIndex(
    p => MONTHS.includes(p.slice(0, 3).toLowerCase()) && /^[a-z]+$/i.test(p)
  );
  if (named >= 0) {
    const [a, b] = parts.filter((part, i) => i !== named).map(Number);
    if (!Number.isInteger(a) || !Number.isInteger(b)) return null;
    const m = MONTHS.indexOf(parts[named].slice(0, 3).toLowerCase()) + 1;
    return String(parts.find((part, i) => i !== named)).length === 4
      ? iso(a, m, b)
      : iso(b, m, a);
  }
  if (!parts.every(p => /^\d+$/.test(p))) return null;
  const [a, b, c] = parts.map(Number);
  if (parts[0].length === 4) return f === 'ymd' ? iso(a, b, c) : null;
  if (parts[2].length !== 4 && parts[2].length !== 2) return null;
  return f === 'dmy' ? iso(c, b, a) : f === 'mdy' ? iso(c, a, b) : null;
}

/**
 * Find how the amounts of a file mark decimals (version 14).
 *
 * "12,50" or "1.234,56" tells comma. "12.50" or "1,234.50" tells dot. The
 * Matching screen asks about this next to the format of the date, as it asks
 * about dates (review A.14).
 *
 * @param values - The amounts, as text.
 * @returns The two marks, with the most likely first.
 */
export function decimalMarks(values: string[]): Decimal[] {
  const vs = values.map(v => v.trim()).filter(v => /\d/.test(v));
  const comma = vs.some(v => /,\d{1,2}(\D*)$/.test(v) || /\.\d{3},/.test(v));
  const dot = vs.some(v => /\.\d{1,2}(\D*)$/.test(v) || /,\d{3}\./.test(v));
  return comma && !dot ? ['comma', 'dot'] : ['dot', 'comma'];
}

/**
 * Find the date formats that agree with all the values, with the most likely
 * first.
 *
 * A day above 12 makes it clear. The Matching screen always asks (6a, with the
 * note), with the most likely format selected.
 *
 * @param values - The dates, as text.
 * @returns The possible formats, and an example. The example is a value that
 *   the formats read differently, for the question.
 */
export function dateFormats(values: string[]): {
  possible: DateFormat[];
  example: string | null;
} {
  // A "Total" line or a blank is not a date in any format. Thus it tells
  // nothing about the format.
  const vs = values.filter(
    v =>
      v.trim() !== '' &&
      (['dmy', 'mdy', 'ymd'] as DateFormat[]).some(
        f => parseDate(v, f) !== null
      )
  );
  const possible = (['dmy', 'mdy', 'ymd'] as DateFormat[]).filter(
    f => vs.length > 0 && vs.every(v => parseDate(v, f) !== null)
  );
  const example =
    vs.find(v => new Set(possible.map(f => parseDate(v, f))).size > 1) ??
    vs[0] ??
    null;
  return {possible, example};
}

/**
 * Read an amount as a bank writes it.
 *
 * Examples: "1,234.50", "(1,234.50)" or "1,234.50 Dr" for money out, "-1234.5",
 * "₹ 300", "Rs.300".
 *
 * @param s - The text.
 * @param minor - The number of decimal places of the account.
 * @param decimal - The decimal mark.
 * @returns The amount in whole units, with a sign, or null if the text is not
 *   an amount. "" also gives null.
 */
export function readAmount(
  s: string,
  minor: number,
  decimal: Decimal = 'dot'
): number | null {
  let t = s.trim().replace(/\u2212/g, '-');
  if (!t) return null;
  let sign = 1;
  const tail = /\s*\b(dr|cr)\.?$/i.exec(t);
  if (tail) {
    if (tail[1].toLowerCase() === 'dr') sign = -1;
    t = t.slice(0, tail.index);
  }
  if (/^\(.*\)$/.test(t)) {
    sign = -sign;
    t = t.slice(1, -1);
  }
  t = t.replace(/^[-+]?\s*(rs\.?|inr|usd|eur|gbp|aed|sgd|us\$|[$€£₹])\s*/i, m =>
    m.trim().startsWith('-') ? '-' : ''
  );
  t = t.replace(/(rs\.?|inr|usd|eur|gbp|aed|sgd|[$€£₹])$/i, '');
  t =
    decimal === 'comma'
      ? t.replace(/[\s.']/g, '').replace(',', '.')
      : t.replace(/[\s,']/g, '');
  if (t.startsWith('-')) {
    sign = -sign;
    t = t.slice(1);
  } else if (t.startsWith('+')) t = t.slice(1);
  const m = /^(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || (!m[1] && !m[2])) return null;
  const frac = (m[2] ?? '').replace(/0+$/, '');
  if (frac.length > minor) return null;
  const units = Number((m[1] || '0') + frac.padEnd(minor, '0'));
  return Number.isSafeInteger(units) ? sign * units : null;
}

// The currency of the amounts of a file, when the amounts show it. The import
// refuses the file when it is not the currency of the account.
const SYMBOLS: Array<[RegExp, string]> = [
  [/us\$|\$|\busd\b/i, 'USD'],
  [/€|\beur\b/i, 'EUR'],
  [/£|\bgbp\b/i, 'GBP'],
  [/₹|\brs\.?|\binr\b/i, 'INR'],
  [/\baed\b/i, 'AED'],
  [/\bsgd\b/i, 'SGD'],
];
/**
 * Find the currency that the amounts show.
 *
 * @param values - The amounts, as text.
 * @returns The currency code, or null if no amount shows one.
 */
export function currencyIn(values: string[]): string | null {
  for (const v of values)
    for (const [re, code] of SYMBOLS) if (re.test(v)) return code;
  return null;
}

/**
 * Read the rows of a table with the columns of an account.
 *
 * @param t - The table.
 * @param c - The columns.
 * @param minor - The decimal places of the account. For the template into
 *   several accounts, a function that gives the decimal places of the account
 *   of each row, by its name.
 * @returns The rows, and the skipped lines. A skipped line is not an entry: it
 *   has no date, no amount, or an amount of zero.
 */
export function readRows(
  t: Table,
  c: Columns,
  minor: number | ((account: string) => number)
): {rows: Row[]; skipped: number[]} {
  /**
   * Find the index of a column that the person matched.
   *
   * @param k - The key of the column.
   * @returns The index, or -1 if there is no such column.
   */
  const col = (k: string) =>
    c.names[k] === undefined ? -1 : t.header.indexOf(c.names[k]);
  /**
   * Find the index of a heading of the template.
   *
   * @param k - The heading, in lowercase.
   * @returns The index, or -1 if there is no such heading.
   */
  const plain = (k: string) => t.header.findIndex(h => h.toLowerCase() === k);
  const [d, o, i, a, dc, n] = [
    'date',
    'out',
    'in',
    'amount',
    'drcr',
    'note',
  ].map(col);
  const [kind, head, account] = isTemplate(t.header)
    ? ['kind', 'head', 'account'].map(plain)
    : [-1, -1, -1];
  const tagCol =
    c.names.tags !== undefined
      ? col('tags')
      : isTemplate(t.header)
        ? plain('tags')
        : -1;
  const rows: Row[] = [];
  const skipped: number[] = [];
  for (const r of t.rows) {
    /**
     * Get a cell of the row.
     *
     * @param x - The index of the column.
     * @returns The text of the cell, or "" if there is no such column.
     */
    const cell = (x: number) => (x < 0 ? '' : (r.cells[x] ?? '').trim());
    const date = parseDate(cell(d), c.date_format);
    const units = typeof minor === 'number' ? minor : minor(cell(account));
    /**
     * Read an amount of the row.
     *
     * @param x - The text.
     * @returns The amount, or null if it is not an amount.
     */
    const read = (x: string) => readAmount(x, units, c.decimal);
    let amount: number | null = null;
    if (c.amounts === 'two') {
      const [out, inn] = [read(cell(o)), read(cell(i))];
      amount =
        out && !inn ? -Math.abs(out) : inn && !out ? Math.abs(inn) : null;
    } else if (c.amounts === 'signed') amount = read(cell(a));
    else {
      const value = read(cell(a));
      const side = cell(dc).toLowerCase();
      amount =
        value === null
          ? null
          : side.startsWith('d')
            ? -Math.abs(value)
            : side.startsWith('c')
              ? Math.abs(value)
              : null;
    }
    if (!date || !amount) {
      skipped.push(r.line);
      continue;
    }
    const row: Row = {
      line: r.line,
      date,
      amount,
      note: clip(cell(n), NOTE_MAX),
    };
    const k = cell(kind).toLowerCase();
    if (TEMPLATE_KINDS.includes(k)) row.kind = k;
    if (cell(head)) row.head = cell(head);
    if (cell(account)) row.account = cell(account);
    const tags = splitTags(cell(tagCol));
    if (tags.length) row.tags = tags.slice(0, TAGS_MAX);
    if (tags.length > TAGS_MAX) row.cut = tags.length - TAGS_MAX;
    rows.push(row);
  }
  return {rows, skipped};
}

/**
 * Change a date into a number of days.
 *
 * @param s - The date, as YYYY-MM-DD.
 * @returns The number of days from 1970-01-01.
 */
const day = (s: string) =>
  Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000;
/**
 * Count the days between two dates.
 *
 * @param a - One date, as YYYY-MM-DD.
 * @param b - The other date, as YYYY-MM-DD.
 * @returns The number of days.
 */
export const daysApart = (a: string, b: string): number =>
  Math.abs(day(a) - day(b));

/**
 * Make the key for an account and an amount.
 *
 * @param account - The ID of the account.
 * @param amount - The amount.
 * @returns The key.
 */
const amountKey = (account: string, amount: number) => `${account}|${amount}`;

/** The check for likely duplicates, as `duplicates` makes it. */
type Duplicates = {
  check(
    r: Row & {account: string}
  ): {id?: string; line?: number; date: string; amount: number} | null;
  add(r: Row & {account: string}): void;
};

/**
 * Make a check for likely duplicates (10a).
 *
 * A likely duplicate has the same account and the same amount as a different
 * item. That item is an entry that is already recorded, or an earlier row of
 * the file. The two are 3 days or less apart. Use the check for the rows of
 * a file in order. The check compares each row with the records and with the
 * rows before it. It finds them by
 * account and amount, and does not compare with each one (review C.4.9). The
 * matches come in the same order as a scan finds them.
 *
 * @param known - The entries that are already recorded.
 * @returns The check for a row, and the function that adds a row to the
 *   earlier rows.
 */
export function duplicates(known: Known[]): Duplicates {
  const recorded = groupBy(known, x => amountKey(x.account, x.amount));
  const earlier = new Map<string, Array<Row & {account: string}>>();
  return {
    /**
     * Find a likely duplicate of a row.
     *
     * @param r - The row, with its account.
     * @returns The recorded entry or the earlier row, or null if there is none.
     */
    check(
      r: Row & {account: string}
    ): {id?: string; line?: number; date: string; amount: number} | null {
      const k = recorded
        .get(amountKey(r.account, r.amount))
        ?.find(x => daysApart(x.date, r.date) <= 3);
      if (k) return {id: k.id, date: k.date, amount: k.amount};
      const e = earlier
        .get(amountKey(r.account, r.amount))
        ?.find(x => daysApart(x.date, r.date) <= 3);
      return e ? {line: e.line, date: e.date, amount: e.amount} : null;
    },
    /**
     * Add a row to the earlier rows.
     *
     * @param r - The row, with its account.
     */
    add(r: Row & {account: string}): void {
      const k = amountKey(r.account, r.amount);
      const list = earlier.get(k);
      if (list) list.push(r);
      else earlier.set(k, [r]);
    },
  };
}

/**
 * Put items into groups by a key. Each group keeps the order of the items.
 *
 * @param items - The items.
 * @param key - The function that gives the key of an item.
 * @returns The items of each key.
 */
function groupBy<T>(
  items: T[],
  key: (x: T) => string | number
): Map<string | number, T[]> {
  const m = new Map<string | number, T[]>();
  for (const x of items) {
    const k = key(x);
    const list = m.get(k);
    if (list) list.push(x);
    else m.set(k, [x]);
  }
  return m;
}

// The two halves of a transfer (11a). Money goes out of one account, and the
// same amount goes into a different account, 5 days or less apart. The two can
// be in this import. Or one can be in it, and the other can be an imported
// spend or income that nobody changed after the import. Each row pairs only one
// time, with the nearest day. When the two are rows, the index of the money out
// is the key.
export type Pair = {out: number; in: number} | {row: number; known: string};
/**
 * Find the two halves of transfers in an import (11a).
 *
 * @param rows - The rows of the import, with their accounts.
 * @param known - The entries that are already recorded.
 * @returns The pairs.
 */
export function findPairs(
  rows: Array<Row & {account: string}>,
  known: Known[]
): Pair[] {
  const used = new Set<number>();
  const taken = new Set<string>();
  const out: Pair[] = [];
  /**
   * Tell if a row can be a half of a transfer.
   *
   * If the template gives a row a different kind, the row keeps that kind.
   *
   * @param r - The row.
   * @returns True if the row has no kind or is a transfer.
   */
  const free = (r: Row) => !r.kind || r.kind === 'transfer';
  /**
   * Find the item with the nearest day to a row.
   *
   * @param r - The row.
   * @param list - The items.
   * @returns The nearest item. If two are equally near, the first one.
   */
  const near = <T extends {date: string}>(r: Row, list: T[]) =>
    list.toSorted(
      (a, b) => daysApart(a.date, r.date) - daysApart(b.date, r.date)
    )[0];
  // The candidates by amount, in their original order. Thus the nearest and the
  // first are the same as before (review C.4.9).
  const byAmount = groupBy(
    rows.map((x, j) => ({...x, j})),
    x => x.amount
  );
  const knownByAmount = groupBy(known, k => k.amount);
  rows.forEach((r, i) => {
    if (used.has(i) || r.amount >= 0 || !free(r)) return;
    const cands = (byAmount.get(-r.amount) ?? []).filter(
      x =>
        !used.has(x.j) &&
        free(x) &&
        x.account !== r.account &&
        daysApart(x.date, r.date) <= 5
    );
    const best = cands.length ? near(r, cands) : undefined;
    if (best) {
      used.add(i).add(best.j);
      out.push({out: i, in: best.j});
    }
  });
  rows.forEach((r, i) => {
    if (used.has(i) || !free(r)) return;
    const cands = (knownByAmount.get(-r.amount) ?? []).filter(
      k =>
        k.waiting &&
        !taken.has(k.id) &&
        k.account !== r.account &&
        daysApart(k.date, r.date) <= 5 &&
        k.type === (k.amount < 0 ? 'spend' : 'income')
    );
    const best = cands.length ? near(r, cands) : undefined;
    if (best) {
      used.add(i);
      taken.add(best.id);
      out.push({row: i, known: best.id});
    }
  });
  return out;
}

/**
 * Write a CSV cell, in quotes when it is necessary.
 *
 * @param x - The text of the cell.
 * @returns The text, quoted if it has a quote, comma or newline.
 */
const q = (x: string) => (/[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x);

/**
 * Make the template of Tallybound (7a).
 *
 * It has a sample row of each kind. It has an account column when the person
 * selects several accounts.
 *
 * @param accounts - The names of the selected accounts.
 * @returns The CSV text.
 */
export function template(accounts: string[] = []): string {
  const many = accounts.length > 1;
  const cols = [
    'date',
    'amount',
    'note',
    'kind',
    'head',
    ...(many ? ['account'] : []),
  ];
  const [a, b] = [accounts[0] ?? '', accounts[1] ?? ''];
  const rows = [
    ['2026-12-03', '-3250.00', 'Monthly stock-up', 'spend', 'Groceries', a],
    ['2026-12-05', '450.00', 'Returned a kettle', 'refund', 'Home things', a],
    ['2026-12-09', '85000.00', 'Salary', 'income', '', a],
    ...(many
      ? [
          ['2026-12-10', '-12400.00', 'Card payment', 'transfer', '', a],
          ['2026-12-10', '12400.00', 'Card payment', 'transfer', '', b],
        ]
      : []),
  ];
  return (
    [cols, ...rows.map(r => r.slice(0, cols.length))]
      .map(r => r.map(q).join(','))
      .join('\r\n') + '\r\n'
  );
}
