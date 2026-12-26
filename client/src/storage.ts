// The local SQLite databases. There is one for the device (account, keys, and
// the changes that the device did not send yet). There is one for each
// workspace. The saved databases are in the private file system of the browser
// (OPFS). The other databases are in memory, for these causes:
// - Viewers keep no saved copy.
// - Private windows (or Node, in tests) have no private file system.

import sqlite3InitModule, {
  type Database,
  type SAHPoolUtil,
  type Sqlite3Static,
} from '@sqlite.org/sqlite-wasm';

export type Db = Database;

let sqlite3: Promise<Sqlite3Static> | null = null;

/** The SQLite databases of this device, by name. */
export class Storage {
  private dbs = new Map<string, Db>();
  private sqlite3: Sqlite3Static;
  private pool: SAHPoolUtil | null;

  /**
   * Make the storage.
   *
   * @param s - The SQLite module.
   * @param pool - The pool of files in the private file system, or null if
   *   there is no private file system.
   */
  constructor(s: Sqlite3Static, pool: SAHPoolUtil | null) {
    this.sqlite3 = s;
    this.pool = pool;
  }

  /**
   * Open a database, and bring it up to the schema.
   *
   * If there is no private file system, the database is in memory, and a reload
   * removes it.
   *
   * @param name - The name of the database.
   * @param saved - True to ask for the private file system.
   * @param schema - The steps of the schema.
   * @returns The database.
   * @throws Error if the database is from a newer version of the app.
   */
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

  /**
   * Make a database in memory and give it back as the bytes of a file.
   *
   * An export uses this for its copy (1a). The database is never kept.
   *
   * @param build - The function that fills the database.
   * @returns The bytes of the file.
   */
  fileOf(build: (db: Db) => void): Uint8Array {
    const db = new this.sqlite3.oo1.DB(':memory:');
    try {
      build(db);
      return this.sqlite3.capi.sqlite3_js_db_export(db);
    } finally {
      db.close();
    }
  }

  /**
   * Open the bytes of a file in memory, to read it before the device keeps it.
   *
   * A snapshot uses this. The caller closes the database.
   *
   * @param bytes - The bytes of the file.
   * @returns The database.
   * @throws Error if the bytes are not a database file.
   */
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

  /**
   * Make a database in memory that the device never keeps.
   *
   * It is empty, or it comes from the bytes of a file. It has the schema of
   * this app. A check uses this for its copies.
   *
   * @param schema - The steps of the schema.
   * @param bytes - The bytes of a file, if there is one.
   * @returns The database.
   * @throws Error if the bytes are not a database file, or are from a newer
   *   version of the app.
   */
  scratch(schema: string[], bytes?: Uint8Array): Db {
    const db = bytes
      ? this.openBytes(bytes)
      : new this.sqlite3.oo1.DB(':memory:');
    migrate(db, schema);
    return db;
  }

  /**
   * Keep a checked file as this database, in place of its old data.
   *
   * The database is saved, or in memory, as `open` does it.
   *
   * @param name - The name of the database.
   * @param saved - True to ask for the private file system.
   * @param bytes - The bytes of the file.
   * @param schema - The steps of the schema.
   * @returns The database.
   * @throws Error if the bytes are not a database file, or are from a newer
   *   version of the app.
   */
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

  /**
   * Get a database as the bytes of a file, for a snapshot.
   *
   * @param db - The database.
   * @returns The bytes.
   */
  bytesOf(db: Db): Uint8Array {
    return this.sqlite3.capi.sqlite3_js_db_export(db);
  }

  /**
   * Close a database and remove its file.
   *
   * @param name - The name of the database.
   */
  drop(name: string): void {
    this.dbs.get(name)?.close();
    this.dbs.delete(name);
    this.pool?.unlink(`/${name}.sqlite3`);
  }

  /** Close all the databases and remove all their files. */
  async wipe(): Promise<void> {
    for (const db of this.dbs.values()) db.close();
    this.dbs.clear();
    await this.pool?.wipeFiles();
  }
}

/**
 * Apply the steps of a schema that a database does not have yet.
 *
 * A schema is a list of steps. user_version counts the steps that the database
 * has. Thus a new step is a migration.
 *
 * @param db - The database.
 * @param steps - The steps of the schema.
 * @throws Error if the database is from a newer version of the app.
 */
