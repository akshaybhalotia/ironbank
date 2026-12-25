// The worker of the SQL console (step 6, part 4). It holds the read-only copy
// in memory and runs one query at a time. Stop ends this worker. Then the page
// starts a new worker from the same bytes (10a). This worker writes nothing.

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
      if (!db) throw new Error('The copy is not open.');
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
