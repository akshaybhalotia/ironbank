// The device's SQLite schemas, in Node with in-memory databases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { openStorage, WORKSPACE_SCHEMA } from "../src/storage.ts";
import { Workspace } from "../src/workspace.ts";
import * as wire from "../src/wire.ts";

await wire.ready;

test("listing a workspace's problems uses its index, not a scan of every change", async () => {
  const db = (await (await openStorage(false)).open("ws-test", false, WORKSPACE_SCHEMA)) as any;
  const ws = new Workspace(new Uint8Array(16), db, null);
  const select = db.selectObjects.bind(db);
  let sql = "";
  db.selectObjects = (q: string, ...rest: unknown[]) => {
    sql = q;
    return select(q, ...rest);
  };
  ws.serverProblems();
  assert.match(JSON.stringify(select(`explain query plan ${sql}`)), /USING INDEX problems/);
});
