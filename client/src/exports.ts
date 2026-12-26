// Exports (step 6, part 3): CSV, a zip that only stores, file names, and the
// plain tables that a database copy holds. This file has no side effects. The
// engine collects the rows. Nothing here reads a workspace.
import * as readers from './check.ts';

export type Cell = string | number | null;
export type Table = {name: string; columns: string[]; rows: Cell[][]};

/**
 * Write an amount as a decimal, for example "1234.50" from 123450 with 2
 * decimal places.
 *
 * The code uses whole numbers in the smallest unit. Thus no float error can
 * get in.
 *
 * @param units - The amount, in the smallest unit.
 * @param minor - The number of decimal places.
 * @returns The decimal, as text.
 */
export function decimal(units: number, minor: number): string {
  const sign = units < 0 ? '-' : '';
  const s = String(Math.abs(units)).padStart(minor + 1, '0');
  return minor
    ? `${sign}${s.slice(0, -minor)}.${s.slice(-minor)}`
    : `${sign}${s}`;
}

/**
 * Write a cell for CSV.
 *
 * If a spreadsheet can run a note as a formula, the note gets a "'" at its
 * start (the advice of OWASP on CSV injection). Numbers do not change.
 *
 * @param c - The cell.
 * @returns The cell as CSV text, in quotes if it is necessary.
 */
