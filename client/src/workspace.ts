// One workspace's log on this device: verify every entry from `create` on, decrypt changes, apply them in seq order
// (protocol.md, The workspace log). Also builds the entries this device sends.

import * as wire from './wire.ts';
import * as rules from './rules.ts';
import * as f from './formats.ts';
import {
  ALERTED_ENTRY_TYPES,
  ENTRY_TYPES,
  HELD_ORDER,
  HOME_KIND,
  MEMBER_ACCOUNT_TYPES,
  RULES_VERSION,
  contentProblem,
  effects,
  foldHoldings,
  headEffects,
  type Context,
  type Existing,
  type Holdings,
} from './content.ts';
import type {Db} from './storage.ts';
import * as readers from './check.ts';

const {sodium} = wire;
type Bytes = Uint8Array;

// The signed-in user and this device: what applying and writing entries needs.
export type Me = {
  userId: Bytes;
  deviceId: Bytes;
  deviceSignSk: Bytes;
  identityPk: Bytes;
  identitySk: Bytes;
  exchangePk: Bytes;
  exchangeSk: Bytes;
  // While replacing the account's keys (D7): new keys are sealed to nextExchange, and a workspace that has the
  // replace-keys entry takes entries signed by nextIdentity.
  nextExchange?: {pk: Bytes; sk: Bytes};
  nextIdentity?: {pk: Bytes; sk: Bytes};
};

// A log entry as the server sends it (bytes in base64url).
// A field that isn't text is left out, so decoding it is a WireError where the entry is applied, as for a missing one.
export type ServerEntry = {
  seq: number;
  kind: string;
  signature?: string;
  body?: string;
  envelope?: string;
  nonce?: string;
  ciphertext?: string;
};

/**
 * Keep a value if it is text.
 *
 * @param x - The value.
 * @returns The text, or undefined if it isn't text.
 */
function text(x: unknown): string | undefined {
  return typeof x === 'string' ? x : undefined;
}

/**
 * Read a log entry as the server sends it.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * It doesn't throw: what's wrong with an entry is found when it's applied,
 * where the log's checks say what the server did (a malformed change, or an
 * unverifiable log), as they did before entries were read with checks.
 *
 * @param v - The value.
 * @returns The entry: a seq that isn't a number is NaN, which no log follows
 *   with; a field that isn't text is left out.
 */
export function readServerEntry(v: unknown): ServerEntry {
  const r = readers.isRec(v) ? v : {};
  const e: ServerEntry = {
    seq: typeof r.seq === 'number' ? r.seq : Number.NaN,
    kind: text(r.kind) ?? '',
  };
  for (const k of [
    'signature',
    'body',
    'envelope',
    'nonce',
    'ciphertext',
  ] as const) {
    const value = text(r[k]);
    if (value !== undefined) e[k] = value;
  }
  return e;
}

// A page of a workspace's log: its entries, the caller's sealed keys, and whether there's more.
export type LogPage = {
  entries: ServerEntry[];
  keys: Array<{epoch: number; sealed: string}>;
  more: boolean;
};

/**
 * Read a page of the log as the server sends it.
 *
 * @param r - The server's answer.
 * @returns The page.
 * @throws Malformed if a field is missing or of the wrong type.
 */
export function readLogPage(r: Record<string, unknown>): LogPage {
  return {
    entries: readers.listOf(r.entries, readServerEntry, 'entries'),
    keys: readers.listOf(
      r.keys ?? [],
      (v, what) => {
        const k = readers.rec(v, what);
        return {
          epoch: readers.num(k.epoch, `${what}.epoch`),
          sealed: readers.str(k.sealed, `${what}.sealed`),
        };
      },
      'keys'
    ),
    more: r.more === true,
  };
}

export type Entry =
  | {kind: 'control'; body: string; signature: string}
  | {
      kind: 'change';
      envelope: string;
      nonce: string;
      ciphertext: string;
      signature: string;
    };

// Applying stops at this entry; everything before it is saved.
export class StopApplying extends Error {}
// The log broke a rule only the server could have broken, or that devices must refuse: stop applying.
export class Unverifiable extends StopApplying {}
// A change written under content rules newer than this app knows: stop applying until the app is updated.
export class UpdateApp extends StopApplying {}
// No key for an epoch, though each page of the log comes with every key the user has: the server is withholding it.
export class MissingKey extends StopApplying {}
// A key copy that doesn't open with this account's keys: the keys were replaced on another device, or it's planted.
export class NotSealedToYou extends StopApplying {}

export const signControl = (
  body: Bytes,
  sk: Bytes
): Entry & {kind: 'control'} => ({
  kind: 'control',
  body: wire.b64e(body),
  signature: wire.b64e(
    sodium.crypto_sign_detached(wire.controlSigningInput(body), sk)
  ),
});

// One of this user's changes that didn't count, though the server was right to store it.
export type Attention = {
  seq: number;
  code: string;
  entityType: string;
  entityId: Bytes;
  action: string;
  payload: Bytes | null;
  clientTime: number;
};

// An accepted change by someone else to an entry this user added.
export type Touched = {
  seq: number;
  type: string;
  id: Bytes;
  action: string;
  author: Bytes;
  at: number;
  kind?: 'model' | 'debt' | 'paid-from';
}; // why it alerts: none, an entry of yours (review C.1.8)

export type Pending = {
  id: number;
  change_id: Bytes;
  entity_type: string;
  entity_id: Bytes;
  action: string;
  payload: Bytes;
  seen_seq: number;
  epoch: number;
  client_time: number;
};

