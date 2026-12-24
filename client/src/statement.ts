// Reading a bank's statement or ironbank's template (version 12). Plain functions: the file is read on the device and
// never kept (16a). Amounts are whole units of the account's smallest unit, signed: money in above zero, money out below.

import {clip, NOTE_MAX} from './limits.ts';
import {splitTags} from './content.ts';
import {TAGS_MAX} from './content.ts';

export type Layout = 'two' | 'signed' | 'drcr';
export type DateFormat = 'dmy' | 'mdy' | 'ymd';
export type Decimal = 'dot' | 'comma'; // version 14: how amounts mark their decimals, "1,234.50" or "1.234,50"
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
// tags: from a Tags column (version 24, 14a); cut: how many were past TAGS_MAX, left off.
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
// An entry already recorded, for duplicates and pairs. waiting: an imported spend or income nobody has changed since.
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

// Cells, row by row: quotes, doubled quotes, line breaks inside quotes, CRLF and a BOM. The separator is a comma, a
// semicolon or a tab, whichever the first lines use most.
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
 * How many cells of a line have something in them.
 * @param r - The line's cells.
 * @returns The count of non-empty cells.
 */
const filled = (r: string[]) => r.filter(c => c !== '').length;

// The header and the rows under it. Banks put lines above (the account, the period) and below (totals): the header is the
// first line as wide as most lines with three or more cells filled, and rows are the lines under it that wide.
export function findTable(cells: string[][]): Table | null {
  const widths = new Map<number, number>();
  for (const r of cells)
    if (filled(r) >= 2) widths.set(r.length, (widths.get(r.length) ?? 0) + 1);
  if (!widths.size) return null;
  const width = [...widths].toSorted(
    (a, b) => b[1] - a[1] || b[0] - a[0]
  )[0][0];
  const wide = (n: number) =>
    cells.findIndex(r => r.length === width && filled(r) >= n);
  const at = wide(Math.min(3, width)) >= 0 ? wide(Math.min(3, width)) : wide(2); // "Date,Amount," is 3 wide, 2 filled (review A.21)
  const rows = cells
    .map((c, i) => ({line: i + 1, cells: c}))
    .slice(at + 1)
    .filter(r => r.cells.length === width && filled(r.cells) >= 2);
  return {header: cells[at], rows};
}

// ironbank's own template: its headings, as downloaded.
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

// A first guess at which column is which, from the headings banks use. Matching shows it to change.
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

// A date as the bank writes it, as YYYY-MM-DD, or null. A month's name settles the order; a time after it is left out.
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

// How a file's amounts mark decimals (version 14), the likeliest first: "12,50" or "1.234,56" says comma, "12.50" or
// "1,234.50" dot. Asked in Matching beside the date's way, as dates are (review A.14).
export function decimalMarks(values: string[]): Decimal[] {
  const vs = values.map(v => v.trim()).filter(v => /\d/.test(v));
  const comma = vs.some(v => /,\d{1,2}(\D*)$/.test(v) || /\.\d{3},/.test(v));
  const dot = vs.some(v => /\.\d{1,2}(\D*)$/.test(v) || /,\d{3}\./.test(v));
  return comma && !dot ? ['comma', 'dot'] : ['dot', 'comma'];
}

// The ways of writing dates every value fits, the likeliest first: a day over 12 settles it. Matching always asks (6a,
// with the note), with the likeliest picked; example: a value whose reading differs between them, to ask about.
export function dateFormats(values: string[]): {
  possible: DateFormat[];
  example: string | null;
} {
  // A "Total" line or a blank: not a date in any way, so it says nothing about the way.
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

// An amount as a bank writes it: "1,234.50", "(1,234.50)" or "1,234.50 Dr" for money out, "-1234.5", "₹ 300", "Rs.300".
// Signed whole units, or null when it isn't one; "" is null too.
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

// The currency a file's amounts are written in, when they say: its code, or null. Refused when it isn't the account's.
const SYMBOLS: Array<[RegExp, string]> = [
  [/us\$|\$|\busd\b/i, 'USD'],
  [/€|\beur\b/i, 'EUR'],
  [/£|\bgbp\b/i, 'GBP'],
  [/₹|\brs\.?|\binr\b/i, 'INR'],
  [/\baed\b/i, 'AED'],
  [/\bsgd\b/i, 'SGD'],
];
export function currencyIn(values: string[]): string | null {
  for (const v of values)
    for (const [re, code] of SYMBOLS) if (re.test(v)) return code;
  return null;
}

// The rows of a table read with an account's columns. skipped: lines that aren't entries (no date, no amount, or zero).
// minor: the account's decimals, or, for the template into several accounts, each row's account's by its name.
export function readRows(
  t: Table,
  c: Columns,
  minor: number | ((account: string) => number)
): {rows: Row[]; skipped: number[]} {
  const col = (k: string) =>
    c.names[k] === undefined ? -1 : t.header.indexOf(c.names[k]);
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
    const cell = (x: number) => (x < 0 ? '' : (r.cells[x] ?? '').trim());
    const date = parseDate(cell(d), c.date_format);
    const units = typeof minor === 'number' ? minor : minor(cell(account));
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

const day = (s: string) =>
  Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 86400000;
export const daysApart = (a: string, b: string): number =>
  Math.abs(day(a) - day(b));

/**
 * The lookup key for an account and amount.
 * @param account - The account's ID.
 * @param amount - The amount.
 * @returns The key.
 */
const amountKey = (account: string, amount: number) => `${account}|${amount}`;

// A likely duplicate (10a): on the same account, the same amount, within 3 days, of an entry already recorded or of the
// file's own earlier row. For a file's rows in order: each checked against what's recorded and the rows before it, looked up by account
// and amount rather than compared with every one (review C.4.9). Matches come in the same order as a scan would find them.
export function duplicates(known: Known[]) {
  const recorded = groupBy(known, x => amountKey(x.account, x.amount));
  const earlier = new Map<string, Array<Row & {account: string}>>();
  return {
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
    add(r: Row & {account: string}): void {
      const k = amountKey(r.account, r.amount);
      const list = earlier.get(k);
      if (list) list.push(r);
      else earlier.set(k, [r]);
    },
  };
}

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

// The two halves of a transfer (11a): money out of one account and the same amount into another within 5 days, either
// both in this import, or one in it and the other an imported spend or income nobody has changed since. Each row pairs
// once, with the nearest day. Keyed by the money-out side's index when both are rows.
export type Pair = {out: number; in: number} | {row: number; known: string};
export function findPairs(
  rows: Array<Row & {account: string}>,
  known: Known[]
): Pair[] {
  const used = new Set<number>();
  const taken = new Set<string>();
  const out: Pair[] = [];
  const free = (r: Row) => !r.kind || r.kind === 'transfer'; // a row the template marks as another kind stays that kind
  const near = <T extends {date: string}>(r: Row, list: T[]) =>
    list.toSorted(
      (a, b) => daysApart(a.date, r.date) - daysApart(b.date, r.date)
    )[0];
  // Candidates by amount, in their original order, so the nearest and first found are as before (review C.4.9).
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
 * A CSV cell, quoted when it needs to be.
 * @param x - The cell's text.
 * @returns The text, quoted if it has a quote, comma or newline.
 */
const q = (x: string) => (/[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x);

// ironbank's template (7a): a sample row of each kind; an account column when several accounts are picked.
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