const quote = (c: Cell): string => {
  let s = c === null ? '' : String(c);
  if (
    typeof c === 'string' &&
    /^[=+\-@\t\r]/.test(s) &&
    !/^-?\d+(\.\d+)?$/.test(s)
  )
    s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * Write a table as CSV: RFC 4180, with CRLF.
 *
 * The text has a byte-order mark, thus spreadsheets read it as UTF-8.
 *
 * @param t - The columns and the rows.
 * @returns The CSV text.
 */
export function csv(t: Pick<Table, 'columns' | 'rows'>): string {
  return (
    '\ufeff' +
    [t.columns, ...t.rows].map(r => r.map(quote).join(',')).join('\r\n') +
    '\r\n'
  );
}

/**
 * Make a part of a file name from the name of a workspace or a view.
 *
 * The part has only letters and digits, with hyphens between the words.
 *
 * @param name - The name.
 * @returns The part, or "export" if no letters or digits remain.
 */
export function slug(name: string): string {
  return (
    name
      .normalize('NFKC')
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'export'
  );
}
/**
 * Make the name of an export file.
 *
 * @param name - The name of the workspace or the view.
 * @param day - The day, as YYYY-MM-DD.
 * @param ext - The file extension.
 * @returns The file name.
 */
export const fileName = (name: string, day: string, ext: string): string =>
  `tallybound-${slug(name)}-${day}.${ext}`;

// The table for CRC-32.
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
/**
 * Calculate the CRC-32 of some bytes, as a zip needs it.
 *
 * @param b - The bytes.
 * @returns The CRC-32, as an unsigned number.
 */
export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Make a zip that stores its files and does not compress them (PKWARE APPNOTE
 * 4.3).
 *
 * The zip has the local headers and the data, then the directory.
 *
 * @param files - The files, with their names.
 * @param day - The date of the files, as YYYY-MM-DD.
 * @returns The bytes of the zip.
 */
export function zip(
  files: Array<{name: string; data: Uint8Array}>,
  day: string
): Uint8Array {
  const [y, m, d] = day.split('-').map(Number);
  const dosDate = ((y - 1980) << 9) | (m << 5) | d;
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const dir: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const head = new DataView(new ArrayBuffer(30));
    [
      [0, 0x04034b50, 4],
      [4, 20, 2],
      [6, 0x0800, 2],
      [8, 0, 2],
      [10, 0, 2],
      [12, dosDate, 2],
      [14, crc, 4],
      [18, f.data.length, 4],
      [22, f.data.length, 4],
      [26, name.length, 2],
      [28, 0, 2],
    ].forEach(([at, v, n]) =>
      n === 4 ? head.setUint32(at, v, true) : head.setUint16(at, v, true)
    );
    const cd = new DataView(new ArrayBuffer(46));
    [
      [0, 0x02014b50, 4],
      [4, 20, 2],
      [6, 20, 2],
      [8, 0x0800, 2],
      [10, 0, 2],
      [12, 0, 2],
      [14, dosDate, 2],
      [16, crc, 4],
      [20, f.data.length, 4],
      [24, f.data.length, 4],
      [28, name.length, 2],
      [30, 0, 2],
      [32, 0, 2],
      [34, 0, 2],
      [36, 0, 2],
      [38, 0, 4],
      [42, offset, 4],
    ].forEach(([at, v, n]) =>
      n === 4 ? cd.setUint32(at, v, true) : cd.setUint16(at, v, true)
    );
    parts.push(new Uint8Array(head.buffer), name, f.data);
    dir.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const dirSize = dir.reduce((n, b) => n + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  [
    [0, 0x06054b50, 4],
    [4, 0, 2],
    [6, 0, 2],
    [8, files.length, 2],
    [10, files.length, 2],
    [12, dirSize, 4],
    [16, offset, 4],
    [20, 0, 2],
  ].forEach(([at, v, n]) =>
    n === 4 ? end.setUint32(at, v, true) : end.setUint16(at, v, true)
  );
  const all = [...parts, ...dir, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of all) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

// Console schema 1 (protocol.md). These are the tables that a CSV export, a
// database copy and the SQL console hold. For each column, the schema has its
// type, the column that names the currency of an amount, and its words. Saved
// queries run on this schema. Thus a change to a name needs schema 2 (review
// C.3.1).
export const SCHEMA_VERSION = 1;
export type Column = {
  name: string;
  type: 'integer' | 'text';
  currency?: string;
  about: string;
};
export type TableSpec = {name: string; about: string; columns: Column[]};

const AMOUNT =
  'Whole minor units: 123450 in INR (minor 2) is ₹1,234.50. Divide by 10 to the power of minor';
const CODE = 'Three letters, as INR';
/**
 * Make a text column.
 *
 * @param name - The name of the column.
 * @param about - The words for the column.
 * @returns The column.
 */
const txt = (name: string, about: string): Column => ({
  name,
  type: 'text',
  about,
});
/**
 * Make an integer column.
 *
 * @param name - The name of the column.
 * @param about - The words for the column.
 * @returns The column.
 */
const int = (name: string, about: string): Column => ({
  name,
  type: 'integer',
  about,
});
/**
 * Make a column for an amount.
 *
 * @param name - The name of the column.
 * @param currency - The name of the column that has the currency.
 * @param about - The words for the column.
 * @returns The column.
 */
const money = (name: string, currency: string, about = AMOUNT): Column => ({
  name,
  type: 'integer',
  currency,
  about,
});
const minor = int('minor', 'Places after the point: 2 for INR, 0 for JPY');

export const SCHEMA: TableSpec[] = [
  {
    name: 'entries',
    about:
      "Every spend, refund, transfer, income, EMI and correction, and your copies of a household's entries with your accounts (moved), one row each",
    columns: [
      txt('kind', 'spend, refund, transfer, income, emi, correction or moved'),
      txt('date', 'YYYY-MM-DD'),
      txt('account', "The account's name"),
      money('amount', 'currency'),
      txt('currency', CODE),
      minor,
      txt(
        'other_account',
        "A transfer's other account, or the loan an EMI pays"
      ),
      money(
        'other_amount',
        'other_currency',
        `The other side's, in its currency. ${AMOUNT}`
      ),
      txt('other_currency', CODE),
      txt('head', "The budget head's name"),
      money(
        'head_amount',
        'head_currency',
        `In the budget head's currency. ${AMOUNT}`
      ),
      txt('head_currency', CODE),
      money(
        'main_amount',
        'main_currency',
        `In the main currency, where the entry has one. ${AMOUNT}`
      ),
      txt('main_currency', CODE),
      txt('income_kind', 'For income: salary, interest, gain or other'),
      txt('note', 'As typed'),
      txt('tags', 'With a semicolon between them'),
      txt('recorded_by', 'Who added it'),
      txt('id', 'Its ID, to join on'),
    ],
  },
  {
    name: 'accounts',
    about: 'Your accounts, and the ones members let this household use',
    columns: [
      txt('name', 'Its name'),
      txt(
        'type',
        "savings, current, card, cash, wallet, deposit, pf, mf, own, a loan's kind, or member"
      ),
      txt('currency', CODE),
      minor,
      money('opening', 'currency'),
      txt('opened', 'YYYY-MM-DD'),
      int('closed', '1 if closed'),
      money('balance', 'currency'),
      txt('whose', 'Home, or the member whose account it is'),
      txt('id', 'Its ID, to join on'),
    ],
  },
  {
    name: 'heads',
    about: 'Budget heads, by group',
    columns: [
      txt('group', "The group's name"),
      txt('name', 'Its name'),
      txt('kind', 'monthly, yearly, years or target'),
      txt('currency', CODE),
      minor,
      int('stopped', '1 if stopped'),
      txt('id', 'Its ID, to join on'),
    ],
  },
  {
    name: 'months',
    about: "Each budget head's months: what it got, spent and had left",
    columns: [
      txt('month', 'YYYY-MM, the budget month'),
      txt('group', "The group's name"),
      txt('head', "The budget head's name"),
      txt('currency', CODE),
      minor,
      money('got', 'currency'),
      money('spent', 'currency'),
      money('left', 'currency'),
      txt('head_id', "The budget head's ID (heads.id)"),
    ],
  },
  {
    name: 'groups',
    about: 'Groups of budget heads',
    columns: [txt('name', 'Its name'), txt('id', 'Its ID, to join on')],
  },
  {
    name: 'entry_tags',
    about: "Each entry's tags, one row per tag",
    columns: [
      txt('entry_id', "The entry's ID (entries.id)"),
      txt('tag', 'One tag'),
    ],
  },
  {
    name: 'members',
    about: 'The members of this workspace, and their roles',
    columns: [
      txt('name', 'Its name'),
      txt('role', "earner, spender, viewer, or a role's name"),
      txt('id', 'Its ID, to join on'),
    ],
  },
  {
    name: 'currencies',
    about: 'Each currency here and its minor: the places after the point',
    columns: [txt('currency', CODE), minor],
  },
  {
    name: 'changes',
    about: 'Every change accepted: when, who, to what kind of record',
    columns: [
      txt('at', 'When, in UTC, as 2026-12-23T10:15:00.000Z'),
      txt('who', 'Who made the change'),
      txt('kind', 'The kind of record changed: spend, head, account…'),
      txt('action', 'create, update, delete or restore'),
      txt('record_id', "The record's ID"),
    ],
  },
];
const SPEC = new Map(SCHEMA.map(t => [t.name, t]));
/**
 * Get the schema of a table.
 *
 * @param name - The name of the table.
 * @returns The schema of the table, or undefined if there is no such table.
 */
export const specOf = (name: string): TableSpec | undefined => SPEC.get(name);

/**
 * Make a table of the schema from rows that have the columns as keys.
 *
 * A key that the schema does not name is a mistake. Thus the function throws.
 *
 * @param name - The name of the table.
 * @param rows - The rows.
 * @returns The table, with null for each missing value.
 * @throws Error if a row has a key that is not a column of the table.
 */
export function tableOf(
  name: string,
  rows: Array<Record<string, Cell>>
): Table {
  const columns = SPEC.get(name)!.columns.map(c => c.name);
  const known = new Set(columns);
  for (const r of rows)
    for (const k in r)
      if (!known.has(k)) throw new Error(`${name} has no column ${k}`);
  return {name, columns, rows: rows.map(r => columns.map(c => r[c] ?? null))};
}

/**
 * Write the SQL that makes a table.
 *
 * @param t - The table.
 * @returns The `create table` statement.
 */
export function createSql(t: Table): string {
  const spec = SPEC.get(t.name);
  return `create table "${t.name}" (${t.columns.map(c => `"${c}" ${spec?.columns.find(x => x.name === c)?.type ?? 'text'}`).join(', ')})`;
}

/**
 * Change a table for spreadsheets (CSV, 3a).
 *
 * The amounts become decimals in their currency. The minor column goes away.
 *
 * @param t - The table.
 * @param minorOf - The function that gives the decimal places of a currency.
 * @returns The changed table.
 * @throws Malformed if a currency cell is not text.
 */
export function asDecimals(
  t: Table,
  minorOf: (currency: string) => number
): Table {
  const keep = t.columns
    .map((c, i) => (c === 'minor' ? -1 : i))
    .filter(i => i >= 0);
  const spec = SPEC.get(t.name)?.columns ?? [];
  const conv = t.columns.map(c => {
    const cur = spec.find(x => x.name === c)?.currency;
    return cur ? t.columns.indexOf(cur) : -1;
  });
  return {
    name: t.name,
    columns: keep.map(i => t.columns[i]),
    rows: t.rows.map(r =>
      keep.map(i =>
        conv[i] >= 0 && typeof r[i] === 'number' && r[conv[i]]
          ? decimal(r[i], minorOf(readers.str(r[conv[i]])))
          : r[i]
      )
    ),
  };
}