/**
 * Read an outbox row: a change this device hasn't sent yet.
 *
 * @param r - The row, as SQLite gives it.
 * @returns The change.
 * @throws Malformed if a column is of the wrong type.
 */
export function readPending(r: Record<string, unknown>): Pending {
  return {
    id: readers.num(r.id, 'id'),
    change_id: readers.bytes(r.change_id, 'change_id'),
    entity_type: readers.str(r.entity_type, 'entity_type'),
    entity_id: readers.bytes(r.entity_id, 'entity_id'),
    action: readers.str(r.action, 'action'),
    payload: readers.bytes(r.payload, 'payload'),
    seen_seq: readers.num(r.seen_seq, 'seen_seq'),
    epoch: readers.num(r.epoch, 'epoch'),
    client_time: readers.num(r.client_time, 'client_time'),
  };
}

// A sealed copy of an epoch's key, opened with this user's exchange key and matched to the commitment its rotation signed.
export function openKey(
  wsId: Bytes,
  epoch: number,
  sealed: Bytes,
  commitment: Bytes,
  me: Me
): Bytes {
  let key: Bytes | null = null;
  for (const k of [{pk: me.exchangePk, sk: me.exchangeSk}, me.nextExchange]) {
    if (!k || key) continue;
    try {
      key = sodium.crypto_box_seal_open(sealed, k.pk, k.sk);
    } catch {
      // try the next
    }
  }
  if (!key)
    throw new NotSealedToYou(`the key for epoch ${epoch} isn't sealed to you`);
  if (!wire.equal(wire.keyCommitment(wsId, epoch, key), commitment)) {
    throw new Unverifiable(
      `the key for epoch ${epoch} doesn't match the one its rotation signed`
    );
  }
  return key;
}

export class Workspace {
  readonly id: Bytes;
  readonly hex: string;
  readonly db: Db;
  state: rules.State = rules.emptyState();
  private keys = new Map<number, Bytes>(); // checked against the signed commitments
  private offeredKeys = new Map<number, Bytes>(); // sealed copies from the server, not yet opened and checked
  private deviceSeqs = new Map<string, number>();
  appliedSeq = 0;
  private expectedCreateHash: Bytes | null;
  private unsentMemo: {at: number; list: Pending[]} | null = null;
  pending: () => Pending[] = () => []; // this device's unsent changes, oldest first: reads show them as if sent (build.md, Offline)
  private raw = false; // while applying the log, which is judged on the log alone

  constructor(id: Bytes, db: Db, expectedCreateHash: Bytes | null) {
    this.id = id;
    this.hex = wire.hex(id);
    this.db = db;
    this.expectedCreateHash = expectedCreateHash;
    // Control entries are few: replaying them rebuilds the state (they were all checked when first applied).
    for (const r of db.selectObjects(
      'select seq, body, signature from control order by seq'
    )) {
      this.state = rules.applyControl(
        this.state,
        readers.bytes(r.body),
        readers.bytes(r.signature),
        readers.num(r.seq)
      );
    }
    for (const r of db.selectObjects('select epoch, key from keys'))
      this.keys.set(readers.num(r.epoch), readers.bytes(r.key));
    for (const r of db.selectObjects('select device_id, last from device_seqs'))
      this.deviceSeqs.set(
        wire.hex(readers.bytes(r.device_id)),
        readers.num(r.last)
      );
    this.appliedSeq = Number(
      db.selectValue("select v from meta where k = 'applied_seq'") ?? 0
    );
  }

  private setMeta(k: string, v: number): void {
    this.db.exec({
      sql: 'insert or replace into meta values (?, ?)',
      bind: [k, v],
    });
  }

  // --- keys -----------------------------------------------------------------------------------------------

  offerKeys(sealed: Array<{epoch: number; sealed: string}>): void {
    for (const k of sealed)
      if (!this.keys.has(k.epoch))
        this.offeredKeys.set(k.epoch, wire.b64d(k.sealed));
  }

  // The key for an epoch, once its copy has opened and matched the commitment signed into create or rotate.
  key(epoch: number, me: Me): Bytes | null {
    const known = this.keys.get(epoch);
    if (known) return known;
    const sealed = this.offeredKeys.get(epoch);
    const commitment = this.state.keyCommitments.get(epoch);
    if (!sealed || !commitment) return null;
    const key = openKey(this.id, epoch, sealed, commitment, me);
    this.keys.set(epoch, key);
    this.offeredKeys.delete(epoch);
    this.db.exec({
      sql: 'insert or replace into keys values (?, ?)',
      bind: [epoch, key],
    });
    return key;
  }

  private keyMap(me: Me): Map<number, Bytes> {
    for (let e = 0; e <= this.state.epoch; e++) this.key(e, me);
    return this.keys;
  }

  // Every epoch's key, for sealing to a new member (D8) or to this user's replaced exchange key (D7).
  allKeys(me: Me): Map<number, Bytes> {
    const keys = this.keyMap(me);
    for (let e = 0; e <= this.state.epoch; e++)
      if (!keys.has(e)) throw new Unverifiable(`no key for epoch ${e}`);
    return keys;
  }

  // --- applying the log -----------------------------------------------------------------------------------

  // Apply a page of entries in one transaction. Returns this user's changes that didn't take effect, except those the
  // server should have refused (they're among serverProblems), and the control entries applied, for notifications.
  // Throws a StopApplying after saving everything before it.
  apply(
    entries: ServerEntry[],
    me: Me
  ): {
    attention: Attention[];
    control: Array<{seq: number; body: wire.Fields}>;
    touched: Touched[];
  } {
    this.unsentMemo = null;
    this.raw = true;
    try {
      return this.applyAll(entries, me);
    } finally {
      this.raw = false;
    }
  }

