// Exports (step 6, part 3): CSV, a zip that only stores, file names, and the plain tables a database copy holds.
// Pure: the engine gathers the rows; nothing here reads a workspace.

export type Cell = string | number | null;
export type Table = { name: string; columns: string[]; rows: Cell[][] };

// "1234.50" from 123450 with 2 decimal places; whole numbers in the smallest unit, so no float creeps in.
export function decimal(units: number, minor: number): string {
  const sign = units < 0 ? "-" : "";
  const s = String(Math.abs(units)).padStart(minor + 1, "0");
  return minor ? `${sign}${s.slice(0, -minor)}.${s.slice(-minor)}` : `${sign}${s}`;
}

// A note a spreadsheet would run as a formula gets a leading "'" (OWASP's CSV injection advice); numbers stay as they are.
const quote = (c: Cell): string => {
  let s = c === null ? "" : String(c);
  if (typeof c === "string" && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// RFC 4180, CRLF, with a byte-order mark so spreadsheets read UTF-8.
export function csv(t: Pick<Table, "columns" | "rows">): string {
  return "\ufeff" + [t.columns, ...t.rows].map((r) => r.map(quote).join(",")).join("\r\n") + "\r\n";
}

// A file name's part from a workspace's or view's name: letters and digits, words joined by hyphens.
export function slug(name: string): string {
  return name.normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "export";
}
export const fileName = (name: string, day: string, ext: string) => `ironbank-${slug(name)}-${day}.${ext}`;

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// A zip whose files are stored, not compressed (PKWARE APPNOTE 4.3): local headers, the data, then the directory.
export function zip(files: { name: string; data: Uint8Array }[], day: string): Uint8Array {
  const [y, m, d] = day.split("-").map(Number);
  const dosDate = ((y - 1980) << 9) | (m << 5) | d;
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const dir: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const head = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, 0, 2], [12, dosDate, 2], [14, crc, 4], [18, f.data.length, 4], [22, f.data.length, 4], [26, name.length, 2], [28, 0, 2]]
      .forEach(([at, v, n]) => (n === 4 ? head.setUint32(at, v, true) : head.setUint16(at, v, true)));
    const cd = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, 0, 2], [14, dosDate, 2], [16, crc, 4], [20, f.data.length, 4], [24, f.data.length, 4], [28, name.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, offset, 4]]
      .forEach(([at, v, n]) => (n === 4 ? cd.setUint32(at, v, true) : cd.setUint16(at, v, true)));
    parts.push(new Uint8Array(head.buffer), name, f.data);
    dir.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const dirSize = dir.reduce((n, b) => n + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, files.length, 2], [10, files.length, 2], [12, dirSize, 4], [16, offset, 4], [20, 0, 2]]
    .forEach(([at, v, n]) => (n === 4 ? end.setUint32(at, v, true) : end.setUint16(at, v, true)));
  const all = [...parts, ...dir, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of all) { out.set(b, at); at += b.length; }
  return out;
}

// The database copy's tables, and the SQL console's (part 4, 1a): plain columns, amounts in minor units with their currency.
export const TABLE_TYPES: Record<string, string> = {
  amount: "integer", other_amount: "integer", head_amount: "integer", main_amount: "integer", opening: "integer", balance: "integer",
  got: "integer", spent: "integer", left: "integer", closed: "integer", stopped: "integer", minor: "integer",
};
export function createSql(t: Table): string {
  return `create table "${t.name}" (${t.columns.map((c) => `"${c}" ${TABLE_TYPES[c] ?? "text"}`).join(", ")})`;
}

// Each amount column and the column naming its currency.
const AMOUNT_CURRENCY: Record<string, string> = {
  amount: "currency", opening: "currency", balance: "currency", got: "currency", spent: "currency", left: "currency",
  other_amount: "other_currency", head_amount: "head_currency", main_amount: "main_currency",
};

// For spreadsheets (CSV, 3a): amounts as decimals in their currency, and no minor column.
export function asDecimals(t: Table, minorOf: (currency: string) => number): Table {
  const keep = t.columns.map((c, i) => (c === "minor" ? -1 : i)).filter((i) => i >= 0);
  const conv = t.columns.map((c) => (AMOUNT_CURRENCY[c] ? t.columns.indexOf(AMOUNT_CURRENCY[c]) : -1));
  return {
    name: t.name,
    columns: keep.map((i) => t.columns[i]),
    rows: t.rows.map((r) => keep.map((i) => (conv[i] >= 0 && typeof r[i] === "number" && r[conv[i]] ? decimal(r[i] as number, minorOf(r[conv[i]] as string)) : r[i]))),
  };
}
