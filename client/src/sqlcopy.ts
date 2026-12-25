// The copy that the SQL console uses (step 6, part 4). This file opens the copy
// as read-only from the bytes of a database file. It also runs one query on the
// copy (10a). The worker of the console (sqlrun.ts) and the tests use it.

import type {Database, Sqlite3Static} from '@sqlite.org/sqlite-wasm';

export type Ran = {
  columns: string[];
  rows: unknown[][];
  count: number;
  ms: number;
};

/**
 * Change a value from SQLite into a value that the console can show.
 *
 * @param v - The value.
 * @returns Bytes as an SQL hex literal, a bigint as a number, text or a number
 *   as it is, or null for all other values.
 */
const cell = (v: unknown): string | number | null =>
  v instanceof Uint8Array
    ? `x'${[...v].map(b => b.toString(16).padStart(2, '0')).join('')}'`
    : typeof v === 'bigint'
      ? Number(v)
      : typeof v === 'string' || typeof v === 'number'
        ? v
        : null;

/**
 * Open a read-only copy of a database in memory.
 *
 * @param sqlite3 - The SQLite module.
 * @param bytes - The bytes of the database file.
 * @returns The database.
 * @throws Error if SQLite cannot open the bytes.
 */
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
  // To SQLite, attach is a read. Thus this limit stops the use of other files.
  capi.sqlite3_limit(db.pointer!, capi.SQLITE_LIMIT_ATTACHED, 0);
  return db;
}

/**
 * Run one query on the copy.
 *
 * Only a statement that SQLite calls read-only runs.
 *
 * @param sqlite3 - The SQLite module.
 * @param db - The copy.
 * @param sql - The query.
 * @param params - The values for the parameters of the query.
 * @param limit - The maximum number of rows to keep.
 * @returns The columns, the first `limit` rows, the number of all rows, and the
 *   time in milliseconds.
 * @throws Error with the code "read_only" if the statement can change data, or
 *   the error from SQLite if the query does not run.
 */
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
        new Error(
          'You can only read here. The console cannot change anything.'
        ),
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

/**
 * Remove the code from a message of SQLite.
 *
 * @param m - The message.
 * @returns The message without its code, for example: "near "x": syntax error".
 */
export const plain = (m: string): string =>
  m.replace(/^SQLITE_\w+:\s*(sqlite3 result code \d+:\s*)?/, '');