  private applyAll(
    entries: ServerEntry[],
    me: Me
  ): {
    attention: Attention[];
    control: Array<{seq: number; body: wire.Fields}>;
    touched: Touched[];
  } {
    const attention: Attention[] = [];
    const control: Array<{seq: number; body: wire.Fields}> = [];
    const touched: Touched[] = [];
    let stop = null as Error | null;
    const before = {
      state: this.state,
      appliedSeq: this.appliedSeq,
      deviceSeqs: new Map(this.deviceSeqs),
    };
    try {
      this.db.transaction(() => {
        for (const e of entries) {
          if (e.seq !== this.appliedSeq + 1) {
            stop = new Unverifiable(
              `the log skips from ${this.appliedSeq} to ${e.seq}`
            );
            return;
          }
          try {
            if (e.kind === 'control')
              control.push({seq: e.seq, body: this.applyControl(e)});
            else {
              const v = this.applyChange(e, me);
              if (
                v.env &&
                !v.serverFault &&
                v.code !== 'accept' &&
                wire.equal(readers.bytes(v.env.author), me.userId)
              ) {
                attention.push({
                  seq: e.seq,
                  code: v.code,
                  entityType: readers.str(v.env.entity_type),
                  entityId: readers.bytes(v.env.entity_id),
                  action: readers.str(v.env.action),
                  payload: v.payload ?? null,
                  clientTime: readers.num(v.env.client_time),
                });
              }
              const t =
                v.env && v.code === 'accept'
                  ? this.touchedMine(e.seq, v.env, me)
                  : null;
              if (t) touched.push(t);
            }
          } catch (err) {
            if (err instanceof StopApplying) {
              stop = err;
              return;
            }
            if (err instanceof wire.WireError) {
              stop = new Unverifiable(`entry ${e.seq} is malformed`); // bad base64 or a missing field
              return;
            }
            throw err;
          }
          this.appliedSeq = e.seq;
          this.setMeta('applied_seq', e.seq);
        }
      });
    } catch (err) {
      ({
        state: this.state,
        appliedSeq: this.appliedSeq,
        deviceSeqs: this.deviceSeqs,
      } = before); // the database rolled back
      this.bumpAll();
      throw err;
    }
    if (stop) throw stop;
    return {attention, control, touched};
  }

  // Someone else changed or deleted an entry this user added (build.md, Step 2: "your entry"), or added, changed or
  // deleted a spend or refund on an account of theirs (version 9; answers 10b, 15c).
  private touchedMine(seq: number, env: wire.Fields, me: Me): Touched | null {
    const type = readers.str(env.entity_type);
    if (
      type === 'workspace' &&
      env.action === 'update' &&
      !wire.equal(readers.bytes(env.author), me.userId) &&
      rules.may(this.state, wire.hex(me.userId), 'model', 'create')
    ) {
      // the month's day (version 23; 1a, PR 4)
      const [a, b] = [
        this.fieldsAt(type, readers.bytes(env.entity_id), seq - 1).fields,
        this.fieldsAt(type, readers.bytes(env.entity_id), seq).fields,
      ];
      if (!wire.same(a.days, b.days) || !wire.same(a.early, b.early))
        return {
          seq,
          type,
          id: readers.bytes(env.entity_id),
          action: 'update',
          author: readers.bytes(env.author),
          at: readers.num(env.client_time),
          kind: 'model',
        };
    }
    if (
      type === 'model' &&
      env.action === 'create' &&
      !wire.equal(readers.bytes(env.author), me.userId) &&
      rules.may(this.state, wire.hex(me.userId), 'model', 'create')
    ) {
      // a draft made live: other earners (2a, round 2)
      return {
        seq,
        type,
        id: readers.bytes(env.entity_id),
        action: 'create',
        author: readers.bytes(env.author),
        at: readers.num(env.client_time),
        kind: 'model',
      };
    }
    if (
      (type === 'debt' || type === 'settle') &&
      !wire.equal(readers.bytes(env.author), me.userId)
    ) {
      // version 16: one that names you (9a)
      const x = this.fieldsAt(
        type,
        readers.bytes(env.entity_id),
        env.action === 'delete' ? seq - 1 : seq
      ).fields;
      const named = [x.paid_by, x.paid_for, x.paid_to].some(
        u => u instanceof Uint8Array && wire.equal(u, me.userId)
      );
      return named
        ? {
            seq,
            type,
            id: readers.bytes(env.entity_id),
            action: readers.str(env.action),
            author: readers.bytes(env.author),
            at: readers.num(env.client_time),
            kind: 'debt',
          }
        : null;
    }
    if (
      !ALERTED_ENTRY_TYPES.includes(type) ||
      wire.equal(readers.bytes(env.author), me.userId)
    )
      return null;
    if (MEMBER_ACCOUNT_TYPES.includes(type)) {
      // transfers too (answer 23b)
      const x = this.fieldsAt(
        type,
        readers.bytes(env.entity_id),
        env.action === 'delete' ? seq - 1 : seq
      ).fields;
      const ctx = this.context();
      const mine = [x.account, x.from, x.to].some(
        a =>
          a instanceof Uint8Array &&
          ctx.member(a) &&
          wire.equal(ctx.member(a)!.owner, me.userId)
      );
      if (mine)
        return {
          seq,
          type,
          id: readers.bytes(env.entity_id),
          action: readers.str(env.action),
          author: readers.bytes(env.author),
          at: readers.num(env.client_time),
          kind: 'paid-from',
        };
    }
    if (env.action === 'create') return null;
    const made = this.creator(type, readers.bytes(env.entity_id));
    if (!made || !wire.equal(made.author, me.userId)) return null;
    return {
      seq,
      type,
      id: readers.bytes(env.entity_id),
      action: readers.str(env.action),
      author: readers.bytes(env.author),
      at: readers.num(env.client_time),
    };
  }

