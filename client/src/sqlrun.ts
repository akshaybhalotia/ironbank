// The SQL console's own worker (step 6, part 4): it holds the read-only copy in memory and runs one query at a time.
// Stop ends this worker; the page starts a fresh one from the same bytes (10a). Nothing here is written anywhere.

import sqlite3InitModule, {
  type Database,
  type Sqlite3Static,
} from '@sqlite.org/sqlite-wasm';
import {openCopy, plain, runQuery} from './sqlcopy.ts';
import {isRec} from './check.ts';
import {workerScope} from './workerscope.ts';

const page = workerScope();
let sqlite3: Sqlite3Static;
let db: Database | null = null;
const ready = sqlite3InitModule().then(s => {
  sqlite3 = s;
});

page.addEventListener('message', async ({data}) => {
  await ready;
  try {
    let result: unknown = null;
    if (data.op === 'load') {
      db?.close();
      db = openCopy(sqlite3, data.bytes);
    } else {
      if (!db) throw new Error("The copy isn't open.");
      result = runQuery(
        sqlite3,
        db,
        data.sql,
        data.params ?? [],
        data.limit ?? Infinity
      );
    }
    page.postMessage({id: data.id, result}, []);
  } catch (e) {
    const code = isRec(e) && typeof e.code === 'string' ? e.code : undefined;
    page.postMessage(
      {
        id: data.id,
        error: {
          message: plain(e instanceof Error ? e.message : String(e)),
          code,
        },
      },
      []
    );
  }
});