function migrate(db: Db, steps: string[]): void {
  const version = Number(db.selectValue('pragma user_version'));
  if (version > steps.length)
    throw new Error('this saved copy is from a newer version of the app');
  db.transaction(() => {
    for (const step of steps.slice(version)) db.exec(step);
    db.exec(`pragma user_version = ${steps.length}`);
  });
}

/**
 * Open the storage of this device.
 *
 * @param privateFiles - True to try the private file system.
 * @returns The storage. If the private file system is not available, the
 *   storage keeps its databases in memory.
 */
export async function openStorage(privateFiles: boolean): Promise<Storage> {
  const s = await (sqlite3 ??= sqlite3InitModule());
  if (!privateFiles) return new Storage(s, null);
  for (let attempt = 0; ; attempt++) {
    try {
      return new Storage(
        s,
        await s.installOpfsSAHPoolVfs({name: 'tallybound'})
      );
    } catch {
      // The browser refused. An example is a private window in Safari.
      if (attempt === 2) return new Storage(s, null);
      // Or the failure is temporary. Try again before the app stops the use of
      // the saved copy.
      await new Promise(r => setTimeout(r, 200));
    }
  }
}

// --- The schemas (protocol.md, "The device's own storage") ---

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
  // Notifications: what needs this user, or what occurred to them, on this
  // device only. With `key`, a second record of the same item has no effect.
  // The log entries of a workspace count only above notified_seq. Its first
  // sync sets this value. Thus old history, and a copy that starts again from
  // seq 0, record nothing.
  `create table notifications (
     id integer primary key, key text not null unique, kind text not null, workspace_id blob, data text not null,
     at integer not null, read integer not null default 0
   );
   alter table workspaces add column notified_seq integer;`,
  // The dot of the Log: what other members did above the seq at which this
  // device last showed the Log.
  `alter table workspaces add column log_seen integer not null default 0;`,
  // The ticks of a reconcile that you stopped before it balanced, on this
  // device only (build.md, Step 2).
  `create table reconcile_drafts (workspace_id blob not null, account_id blob not null, data text not null, primary key (workspace_id, account_id));`,
  // The push subscription that the device sent last, and when. Thus the app
  // does not send it each time that it opens.
  `create table push_sent (id integer primary key check (id = 1), subscription text not null, at integer not null);`,
  // The changes of an import or an undo that are not in the outbox yet (PR 7).
  // The device sends them 500 at a time. It keeps them, thus Resume can
  // continue.
  `create table import_queue (
     workspace_id blob not null, import_id blob not null, n integer not null, entity_type text not null, entity_id blob not null,
     action text not null, payload blob not null, primary key (workspace_id, import_id, n)
   );`,
  // Your own reminders that this device sent (step 4, PR 4). The device sends a
  // reminder again only if it moved. It withdraws a reminder when it is no
  // longer due.
  `create table reminders_sent (id text primary key, workspace_id blob not null, send_at integer not null, data text not null);`,
  // The alerts that this device showed, by hash, for 2 days. Thus a server that
  // replays an alert gets no result (review A.15).
  `create table seen_alerts (hash blob primary key, at integer not null);`,
  // Snapshots (step 7): when this device last uploaded a snapshot or started
  // from one, with which epoch, and from which seq. Also the problems with
  // them, for Status. The device tells each earner about a "bad" problem one
  // time. `told` records that it did.
  `alter table workspaces add column snapshot_at integer;
   alter table workspaces add column snapshot_epoch integer;
   alter table workspaces add column started_from integer;
   create table snapshot_notes (
     workspace_id blob not null, seq integer not null, kind text not null, data text not null, at integer not null,
     told integer not null default 0, primary key (workspace_id, seq, kind)
   );`,
  // The check of a workspace (step 7, PR 2). This has the snapshot that this
  // copy started from, and the last check. It also has a difference that you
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
  // Which ignored changes are faults of the server, because the server must
  // refuse them. The device records this when it judges each change. (Before
  // this step, it was a list of codes.)
  `alter table changes add column server_fault integer not null default 0;
   update changes set server_fault = 1 where verdict in ('malformed', 'unknown_version', 'wrong_workspace',
     'device_not_current', 'bad_signature', 'not_allowed', 'seen_seq_ahead', 'stale_epoch', 'device_seq_gap', 'replayed');
   drop index problems;
   create index problems on changes (seq) where server_fault = 1;`,
  `create index changes_by_entity on changes (entity_type, entity_id, seq);`,
];
