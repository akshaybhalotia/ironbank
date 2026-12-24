// The console's copy (step 6, part 4): opened read-only from a database file's bytes, and one query run on it (10a).
// Used by the console's worker (sqlrun.ts) and the tests.

import type {Database, Sqlite3Static} from '@sqlite.org/sqlite-wasm';

export type Ran = {
  columns: string[];
  rows: unknown[][];
  count: number;
  ms: number;
};

const cell = (v: unknown): string | number | null =>
  v instanceof Uint8Array
    ? `x'${[...v].map(b => b.toString(16).padStart(2, '0')).join('')}'`
    : typeof v === 'bigint'
      ? Number(v)
      : typeof v === 'string' || typeof v === 'number'
        ? v
        : null;

export function openCopy(sqlite3: Sqlite3Static, bytes: Uint8Array): Database {
  const {capi, wasm} = sqlite3;
  const db = new sqlite3.oo1.DB(':memory:');
  const p = wasm.allocFromTypedArray(bytes);
  db.checkRc(
    capi.sqlite3_deserialize(
      db.pointer!,
      'main',
      p,
      bytes.length,
      bytes.length,
      capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_READONLY
    )
  );
  db.exec('pragma query_only = 1');
  capi.sqlite3_limit(db.pointer!, capi.SQLITE_LIMIT_ATTACHED, 0); // attach counts as reading to SQLite: no other files
  return db;
}

// Columns, the first `limit` rows and how many there are; only a statement SQLite says reads runs.
export function runQuery(
  sqlite3: Sqlite3Static,
  db: Database,
  sql: string,
  params: Array<string | number>,
  limit = Infinity
): Ran {
  const t = performance.now();
  const stmt = db.prepare(sql);
  try {
    if (!sqlite3.capi.sqlite3_stmt_readonly(stmt.pointer!))
      throw Object.assign(
        new Error("Only reading here: the console can't change anything."),
        {code: 'read_only'}
      );
    if (params.length) stmt.bind(params);
    const columns = stmt.columnCount ? stmt.getColumnNames() : [];
    const rows: unknown[][] = [];
    let count = 0;
    while (stmt.step()) {
      if (count++ < limit) rows.push((stmt.get([]) as unknown[]).map(cell));
    }
    return {columns, rows, count, ms: Math.round(performance.now() - t)};
  } finally {
    stmt.finalize();
  }
}

// SQLite's message without its code: "near "x": syntax error".
export const plain = (m: string): string =>
  m.replace(/^SQLITE_\w+:\s*(sqlite3 result code \d+:\s*)?/, '');
