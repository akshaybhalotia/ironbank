// Local SQLite databases: one for the device (account, keys, unsent changes), one per workspace.
// Saved ones live in the browser's private file system (OPFS); the rest are in memory: viewers keep no saved copy,
// and private windows (or Node, in tests) have no private file system.

import sqlite3InitModule, {
  type Database,
  type SAHPoolUtil,
  type Sqlite3Static,
} from '@sqlite.org/sqlite-wasm';

export type Db = Database;

let sqlite3: Promise<Sqlite3Static> | null = null;

export class Storage {
  private dbs = new Map<string, Db>();
  private sqlite3: Sqlite3Static;
  private pool: SAHPoolUtil | null;

  constructor(s: Sqlite3Static, pool: SAHPoolUtil | null) {
    this.sqlite3 = s;
    this.pool = pool;
  }

  // `saved` asks for the private file system; without one, the database is in memory and gone on reload.
  async open(name: string, saved: boolean, schema: string[]): Promise<Db> {
    let db = this.dbs.get(name);
    if (db) return db;
    if (saved && this.pool) {
      // Each database takes two slots: the file and its journal.
      if (this.pool.getFileCount() + 2 > this.pool.getCapacity())
        await this.pool.addCapacity(4);
      db = new this.pool.OpfsSAHPoolDb(`/${name}.sqlite3`);
    } else {
      db = new this.sqlite3.oo1.DB(':memory:');
    }
    migrate(db, schema);
    this.dbs.set(name, db);
    return db;
  }

  // A database made in memory and given back as a file's bytes (an export's copy, 1a); never kept.
  fileOf(build: (db: Db) => void): Uint8Array {
    const db = new this.sqlite3.oo1.DB(':memory:');
    try {
      build(db);
      return this.sqlite3.capi.sqlite3_js_db_export(db);
    } finally {
      db.close();
    }
  }

  // A file's bytes opened in memory, to read before keeping it (a snapshot). The caller closes it.
  openBytes(bytes: Uint8Array): Db {
    const s = this.sqlite3;
    const db = new s.oo1.DB(':memory:');
    const flags =
      s.capi.SQLITE_DESERIALIZE_FREEONCLOSE |
      s.capi.SQLITE_DESERIALIZE_RESIZEABLE;
    const rc = s.capi.sqlite3_deserialize(
      db.pointer!,
      'main',
      s.wasm.allocFromTypedArray(bytes),
      bytes.length,
      bytes.length,
      flags
    );
    if (rc) {
      db.close();
      throw new Error(`not a database file (${rc})`);
    }
    return db;
  }

  // A database in memory, never kept: empty, or from a file's bytes, brought up to this app's schema (a check's copies).
  scratch(schema: string[], bytes?: Uint8Array): Db {
    const db = bytes
      ? this.openBytes(bytes)
      : new this.sqlite3.oo1.DB(':memory:');
    migrate(db, schema);
    return db;
  }

  // A checked file kept as this database, in place of what it held: saved, or in memory as `open` would.
  async restore(
    name: string,
    saved: boolean,
    bytes: Uint8Array,
    schema: string[]
  ): Promise<Db> {
    this.drop(name);
    let db: Db;
    if (saved && this.pool) {
      if (this.pool.getFileCount() + 2 > this.pool.getCapacity())
        await this.pool.addCapacity(4);
      await this.pool.importDb(`/${name}.sqlite3`, bytes);
      db = new this.pool.OpfsSAHPoolDb(`/${name}.sqlite3`);
    } else {
      db = this.openBytes(bytes);
    }
    migrate(db, schema);
    this.dbs.set(name, db);
    return db;
  }

  // A database as a file's bytes (a snapshot's).
  bytesOf(db: Db): Uint8Array {
    return this.sqlite3.capi.sqlite3_js_db_export(db);
  }

  drop(name: string): void {
    this.dbs.get(name)?.close();
    this.dbs.delete(name);
    this.pool?.unlink(`/${name}.sqlite3`);
  }

  async wipe(): Promise<void> {
    for (const db of this.dbs.values()) db.close();
    this.dbs.clear();
    await this.pool?.wipeFiles();
  }
}

// Schemas are lists of steps; user_version counts the steps applied, so a new step is a migration.
function migrate(db: Db, steps: string[]): void {
  const version = Number(db.selectValue('pragma user_version'));
  if (version > steps.length)
    throw new Error('this saved copy is from a newer version of the app');
  db.transaction(() => {
    for (const step of steps.slice(version)) db.exec(step);
    db.exec(`pragma user_version = ${steps.length}`);
  });
}

export async function openStorage(privateFiles: boolean): Promise<Storage> {
  const s = await (sqlite3 ??= sqlite3InitModule());
  if (!privateFiles) return new Storage(s, null);
  for (let attempt = 0; ; attempt++) {
    try {
      return new Storage(s, await s.installOpfsSAHPoolVfs({name: 'ironbank'}));
    } catch {
      if (attempt === 2) return new Storage(s, null); // refused: e.g. a private window in Safari
      await new Promise(r => setTimeout(r, 200)); // or a passing failure: try again before giving up the saved copy
    }
  }
}

// --- schemas (protocol.md, "The device's own storage") ----------------------------------------------------