  // An entity's accepted changes that took effect, up to seq: a create after the first is accepted but ignored, even
  // once the entity is deleted, as apply() does.
  applied(
    type: string,
    id: Bytes,
    seq = Number.MAX_SAFE_INTEGER
  ): Array<{
    seq: number;
    action: string;
    fields: wire.Fields;
    author: Bytes;
    at: number;
  }> {
    const out = [];
    for (const c of this.db.selectObjects(
      "select seq, action, payload, author, client_time from changes where entity_type = ? and entity_id = ? and verdict = 'accept' and seq <= ? order by seq",
      [type, id, seq]
    )) {
      if (c.action === 'create' && out.length) continue;
      out.push({
        seq: readers.num(c.seq),
        action: readers.str(c.action),
        fields: c.payload ? wire.decode(readers.bytes(c.payload)) : {},
        author: readers.bytes(c.author),
        at: readers.num(c.client_time),
      });
    }
    return out;
  }

  // Every accepted change that took effect, oldest first: a create after an entity's first is left out, as applied()
  // does. History, every export and the console's copy read this (review A.9).
  history(): Array<{
    seq: number;
    author: Bytes;
    entity_type: string;
    entity_id: Bytes;
    action: string;
    payload: Bytes | null;
    client_time: number;
  }> {
    const made = new Set<string>();
    const out = [];
    for (const c of this.db.selectObjects(
      "select seq, author, entity_type, entity_id, action, payload, client_time from changes where verdict = 'accept' and entity_type is not null order by seq"
    )) {
      const row = {
        seq: readers.num(c.seq, 'seq'),
        author: readers.bytes(c.author, 'author'),
        entity_type: readers.str(c.entity_type, 'entity_type'),
        entity_id: readers.bytes(c.entity_id, 'entity_id'),
        action: readers.str(c.action, 'action'),
        payload: readers.nullable(readers.bytes)(c.payload, 'payload'),
        client_time: readers.num(c.client_time, 'client_time'),
      };
      const k = `${row.entity_type}:${wire.hex(row.entity_id)}`;
      if (row.action === 'create' && made.has(k)) continue;
      made.add(k);
      out.push(row);
    }
    return out;
  }

  // Every live record by type, as the screens see them: this device's unsent changes included (review A.9).
  records(): Array<[string, Array<{id: Bytes; fields: wire.Fields}>]> {
    const types = new Set([
      ...this.db
        .selectObjects('select distinct entity_type from entities')
        .map(r => readers.str(r.entity_type)),
      ...this.unsent().map(p => p.entity_type),
    ]);
    return [...types].toSorted().map(t => [t, this.entities(t)]);
  }

  // An entity's fields as they stood at seq, and whether it was live then.
  fieldsAt(
    type: string,
    id: Bytes,
    seq: number
  ): {fields: wire.Fields; live: boolean} {
    let fields: wire.Fields = {};
    let live = false;
    for (const c of this.applied(type, id, seq)) {
      live = c.action !== 'delete';
      fields = {...fields, ...c.fields};
    }
    return {fields, live};
  }

  // What a member last did to an entity, as the log has it: an alert's claim is checked against this (review A.15).
  lastActionBy(type: string, id: Bytes, author: Bytes): string | null {
    return (
      readers.opt(readers.str)(
        this.db.selectValue(
          "select action from changes where entity_type = ? and entity_id = ? and author = ? and verdict = 'accept' order by seq desc limit 1",
          [type, id, author]
        )
      ) ?? null
    );
  }

  // The last accepted change to an entity after seq: who made it, when, and what it did.
  lastChangeAfter(
    type: string,
    id: Bytes,
    seq: number
  ): {author: Bytes; at: number; action: string; seq: number} | null {
    const r = this.db.selectObject(
      "select author, client_time, action, seq from changes where entity_type = ? and entity_id = ? and verdict = 'accept' and seq > ? and action <> 'create' order by seq desc limit 1",
      [type, id, seq]
    );
    return r
      ? {
          author: readers.bytes(r.author),
          at: readers.num(r.client_time),
          action: readers.str(r.action),
          seq: readers.num(r.seq),
        }
      : null;
  }

  // Who added each of a type, and when: one query for all of them.
  creators(
    type: string
  ): Map<string, {author: Bytes; at: number; seq: number}> {
    const rows = this.db.selectObjects(
      "select entity_id, author, client_time, min(seq) as seq from changes where entity_type = ? and action = 'create' and verdict = 'accept' group by entity_id",
      [type]
    );
    return new Map(
      rows.map(r => [
        wire.hex(readers.bytes(r.entity_id)),
        {
          author: readers.bytes(r.author),
          at: readers.num(r.client_time),
          seq: readers.num(r.seq),
        },
      ])
    );
  }

  creator(
    type: string,
    id: Bytes
  ): {author: Bytes; at: number; seq: number} | null {
    const r = this.db.selectObject(
      "select author, client_time, seq from changes where entity_type = ? and entity_id = ? and action = 'create' and verdict = 'accept' order by seq limit 1",
      [type, id]
    );
    return r
      ? {
          author: readers.bytes(r.author),
          at: readers.num(r.client_time),
          seq: readers.num(r.seq),
        }
      : null;
  }

