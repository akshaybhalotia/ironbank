// The device's SQLite schemas, in Node with in-memory databases.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {openStorage, WORKSPACE_SCHEMA} from '../src/storage.ts';
import {Workspace} from '../src/workspace.ts';
import * as wire from '../src/wire.ts';

await wire.ready;

test("listing a workspace's problems uses its index, not a scan of every change", async () => {
  const db = (await (
    await openStorage(false)
  ).open('ws-test', false, WORKSPACE_SCHEMA)) as any;
  const ws = new Workspace(new Uint8Array(16), db, null);
  const select = db.selectObjects.bind(db);
  let sql = '';
  db.selectObjects = (q: string, ...rest: unknown[]) => {
    sql = q;
    return select(q, ...rest);
  };
  ws.serverProblems();
  assert.match(
    JSON.stringify(select(`explain query plan ${sql}`)),
    /USING INDEX problems/
  );
});

test("history: a create after an entity's first is ignored, even once it's deleted, as when it was applied", async () => {
  const db = (await (
    await openStorage(false)
  ).open('ws-history', false, WORKSPACE_SCHEMA)) as any;
  const ws = new Workspace(new Uint8Array(16), db, null);
  const id = new Uint8Array(16).fill(1);
  const change = (seq: number, action: string, fields: wire.Fields) =>
    db.exec({
      // An accepted change always has its author and time (the log checks both).
      sql: "insert into changes (seq, entity_type, entity_id, action, payload, author, client_time, verdict) values (?, 'moved', ?, ?, ?, ?, ?, 'accept')",
      bind: [seq, id, action, wire.encode(fields), new Uint8Array(16), seq],
    });
  change(1, 'create', {amount: 5});
  change(2, 'delete', {});
  change(3, 'create', {amount: 7}); // a stale device writing the same copy again
  assert.deepEqual(ws.fieldsAt('moved', id, 3), {
    fields: {amount: 5},
    live: false,
  });
  assert.deepEqual(
    ws.applied('moved', id).map(c => c.action),
    ['create', 'delete']
  );
});

test("an entity's history is read through its index, not a scan of every change", async () => {
  const db = (await (
    await openStorage(false)
  ).open('ws-plan', false, WORKSPACE_SCHEMA)) as any;
  const ws = new Workspace(new Uint8Array(16), db, null);
  const select = db.selectObjects.bind(db);
  const selectOne = db.selectObject.bind(db);
  const seen: string[] = [];
  db.selectObjects = (q: string, ...rest: unknown[]) => (
    seen.push(q),
    select(q, ...rest)
  );
  db.selectObject = (q: string, ...rest: unknown[]) => (
    seen.push(q),
    selectOne(q, ...rest)
  );
  const id = new Uint8Array(16);
  ws.creator('transfer', id);
  ws.lastChangeAfter('transfer', id, 0);
  ws.fieldsAt('transfer', id, 1);
  assert.equal(seen.length, 3);
  for (const q of seen)
    assert.match(
      JSON.stringify(
        select(
          `explain query plan ${q}`,
          ['transfer', id, 1].slice(0, (q.match(/\?/g) ?? []).length)
        )
      ),
      /USING INDEX changes_by_entity/,
      q
    );
});

test("entities: one query per type, with each one's fields, oldest first, and none deleted", async () => {
  const db = (await (
    await openStorage(false)
  ).open('ws-entities', false, WORKSPACE_SCHEMA)) as any;
  const ws = new Workspace(new Uint8Array(16), db, null);
  const put = (
    n: number,
    seq: number,
    deleted: number,
    fields: wire.Fields
  ) => {
    const id = new Uint8Array(16).fill(n);
    db.exec({
      sql: "insert into entities (entity_type, entity_id, created_seq, deleted) values ('account', ?, ?, ?)",
      bind: [id, seq, deleted],
    });
    for (const [k, v] of Object.entries(fields)) {
      db.exec({
        sql: "insert into fields (entity_type, entity_id, field, value, seq, device_id) values ('account', ?, ?, ?, ?, ?)",
        bind: [id, k, wire.encode({v}), seq, id],
      });
    }
  };
  put(2, 5, 0, {name: 'Later', opening: 7});
  put(1, 3, 0, {});
  put(3, 4, 1, {name: 'Gone'});
  const select = db.selectObjects.bind(db);
  let calls = 0;
  db.selectObjects = (...a: unknown[]) => (calls++, select(...a));
  db.selectObject = () => assert.fail('one entity at a time');
  assert.deepEqual(
    ws.entities('account').map(e => [e.id[0], e.fields]),
    [
      [1, {}],
      [2, {name: 'Later', opening: 7}],
    ]
  );
  assert.equal(calls, 1);
});
