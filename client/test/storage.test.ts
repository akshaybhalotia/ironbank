// The tests of the SQLite schemas of the device, in Node with databases in
// memory.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {openStorage, WORKSPACE_SCHEMA} from '../src/storage.ts';
import {Workspace} from '../src/workspace.ts';
import * as wire from '../src/wire.ts';
import * as readers from '../src/check.ts';

await wire.ready;

test("listing a workspace's problems uses its index, not a scan of every change", async () => {
  const db = await (
    await openStorage(false)
  ).open('ws-test', false, WORKSPACE_SCHEMA);
  const ws = new Workspace(new Uint8Array(16), db, null);
  const select = db.selectObjects.bind(db);
  let sql = '';
  db.selectObjects = (q, bind) => {
    sql = readers.str(q);
    return select(q, bind);
  };
  ws.serverProblems();
  assert.match(
    JSON.stringify(select(`explain query plan ${sql}`)),
    /USING INDEX problems/
  );
});

test("history: a create after an entity's first is ignored, even once it's deleted, as when it was applied", async () => {
  const db = await (
    await openStorage(false)
  ).open('ws-history', false, WORKSPACE_SCHEMA);
  const ws = new Workspace(new Uint8Array(16), db, null);
  const id = new Uint8Array(16).fill(1);
  /**
   * Write an accepted change of the test entity to the database.
   *
   * @param seq - The seq of the change, also used as its time.
   * @param action - The action of the change.
   * @param fields - The fields of the change.
   * @returns The database.
   */
  const change = (seq: number, action: string, fields: wire.Fields) =>
    db.exec({
      // An accepted change always has its author and its time (the Log checks
      // both).
      sql: "insert into changes (seq, entity_type, entity_id, action, payload, author, client_time, verdict) values (?, 'moved', ?, ?, ?, ?, ?, 'accept')",
      bind: [seq, id, action, wire.encode(fields), new Uint8Array(16), seq],
    });
  change(1, 'create', {amount: 5});
  change(2, 'delete', {});
  // A device that is out of date writes the same copy again.
  change(3, 'create', {amount: 7});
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
  const db = await (
    await openStorage(false)
  ).open('ws-plan', false, WORKSPACE_SCHEMA);
  const ws = new Workspace(new Uint8Array(16), db, null);
  const select = db.selectObjects.bind(db);
  const selectOne = db.selectObject.bind(db);
  const seen: string[] = [];
  db.selectObjects = (q, bind) => (seen.push(readers.str(q)), select(q, bind));
  db.selectObject = (q, bind) => (
    seen.push(readers.str(q)),
    selectOne(q, bind)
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
  const db = await (
    await openStorage(false)
  ).open('ws-entities', false, WORKSPACE_SCHEMA);
  const ws = new Workspace(new Uint8Array(16), db, null);
  /**
   * Write an account entity and its fields to the database.
   *
   * @param n - The byte that fills the ID of the entity.
   * @param seq - The seq of the creation, and of each field.
   * @param deleted - 1 if the entity is deleted, or 0 if not.
   * @param fields - The fields.
   */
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
  db.selectObjects = (q, bind) => (calls++, select(q, bind));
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