export const DEVICE_SCHEMA = [
  `create table account (
     id integer primary key check (id = 1),
     user_id blob not null, username text not null,
     device_id blob not null, device_name text not null, device_sign_seed blob not null, device_exchange_sk blob not null,
     umk blob, identity_seed blob, exchange_sk blob, notify_sk blob, recovery_code blob  -- null until unlocked
   );
   create table workspaces (
     id blob primary key, kind text not null, saved integer not null,
     status text not null default 'ok',  -- ok | unverifiable | update_app | gone (no longer listed for this user)
     reason text, create_hash blob        -- create_hash: from an invite link, checked against the log
   );
   create table outbox (
     id integer primary key, workspace_id blob not null, change_id blob not null, entity_type text not null, entity_id blob not null,
     action text not null, payload blob not null, seen_seq integer not null, epoch integer not null,
     client_time integer not null
   );
   create table attention (
     id integer primary key, workspace_id blob not null, code text not null, entity_type text, entity_id blob,
     action text, payload blob, client_time integer
   );
   create table pending_keys (  -- replacing the account's keys (D7): kept until done, so a failure can resume
     id integer primary key check (id = 1),
     umk blob not null, identity_seed blob not null, exchange_sk blob not null, notify_sk blob not null, recovery_code blob not null
   );
   create table joining (
     workspace_id blob primary key, invite_id blob not null, create_hash blob not null, requested_at integer not null
   );`,
  `create table pairing (  -- this device, waiting to be approved: kept, so a tab that takes over can still finish
     id integer primary key check (id = 1), pairing_id text not null, secret blob not null
   );`,
  `create table revoking (  -- a device being signed out or reported lost, until every step is done
     device_id blob primary key, name text not null, lost integer not null
   );`,
  // Notifications: what needs this user or happened to them, on this device only. `key` makes recording idempotent.
  // A workspace's log entries count only above notified_seq, set by its first sync, so old history and a copy that
  // starts again from seq 0 record nothing.
  `create table notifications (
     id integer primary key, key text not null unique, kind text not null, workspace_id blob, data text not null,
     at integer not null, read integer not null default 0
   );
   alter table workspaces add column notified_seq integer;`,
  // The Log's dot: what others did above the seq this device last showed the Log at.
  `alter table workspaces add column log_seen integer not null default 0;`,
  // A reconcile left before it balanced: its ticks, on this device only (build.md, Step 2).
  `create table reconcile_drafts (workspace_id blob not null, account_id blob not null, data text not null, primary key (workspace_id, account_id));`,
  // The push subscription last sent, and when, so opening the app doesn't send it each time.
  `create table push_sent (id integer primary key check (id = 1), subscription text not null, at integer not null);`,
  // An import's or an undo's changes not yet in the outbox (PR 7): sent 500 at a time; kept, so Resume carries on.
  `create table import_queue (
     workspace_id blob not null, import_id blob not null, n integer not null, entity_type text not null, entity_id blob not null,
     action text not null, payload blob not null, primary key (workspace_id, import_id, n)
   );`,
  // Your own reminders this device has sent (step 4, PR 4): sent again only if moved, withdrawn once no longer due.
  `create table reminders_sent (id text primary key, workspace_id blob not null, send_at integer not null, data text not null);`,
  // Alerts this device has shown, by hash, for 2 days: a server replaying one gets nothing (review A.15).
  `create table seen_alerts (hash blob primary key, at integer not null);`,
  // Snapshots (step 7): when this device last uploaded one or started from one, under which epoch, and from which seq;
  // and what went wrong with them, for Status ("bad": told to every earner once `told`).
  `alter table workspaces add column snapshot_at integer;
   alter table workspaces add column snapshot_epoch integer;
   alter table workspaces add column started_from integer;
   create table snapshot_notes (
     workspace_id blob not null, seq integer not null, kind text not null, data text not null, at integer not null,
     told integer not null default 0, primary key (workspace_id, seq, kind)
   );`,
  // Checking a workspace (step 7, PR 2): the snapshot this copy started from, the last check, and a difference
  // dismissed from the top of the screens.
  `alter table workspaces add column started_made_at integer;
   alter table workspaces add column started_device text;
   alter table workspaces add column checked_at integer;
   alter table workspaces add column check_result text;
   alter table snapshot_notes add column dismissed integer not null default 0;`,
];

export const WORKSPACE_SCHEMA = [
  `create table meta (k text primary key, v);
   create table control (seq integer primary key, body blob not null, signature blob not null);
   create table keys (epoch integer primary key, key blob not null);
   create table changes (
     seq integer primary key, change_id blob, author blob, device_id blob, entity_type text,
     entity_id blob, action text, payload blob, seen_seq integer, epoch integer, client_time integer,
     verdict text not null  -- accept, or why it was ignored
   );
   create index changes_by_id on changes (change_id);
   create table entities (
     entity_type text not null, entity_id blob not null, created_seq integer not null,
     deleted integer not null default 0, conflict integer not null default 0,
     primary key (entity_type, entity_id)
   );
   create table fields (
     entity_type text not null, entity_id blob not null, field text not null, value blob not null,
     seq integer not null, device_id blob not null,
     primary key (entity_type, entity_id, field)
   );
   create table device_seqs (device_id blob primary key, last integer not null);`,
  `create index problems on changes (seq) where verdict <> 'accept';`,
  // Which ignored changes the server should have refused, recorded when each is judged (before: a list of codes).
  `alter table changes add column server_fault integer not null default 0;
   update changes set server_fault = 1 where verdict in ('malformed', 'unknown_version', 'wrong_workspace',
     'device_not_current', 'bad_signature', 'not_allowed', 'seen_seq_ahead', 'stale_epoch', 'device_seq_gap', 'replayed');
   drop index problems;
   create index problems on changes (seq) where server_fault = 1;`,
  `create index changes_by_entity on changes (entity_type, entity_id, seq);`,
];
