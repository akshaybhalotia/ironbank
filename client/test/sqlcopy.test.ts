// The tests of the copy of the data that the SQL console reads
// (src/sqlcopy.ts).
import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import {openCopy, plain, runQuery} from '../src/sqlcopy.ts';

test("the console's copy: read-only from its bytes, one query with its count, changes refused", async () => {
  const s = await sqlite3InitModule();
  const src = new s.oo1.DB(':memory:');
  src.exec(
    "create table accounts (name text, balance integer); insert into accounts values ('Salary account', 5000000), ('Cash', 120000)"
  );
  const db = openCopy(s, s.capi.sqlite3_js_db_export(src));
  src.close();
  const r = runQuery(
    s,
    db,
    'select name, balance / 100 as rupees from accounts order by name',
    [],
    1
  );
  assert.deepEqual(
    [r.columns, r.rows, r.count],
    [['name', 'rupees'], [['Cash', 1200]], 2],
    'the first rows, and how many'
  );
  assert.deepEqual(
    runQuery(s, db, 'select count(*) from accounts where balance > ?', [200000])
      .rows,
    [[1]]
  );
  assert.throws(
    () => runQuery(s, db, 'delete from accounts', []),
    /You can only read here/
  );
  assert.throws(
    () => runQuery(s, db, "attach database 'x' as x", []),
    /too many attached/,
    'no other files'
  );
  runQuery(s, db, 'pragma query_only = 0', []);
  assert.throws(
    () => db.exec("insert into accounts values ('x', 1)"),
    (e: Error) => /readonly/i.test(plain(e.message)),
    'the file itself is opened read-only'
  );
  db.close();
});