  private applyControl(e: ServerEntry): wire.Fields {
    const body = wire.b64d(e.body);
    const signature = wire.b64d(e.signature);
    let next: rules.State;
    try {
      next = rules.applyControl(this.state, body, signature, e.seq);
    } catch (err) {
      if (err instanceof rules.Invalid)
        throw new Unverifiable(
          `control entry ${e.seq} is invalid (${err.code})`
        );
      throw err;
    }
    const fields = wire.decode(body);
    if (
      fields.type === 'create' &&
      this.expectedCreateHash &&
      !wire.equal(next.createHash!, this.expectedCreateHash)
    ) {
      throw new Unverifiable(
        "this isn't the workspace the invite link was for"
      );
    }
    if (fields.type === 'create' && !wire.equal(next.workspaceId, this.id))
      throw new Unverifiable('this log belongs to another workspace');
    this.db.exec({
      sql: 'insert into control values (?, ?, ?)',
      bind: [e.seq, body, signature],
    });
    this.state = next;
    return fields;
  }

  // serverFault: the change breaks a rule the server checks (rules 1-3, or a replay), so it shouldn't have stored it.
  private applyChange(
    e: ServerEntry,
    me: Me
  ): {code: string; env?: wire.Fields; payload?: Bytes; serverFault: boolean} {
    const envelope = wire.b64d(e.envelope);
    const nonce = wire.b64d(e.nonce);
    const ciphertext = wire.b64d(e.ciphertext);
    const record = (
      code: string,
      env?: wire.Fields,
      payload?: Bytes,
      serverFault = false
    ) => {
      this.db.exec({
        sql: `insert into changes (seq, change_id, author, device_id, entity_type, entity_id, action, payload, seen_seq, epoch,
              client_time, verdict, server_fault) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        bind: [
          e.seq,
          readers.opt(readers.bytes)(env?.change_id) ?? null,
          readers.opt(readers.bytes)(env?.author) ?? null,
          readers.opt(readers.bytes)(env?.device_id) ?? null,
          readers.opt(readers.str)(env?.entity_type) ?? null,
          readers.opt(readers.bytes)(env?.entity_id) ?? null,
          readers.opt(readers.str)(env?.action) ?? null,
          payload ?? null,
          readers.opt(readers.num)(env?.seen_seq) ?? null,
          readers.opt(readers.num)(env?.epoch) ?? null,
          readers.opt(readers.num)(env?.client_time) ?? null,
          code,
          serverFault ? 1 : 0,
        ],
      });
      return {code, env, payload, serverFault};
    };

    // Rules 1-3. A correct server never stores a change that breaks them; if one appears, skip it (it keeps its seq).
    let change: rules.Change;
    try {
      const queued = !Object.hasOwn(wire.decode(envelope), 'device_seq');
      change = rules.checkChange(
        this.state,
        envelope,
        nonce,
        ciphertext,
        wire.b64d(e.signature),
        e.seq,
        d => this.deviceSeqs.get(d) ?? 0,
        queued,
        RULES_VERSION
      );
    } catch (err) {
      if (err instanceof rules.NewerRules) throw new UpdateApp(err.message);
      if (err instanceof rules.Invalid || err instanceof wire.WireError)
        return record(
          err instanceof rules.Invalid ? err.code : 'malformed',
          undefined,
          undefined,
          true
        );
      throw err;
    }
    const env = change.envelope;
    if (
      this.db.selectValue(
        "select 1 from changes where change_id = ? and verdict = 'accept'",
        [change.changeId]
      )
    ) {
      return record('replayed', env, undefined, true);
    }
    const epoch = readers.num(env.epoch);
    const key = this.key(epoch, me);
    if (!key) throw new MissingKey(`no key for epoch ${epoch}`);
    if (change.deviceSeq !== null) {
      this.deviceSeqs.set(change.deviceId, change.deviceSeq);
      this.db.exec({
        sql: 'insert or replace into device_seqs values (?, ?)',
        bind: [readers.bytes(env.device_id), change.deviceSeq],
      });
    }

    // Rule 4: content.
    let payload: wire.Fields;
    let plain: Bytes;
    try {
      plain = f.aeadOpen(key, wire.concat(nonce, ciphertext), envelope);
      payload = wire.decode(plain);
    } catch {
      return record('unreadable', env); // signed by the author's device, so not the server's doing
    }
    const type = readers.str(env.entity_type);
    const entityId = readers.bytes(env.entity_id);
    const existing = this.existing(type, entityId);
    const problem = contentProblem(
      this.hex,
      type,
      wire.hex(entityId),
      readers.str(env.action),
      payload,
      existing,
      readers.num(env.rules),
      this.context(readers.bytes(env.author))
    );
    if (problem) return record(problem, env, plain);

    this.bump(type); // what entities() kept of this type is out of date
    if (env.action === 'create') {
      if (existing.exists) return record('accept', env, plain); // already exists: a duplicate (recurring occurrence, mirror), ignored
      this.db.exec({
        sql: 'insert into entities (entity_type, entity_id, created_seq) values (?, ?, ?)',
        bind: [type, entityId, e.seq],
      });
    }
    if (env.action === 'delete' || env.action === 'restore') {
      this.db.exec({
        sql: 'update entities set deleted = ? where entity_type = ? and entity_id = ?',
        bind: [env.action === 'delete' ? 1 : 0, type, entityId],
      });
    }
    for (const [name, value] of Object.entries(payload)) {
      const prior = this.db.selectObject(
        'select seq, device_id from fields where entity_type = ? and entity_id = ? and field = ?',
        [type, entityId, name]
      );
      // Neither author had seen the other's edit: last write wins, and the entity is flagged for review.
      if (
        prior &&
        readers.num(env.seen_seq) < readers.num(prior.seq) &&
        wire.hex(readers.bytes(prior.device_id)) !== change.deviceId
      ) {
        this.db.exec({
          sql: 'update entities set conflict = 1 where entity_type = ? and entity_id = ?',
          bind: [type, entityId],
        });
      }
      this.db.exec({
        sql: 'insert or replace into fields values (?, ?, ?, ?, ?, ?)',
        bind: [
          type,
          entityId,
          name,
          wire.encode({v: value}),
          e.seq,
          readers.bytes(env.device_id),
        ],
      });
    }
    return record('accept', env, plain);
  }

  // --- reading --------------------------------------------------------------------------------------------

  existing(type: string, id: Bytes): Existing {
    const e = this.entity(type, id);
    return {exists: !!e, deleted: !!e?.deleted, fields: e?.fields};
  }

  // The personal accounts a member lets this household use: their profile's list, if they have one.
  profileAccounts(userId: Bytes): wire.Fields[] {
    return wire.fieldsList(
      this.entity('profile', userId)?.fields.accounts ?? []
    );
  }

  entity(
    type: string,
    id: Bytes
  ): {
    fields: wire.Fields;
    deleted: boolean;
    conflict: boolean;
    pending?: boolean;
  } | null {
    const row = this.db.selectObject(
      'select deleted, conflict from entities where entity_type = ? and entity_id = ?',
      [type, id]
    );
    let e: ReturnType<Workspace['entity']> = null;
    if (row) {
      const fields: wire.Fields = {};
      for (const r of this.db.selectObjects(
        'select field, value from fields where entity_type = ? and entity_id = ?',
        [type, id]
      )) {
        fields[readers.str(r.field)] = wire.decodeStored(
          readers.bytes(r.value)
        ).v;
      }
      e = {fields, deleted: !!row.deleted, conflict: !!row.conflict};
    }
    for (const p of this.unsent())
      if (p.entity_type === type && wire.equal(p.entity_id, id))
        e = unsentOnto(e, p);
    return e;
  }

  // Unsent changes the log doesn't hold yet (one whose send lost its answer leaves the outbox at the next pull).
  // Kept until the outbox changes (forgetUnsent) or the log moves: every read asks, and an import's batch is 500 changes.
  unsent(): Pending[] {
    if (this.raw) return [];
    if (this.unsentMemo?.at === this.appliedSeq) return this.unsentMemo.list;
    const list = this.pending().filter(
      p =>
        !this.db.selectValue('select 1 from changes where change_id = ?', [
          p.change_id,
        ])
    );
    this.unsentMemo = {at: this.appliedSeq, list};
    return list;
  }

  forgetUnsent(): void {
    this.unsentMemo = null;
    this.bumpAll();
  }

  // One more change written here: added to what's kept, not read again with the rest (review C.4.5).
  addUnsent(p: Pending): void {
    if (this.unsentMemo?.at === this.appliedSeq)
      this.unsentMemo = {
        at: this.appliedSeq,
        list: [...this.unsentMemo.list, p],
      };
    else this.unsentMemo = null;
    this.bump(p.entity_type);
  }

  // Bumped by every write to the entities, a rollback and every outbox change: entities() keeps its answer until then.
  // Each type has its own count too, so a spend doesn't throw away what's kept of rules (review C.4.5).
  private gen = 0;
  private all = 0;
  private gens = new Map<string, number>();
  get version(): number {
    return this.gen;
  }
  // A type's version: changes only when something of that type may have.
  typeVersion(type: string): string {
    return `${this.all}.${this.gens.get(type) ?? 0}`;
  }
  private bump(type: string): void {
    this.gen++;
    this.gens.set(type, (this.gens.get(type) ?? 0) + 1);
  }
  private bumpAll(): void {
    this.gen++;
    this.all++;
  }
  private kept = new Map<
    string,
    {
      gen: string;
      list: Array<{id: Bytes; fields: wire.Fields; conflict: boolean}>;
    }
  >();

  // Who last set a field, and when: its change's own time, as the author's device gave it.
  fieldChange(
    type: string,
    id: Bytes,
    field: string
  ): {author: Bytes; at: number} | null {
    const r = this.db.selectObject(
      'select c.author, c.client_time from fields f join changes c on c.seq = f.seq where f.entity_type = ? and f.entity_id = ? and f.field = ?',
      [type, id, field]
    );
    return r
      ? {author: readers.bytes(r.author), at: readers.num(r.client_time)}
      : null;
  }

  // Every entity of a type that isn't deleted, oldest first.
  entities(type: string): Array<{
    id: Bytes;
    fields: wire.Fields;
    conflict: boolean;
    pending?: boolean;
  }> {
    const key = this.raw ? `raw ${type}` : type; // while applying, the log alone: unsent changes left out
    const k = this.kept.get(key);
    if (k?.gen === this.typeVersion(type)) return [...k.list];
    const list = this.readEntities(type);
    this.kept.set(key, {gen: this.typeVersion(type), list});
    return [...list];
  }

  private readEntities(type: string): Array<{
    id: Bytes;
    fields: wire.Fields;
    conflict: boolean;
    pending?: boolean;
  }> {
    const out = new Map<
      string,
      {id: Bytes; fields: wire.Fields; deleted: false; conflict: boolean}
    >();
    const rows = this.db.selectObjects(
      `select e.entity_id, e.conflict, f.field, f.value from entities e left join fields f on f.entity_type = e.entity_type and f.entity_id = e.entity_id
       where e.entity_type = ? and e.deleted = 0 order by e.created_seq`,
      [type]
    );
    for (const r of rows) {
      const k = wire.hex(readers.bytes(r.entity_id));
      let e = out.get(k);
      if (!e)
        out.set(
          k,
          (e = {
            id: readers.bytes(r.entity_id),
            fields: {},
            deleted: false,
            conflict: !!r.conflict,
          })
        );
      if (r.field != null)
        e.fields[readers.str(r.field)] = wire.decodeStored(
          readers.bytes(r.value)
        ).v;
    }
    const all: Map<
      string,
      {
        id: Bytes;
        fields: wire.Fields;
        deleted: boolean;
        conflict: boolean;
        pending?: boolean;
      }
    > = out;
    for (const p of this.unsent()) {
      if (p.entity_type !== type) continue;
      const k = wire.hex(p.entity_id);
      if (
        !all.has(k) &&
        p.action === 'create' &&
        this.db.selectValue(
          'select 1 from entities where entity_type = ? and entity_id = ?',
          [type, p.entity_id]
        )
      )
        continue; // deleted already
      const e = unsentOnto(all.get(k) ?? null, p);
      if (e) all.set(k, {...e, id: p.entity_id});
    }
    return [...all.values()].filter(e => !e.deleted);
  }

  // Live entries of every entry type, oldest first.
  // The workspace's own record's fields (review C.1.7).
  record(): wire.Fields | undefined {
    return this.entity('workspace', this.id)?.fields;
  }

  liveEntries(): Array<{
    type: string;
    id: Bytes;
    fields: wire.Fields;
    pending?: boolean;
  }> {
    return ENTRY_TYPES.flatMap(type =>
      this.entities(type).map(e => ({type, ...e}))
    );
  }

  // Members' accounts by ID, with whose they are: rebuilt only when a profile changes (review C.4.5).
  private memberIndex: {
    v: string;
    map: Map<string, {owner: Bytes; fields: wire.Fields}>;
  } | null = null;
  private memberAccounts(): Map<string, {owner: Bytes; fields: wire.Fields}> {
    const v = `${this.raw}|${this.typeVersion('profile')}`;
    if (this.memberIndex?.v !== v) {
      const map = new Map<string, {owner: Bytes; fields: wire.Fields}>();
      for (const p of this.entities('profile'))
        for (const x of wire.fieldsList(p.fields.accounts ?? []))
          if (!map.has(wire.hex(readers.bytes(x.id))))
            map.set(wire.hex(readers.bytes(x.id)), {owner: p.id, fields: x});
      this.memberIndex = {v, map};
    }
    return this.memberIndex.map;
  }

  // ponytail: every question reads all live entries; a running total per account if workspaces grow large.
  // author: who wrote the change being checked (version 16's debts), when known.
  context(author: Bytes | null = null): Context {
    let live: ReturnType<Workspace['liveEntries']> | null = null; // once per context: each change gets a new one
    let named: Bytes[] | null = null; // the budget heads live spends, refunds and moves name
    const used = () =>
      (named ??= [
        ...(live ??= this.liveEntries()),
        ...this.entities('move').map(e => ({type: 'move', ...e})),
      ].flatMap(e => headEffects(e.type, e.fields).map(([h]) => h)));
    const on = (a: Bytes) =>
      (live ??= this.liveEntries()).flatMap(e =>
        effects(e.type, e.fields)
          .filter(([x]) => wire.equal(x, a))
          .map(([, n]) => ({n, date: readers.str(e.fields.date)}))
      );
    return {
      account: id => this.entity('account', id),
      moved: a => on(a).reduce((sum, x) => sum + x.n, 0),
      firstEntry: a =>
        on(a)
          .map(x => x.date)
          .toSorted()[0] ?? null,
      isMember: u => rules.isMember(this.state, wire.hex(u)),
      member: id => this.memberAccounts().get(wire.hex(id)) ?? null,
      entry: id => {
        for (const type of ENTRY_TYPES) {
          const e = this.entity(type, id);
          if (e && !e.deleted) return {type, fields: e.fields};
        }
        return null;
      },
      members: () =>
        [...this.state.members]
          .filter(([, m]) => m.active)
          .map(([u]) => wire.fromHex(u)),
      workspace: () => this.entity('workspace', this.id)?.fields ?? null,
      group: id => this.entity('group', id),
      head: id => this.entity('head', id),
      headUsed: id => used().some(h => wire.equal(h, id)),
      groupHasHeads: id =>
        this.entities('head').some(h =>
          wire.equal(readers.bytes(h.fields.group), id)
        ),
      leftover: month =>
        this.entities('leftover').some(l => l.fields.month === month),
      homeHead: (household, currency) =>
        this.entities('head').find(
          h =>
            h.fields.kind === HOME_KIND &&
            wire.equal(readers.bytes(h.fields.household), household) &&
            h.fields.currency === currency
        )?.id ?? null,
      share: (head, month) =>
        this.entities('share').some(
          x =>
            wire.equal(readers.bytes(x.fields.head), head) &&
            x.fields.month === month
        ),
      held: (head, account) =>
        this.entities('held').some(
          x =>
            wire.equal(readers.bytes(x.fields.head), head) &&
            wire.equal(readers.bytes(x.fields.account), account)
        ),
      holds: (account, rulesVersion) =>
        [...this.holdings(rulesVersion).entries()].some(
          ([k, n]) => n !== 0 && k.startsWith(wire.hex(account))
        ),
      headNamed: head =>
        ['transfer', 'held'].some(t =>
          this.entities(t).some(
            x =>
              x.fields.head !== undefined &&
              wire.equal(readers.bytes(x.fields.head), head)
          )
        ),
      emiFor: (loan, due) =>
        this.entities('emi').find(
          x =>
            x.fields.due === due &&
            wire.equal(readers.bytes(x.fields.loan), loan)
        )?.id ?? null,
      importRec: id => this.entity('import', id)?.fields ?? null,
      columnsFor: account =>
        this.entities('columns').find(x =>
          wire.equal(readers.bytes(x.fields.account), account)
        )?.id ?? null,
      author,
      isEarner: u => rules.isEarner(this.state, wire.hex(u)),
      settles: t =>
        this.entities('settle').some(
          x =>
            x.fields.transfer instanceof Uint8Array &&
            wire.equal(x.fields.transfer, t)
        ),
      may: (u, type) => rules.may(this.state, wire.hex(u), type, 'create'),
      rule: id => this.entity('rule', id),
      due: id => this.entity('due', id)?.fields ?? null,
      occurrenceId: f.occurrenceId,
      statementId: f.statementId,
      draftHeadId: f.draftHeadId,
    };
  }

  // What each account holds for each long-term head: foldHoldings (content.ts), over the live entries it reads, each with
  // the seq that made it (unsent: last).
  holdings(rulesVersion = RULES_VERSION): Holdings {
    const seqs = new Map(
      this.db
        .selectObjects(
          "select entity_id, min(seq) as s from changes where action = 'create' and verdict = 'accept' group by entity_type, entity_id"
        )
        .map(r => [
          wire.hex(readers.bytes(r.entity_id, 'entity_id')),
          readers.num(r.s, 's'),
        ])
    );
    const items = HELD_ORDER.flatMap(type =>
      this.entities(type).map(e => ({
        type,
        fields: e.fields,
        seq: seqs.get(wire.hex(e.id)) ?? Infinity,
      }))
    );
    return foldHoldings(
      items,
      id => this.entity('account', id)?.fields,
      id => this.entity('head', id)?.fields,
      rulesVersion
    );
  }

  // Changes the server stored but that broke rules 1-3: it misbehaved (protocol.md, Detecting tampering).
  serverProblems(): Array<{
    seq: number;
    verdict: string;
    author: Bytes | null;
  }> {
    return this.db
      .selectObjects(
        'select seq, verdict, author from changes where server_fault = 1 order by seq'
      )
      .map(r => ({
        seq: readers.num(r.seq, 'seq'),
        verdict: readers.str(r.verdict, 'verdict'),
        author: readers.nullable(readers.bytes)(r.author, 'author'),
      }));
  }

  lastDeviceSeq(deviceId: Bytes): number {
    return this.deviceSeqs.get(wire.hex(deviceId)) ?? 0;
  }

  // --- writing --------------------------------------------------------------------------------------------

  control(
    me: Me,
    type: string,
    fields: wire.Fields
  ): Entry & {kind: 'control'} {
    const listed = this.state.members.get(wire.hex(me.userId))?.identityPk;
    const signer =
      me.nextIdentity && listed && wire.equal(listed, me.nextIdentity.pk)
        ? me.nextIdentity.sk
        : me.identitySk;
    const body = wire.encode({
      v: 1,
      type,
      workspace_id: this.id,
      signer: me.userId,
      time: Date.now(),
      prev: this.state.lastHash!,
      ...fields,
    });
    return signControl(body, signer);
  }

  // deviceSeq null: queued on the server to be released later, which has none (protocol.md).
  change(me: Me, p: Pending, deviceSeq: number | null): Entry {
    const key = this.key(p.epoch, me);
    if (!key) throw new Unverifiable(`no key for epoch ${p.epoch}`);
    const envelope = wire.encode({
      v: 1,
      rules: RULES_VERSION,
      change_id: p.change_id, // kept across retries: if a send's answer was lost, the log already has it
      workspace_id: this.id,
      entity_type: p.entity_type,
      entity_id: p.entity_id,
      action: p.action,
      author: me.userId,
      device_id: me.deviceId,
      ...(deviceSeq === null ? {} : {device_seq: deviceSeq}),
      epoch: p.epoch,
      seen_seq: p.seen_seq,
      client_time: p.client_time,
    });
    const box = f.aeadBox(key, p.payload, envelope);
    const nonce = box.subarray(0, 24);
    const ciphertext = box.subarray(24);
    const signature = sodium.crypto_sign_detached(
      wire.changeSigningInput(envelope, nonce, ciphertext),
      me.deviceSignSk
    );
    return {
      kind: 'change',
      envelope: wire.b64e(envelope),
      nonce: wire.b64e(nonce),
      ciphertext: wire.b64e(ciphertext),
      signature: wire.b64e(signature),
    };
  }
}

// An entity's state, as an unsent change reads and leaves it.
type Onto = {
  fields: wire.Fields;
  deleted: boolean;
  conflict: boolean;
  pending?: boolean;
};

// An entity as an unsent change would leave it.
function unsentOnto(e: Onto | null, p: Pending): Onto | null {
  const sent = wire.decodeStored(p.payload); // this device's own bytes (review C.4.12)
  if (p.action === 'create')
    return e ?? {fields: sent, deleted: false, conflict: false, pending: true};
  if (!e) return null;
  if (p.action === 'delete') return {...e, deleted: true};
  if (p.action === 'restore')
    return {...e, deleted: false, fields: {...e.fields, ...sent}};
  return {...e, fields: {...e.fields, ...sent}};
}
