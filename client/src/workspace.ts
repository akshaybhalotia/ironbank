// The log of one workspace on this device. The code verifies each entry from
// `create` on, decrypts the changes and applies them in seq order (protocol.md,
// "The workspace log"). It also builds the entries that this device sends.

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

// The signed-in user and this device. The code needs them to apply and write
// entries.
export type Me = {
  userId: Bytes;
  deviceId: Bytes;
  deviceSignSk: Bytes;
  identityPk: Bytes;
  identitySk: Bytes;
  exchangePk: Bytes;
  exchangeSk: Bytes;
  // During the replacement of the keys of the account (D7), new keys come
  // sealed to `nextExchange`. A workspace that has the `replace-keys` entry
  // accepts entries that `nextIdentity` signs.
  nextExchange?: {pk: Bytes; sk: Bytes};
  nextIdentity?: {pk: Bytes; sk: Bytes};
};

// A log entry as the server sends it, with bytes in base64url.
// The reader does not keep a field that is not text. Thus, where the code
// applies the entry, the decode of that field causes a WireError, as for a
// missing field.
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
 * @returns The text, or undefined if it is not text.
 */
function text(x: unknown): string | undefined {
  return typeof x === 'string' ? x : undefined;
}

/**
 * Read a log entry as the server sends it.
 *
 * The function does not throw. The code finds the problems of an entry when it
 * applies the entry. There, the checks of the log tell what the server did (a
 * malformed change, or a log that the device cannot verify). This is the same
 * as before the code read entries with checks.
 *
 * @param v - The value.
 * @returns The entry. A seq that is not a number is NaN, which no log has as
 * its next seq. The entry does not keep a field that is not text.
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

// A page of the log of a workspace: its entries, the sealed keys of the caller,
// and if there are more entries.
export type LogPage = {
  entries: ServerEntry[];
  keys: Array<{epoch: number; sealed: string}>;
  more: boolean;
};

/**
 * Read a page of the log as the server sends it.
 *
 * @param r - The response of the server.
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

/**
 * The code does not apply this entry or the entries after it. It saves all the
 * entries before it.
 */
export class StopApplying extends Error {}
/**
 * The log broke a rule that only the server can break, or a rule that devices
 * must refuse. The code stops and does not apply more entries.
 */
export class Unverifiable extends StopApplying {}
/**
 * A change that follows content rules newer than this app knows. The code does
 * not apply more entries until the app gets an update.
 */
export class UpdateApp extends StopApplying {}
/**
 * There is no key for an epoch, but each page of the log comes with all the
 * keys that the user has. Thus the server does not give the key.
 */
export class MissingKey extends StopApplying {}
/**
 * A copy of a key that does not open with the keys of this account. A different
 * device replaced the keys, or an attacker added the copy.
 */
export class NotSealedToYou extends StopApplying {}

/**
 * Sign the body of a control entry, and make the entry to send.
 *
 * @param body - The body, as canonical CBOR.
 * @param sk - The private identity key that signs.
 * @returns The control entry, with its bytes in base64url.
 */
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

// A change of this user that did not take effect, but that the server was
// correct to store.
export type Attention = {
  seq: number;
  code: string;
  entityType: string;
  entityId: Bytes;
  action: string;
  payload: Bytes | null;
  clientTime: number;
};

// An accepted change by a different member to an entry that this user added.
export type Touched = {
  seq: number;
  type: string;
  id: Bytes;
  action: string;
  author: Bytes;
  at: number;
  // Why it causes a notification. If there is no kind, it is an entry of yours
  // (review C.1.8).
  kind?: 'model' | 'debt' | 'paid-from';
};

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
 * Read an outbox row: a change that this device did not send yet.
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

/**
 * Open the sealed copy of the key of an epoch, and compare the key with the
 * commitment that its rotation signed.
 *
 * The function opens the copy with the exchange key of this user. It tries the
 * next exchange key (D7) too, if there is one.
 *
 * @param wsId - The ID of the workspace.
 * @param epoch - The epoch.
 * @param sealed - The sealed copy of the key.
 * @param commitment - The commitment that the rotation signed.
 * @param me - The user and this device.
 * @returns The key.
 * @throws NotSealedToYou if no exchange key of this user opens the copy.
 * @throws Unverifiable if the key does not agree with the commitment.
 */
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
      // Try the next key.
    }
  }
  if (!key)
    throw new NotSealedToYou(`the key for epoch ${epoch} is not sealed to you`);
  if (!wire.equal(wire.keyCommitment(wsId, epoch, key), commitment)) {
    throw new Unverifiable(
      `the key for epoch ${epoch} does not match the one its rotation signed`
    );
  }
  return key;
}

/** The log of one workspace on this device, and the records that it makes. */
export class Workspace {
  readonly id: Bytes;
  readonly hex: string;
  readonly db: Db;
  state: rules.State = rules.emptyState();
  // The keys, checked against the signed commitments.
  private keys = new Map<number, Bytes>();
  // Sealed copies from the server, which the code did not open and check yet.
  private offeredKeys = new Map<number, Bytes>();
  private deviceSeqs = new Map<string, number>();
  appliedSeq = 0;
  private expectedCreateHash: Bytes | null;
  private unsentMemo: {at: number; list: Pending[]} | null = null;
  /**
   * Get the unsent changes of this device, the oldest first.
   *
   * Reads show them as if the device sent them (build.md, "Offline").
   *
   * @returns The unsent changes.
   */
  pending: () => Pending[] = () => [];
  // True while the code applies the log. The verdict on the log uses only the
  // log.
  private raw = false;

  /**
   * Open a workspace from its database on this device.
   *
   * @param id - The ID of the workspace.
   * @param db - The database of the workspace.
   * @param expectedCreateHash - The hash of the `create` entry that the invite
   * link gives, or null.
   * @throws Malformed if a column has an incorrect type.
   */
  constructor(id: Bytes, db: Db, expectedCreateHash: Bytes | null) {
    this.id = id;
    this.hex = wire.hex(id);
    this.db = db;
    this.expectedCreateHash = expectedCreateHash;
    // There are not many control entries. Thus the code applies them again to
    // make the state again. The code checked all of them when it first applied
    // them.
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

  /**
   * Save a number in the `meta` table.
   *
   * @param k - The name.
   * @param v - The number.
   */
  private setMeta(k: string, v: number): void {
    this.db.exec({
      sql: 'insert or replace into meta values (?, ?)',
      bind: [k, v],
    });
  }

  // --- keys ------------------------------------------------------------------

  /**
   * Keep the sealed copies of keys from the server, for the epochs that do not
   * have a key yet.
   *
   * @param sealed - The sealed copies by epoch, in base64url.
   * @throws WireError if a copy is not base64url.
   */
  offerKeys(sealed: Array<{epoch: number; sealed: string}>): void {
    for (const k of sealed)
      if (!this.keys.has(k.epoch))
        this.offeredKeys.set(k.epoch, wire.b64d(k.sealed));
  }

  /**
   * Get the key for an epoch.
   *
   * The function gives the key only after its copy opened and agreed with the
   * commitment that the `create` or `rotate` entry signed.
   *
   * @param epoch - The epoch.
   * @param me - The user and this device.
   * @returns The key, or null if there is no sealed copy or no commitment for
   * the epoch.
   * @throws NotSealedToYou if no exchange key of this user opens the copy.
   * @throws Unverifiable if the key does not agree with the commitment.
   */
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

  /**
   * Get the keys of all the epochs that the code can open.
   *
   * @param me - The user and this device.
   * @returns The keys by epoch. Some epochs can be missing.
   * @throws NotSealedToYou if no exchange key of this user opens a copy.
   * @throws Unverifiable if a key does not agree with its commitment.
   */
  private keyMap(me: Me): Map<number, Bytes> {
    for (let e = 0; e <= this.state.epoch; e++) this.key(e, me);
    return this.keys;
  }

  /**
   * Get the key of each epoch, to seal the keys to a new member (D8) or to the
   * replaced exchange key of this user (D7).
   *
   * @param me - The user and this device.
   * @returns The keys by epoch.
   * @throws Unverifiable if an epoch has no key, or if a key does not agree
   * with its commitment.
   * @throws NotSealedToYou if no exchange key of this user opens a copy.
   */
  allKeys(me: Me): Map<number, Bytes> {
    const keys = this.keyMap(me);
    for (let e = 0; e <= this.state.epoch; e++)
      if (!keys.has(e)) throw new Unverifiable(`no key for epoch ${e}`);
    return keys;
  }

  // --- apply the log ---------------------------------------------------------

  /**
   * Apply a page of entries in one transaction.
   *
   * @param entries - The entries, in seq order.
   * @param me - The user and this device.
   * @returns These lists:
   * - `attention`: the changes of this user that did not take effect. The list
   *   does not include the changes that the server should have refused.
   *   `serverProblems` has those changes.
   * - `control`: the control entries that the code applied, for notifications.
   * - `touched`: the accepted changes by other members that cause a
   *   notification for this user.
   * @throws StopApplying after the function saves all the entries before it.
   */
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

  /**
   * Apply a page of entries in one transaction, while `raw` is true.
   *
   * If the transaction throws, the function puts back the state from before
   * the page.
   *
   * @param entries - The entries, in seq order.
   * @param me - The user and this device.
   * @returns The lists that `apply()` gives.
   * @throws StopApplying after the function saves all the entries before it.
   */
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
              // bad base64 or a missing field
              stop = new Unverifiable(`entry ${e.seq} is malformed`);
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
      } = before); // the database canceled the transaction
      this.bumpAll();
      throw err;
    }
    if (stop) throw stop;
    return {attention, control, touched};
  }

  /**
   * Find if an accepted change causes a notification for this user.
   *
   * These changes by a different member cause a notification:
   * - a change or a delete of an entry that this user added (build.md, Step 2:
   *   "your entry"). This is version 9, answers 10b and 15c.
   * - an add, a change or a delete of a spend, a refund or a transfer on an
   *   account of this user (answer 23b).
   * - a change of `days` or `early` on the workspace record, or a new model by
   *   an earner, if this user can make models (kind `model`).
   * - a debt or a settle entry that names this user (kind `debt`).
   *
   * @param seq - The position of the change in the log.
   * @param env - The envelope of the change.
   * @param me - The user and this device.
   * @returns The data for the notification, or null if the change does not
   * cause a notification for this user.
   * @throws Malformed if a field has an incorrect type.
   */
  private touchedMine(seq: number, env: wire.Fields, me: Me): Touched | null {
    const type = readers.str(env.entity_type);
    if (
      type === 'workspace' &&
      env.action === 'update' &&
      !wire.equal(readers.bytes(env.author), me.userId) &&
      rules.may(this.state, wire.hex(me.userId), 'model', 'create')
    ) {
      // the month's day (version 23, 1a, PR 4)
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
      // a draft made live, for the other earners (2a, round 2)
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
      // version 16: a debt or a settle entry that names you (9a)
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
      // also transfers (answer 23b)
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

  /**
   * Get the accepted changes to an entity that took effect, up to `seq`.
   *
   * The log accepts a `create` after the first `create`, but the code ignores
   * it. This is also true after a member deletes the entity. `apply()` does the
   * same.
   *
   * @param type - The type of the entity.
   * @param id - The ID of the entity.
   * @param seq - The last position in the log to read.
   * @returns The changes, the oldest first.
   * @throws Malformed if a column has an incorrect type.
   */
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

  /**
   * Get all the accepted changes that took effect, the oldest first.
   *
   * The list does not include a `create` after the first `create` of an
   * entity, as in `applied()`. The history, each export and the copy for the
   * console read this list (review A.9).
   *
   * @returns The changes.
   * @throws Malformed if a column has the wrong type.
   */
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

  /**
   * Get all the live records by type, as the screens see them.
   *
   * The records include the unsent changes of this device (review A.9).
   *
   * @returns For each type, in sequence, the type and its records.
   */
  records(): Array<[string, Array<{id: Bytes; fields: wire.Fields}>]> {
    const types = new Set([
      ...this.db
        .selectObjects('select distinct entity_type from entities')
        .map(r => readers.str(r.entity_type)),
      ...this.unsent().map(p => p.entity_type),
    ]);
    return [...types].toSorted().map(t => [t, this.entities(t)]);
  }

  /**
   * Get the fields of an entity as they were at `seq`, and if it was live then.
   *
   * @param type - The type of the entity.
   * @param id - The ID of the entity.
   * @param seq - The position in the log.
   * @returns The fields, and `live`, which is true if the entity was live.
   */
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

  /**
   * Find the last action of a member on an entity, as the log has it.
   *
   * The code compares the claim of a notification with this action
   * (review A.15).
   *
   * @param type - The type of the entity.
   * @param id - The ID of the entity.
   * @param author - The user ID of the member.
   * @returns The action, or null if the member did no accepted action on the
   * entity.
   * @throws Malformed if the action is not text.
   */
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

  /**
   * Find the last accepted change to an entity after `seq`: who made it, when,
   * and what it did.
   *
   * @param type - The type of the entity.
   * @param id - The ID of the entity.
   * @param seq - The position in the log.
   * @returns The change, or null if there is no change after `seq` other than
   * a `create`.
   * @throws Malformed if a column has an incorrect type.
   */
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

  /**
   * Find who added each entity of a type, and when, with one query for all of
   * them.
   *
   * @param type - The type of the entities.
   * @returns For the hex ID of each entity, the author, the time and the seq.
   */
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

  /**
   * Find who added an entity, and when.
   *
   * @param type - The type of the entity.
   * @param id - The ID of the entity.
   * @returns The author, the time and the seq of the first accepted `create`,
   * or null if there is none.
   * @throws Malformed if a column has an incorrect type.
   */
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

  /**
   * Apply one control entry from the server, and save it.
   *
   * @param e - The entry.
   * @returns The fields of the body.
   * @throws Unverifiable if the entry is not valid. Also if the `create` entry
   * is not for the workspace of the invite link, or the log is for a different
   * workspace.
   * @throws WireError if a field is not base64url.
   */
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
        'this is not the workspace that the invite link was for'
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

  /**
   * Apply one change from the server, and record its verdict.
   *
   * `serverFault` is true if the change breaks a rule that the server checks
   * (rules 1 to 3, or a replay). Thus the server should not have stored it.
   *
   * @param e - The entry.
   * @param me - The user and this device.
   * @returns The verdict code, the envelope, the payload and `serverFault`.
   * @throws UpdateApp if the change follows newer content rules.
   * @throws MissingKey if there is no key for the epoch of the change.
   * @throws NotSealedToYou if no exchange key of this user opens the copy of
   * the key.
   * @throws Unverifiable if the key does not agree with its commitment.
   * @throws WireError if a field is not base64url.
   * @throws Malformed if a column or a field has an incorrect type.
   */
  private applyChange(
    e: ServerEntry,
    me: Me
  ): {code: string; env?: wire.Fields; payload?: Bytes; serverFault: boolean} {
    const envelope = wire.b64d(e.envelope);
    const nonce = wire.b64d(e.nonce);
    const ciphertext = wire.b64d(e.ciphertext);
    /**
     * Save the verdict on the change.
     *
     * @param code - The verdict.
     * @param env - The decoded envelope, if there is one.
     * @param payload - The decrypted payload, if there is one.
     * @param serverFault - True if the server should not have stored the
     * change.
     * @returns The verdict and its data.
     * @throws Malformed if a field has an incorrect type.
     */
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

    // Rules 1 to 3. A correct server does not store a change that breaks them.
    // If one occurs, skip it. The change keeps its seq.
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
      // The device of the author signed it, so the server did not cause this.
      return record('unreadable', env);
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

    this.bump(type); // the list that entities() kept for this type is old
    if (env.action === 'create') {
      // The entity exists already. This is a duplicate (a recurring occurrence,
      // or a mirror), and the code ignores it.
      if (existing.exists) return record('accept', env, plain);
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
      // The two authors did not see the edit of the other author. The last
      // write wins, and the code marks the entity for review.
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

  // --- read ------------------------------------------------------------------

  /**
   * Tell if an entity exists, if it is deleted, and what its fields are.
   *
   * @param type - The type of the entity.
   * @param id - The ID of the entity.
   * @returns The facts about the entity, for the content rules.
   */
  existing(type: string, id: Bytes): Existing {
    const e = this.entity(type, id);
    return {exists: !!e, deleted: !!e?.deleted, fields: e?.fields};
  }

  /**
   * Get the personal accounts that a member lets this household use.
   *
   * This is the list in the profile of the member, if the member has one.
   *
   * @param userId - The user ID of the member.
   * @returns The accounts, or an empty list.
   * @throws Malformed if the list is not a list of maps.
   */
  profileAccounts(userId: Bytes): wire.Fields[] {
    return wire.fieldsList(
      this.entity('profile', userId)?.fields.accounts ?? []
    );
  }

  /**
   * Get an entity, with the unsent changes of this device on it.
   *
   * @param type - The type of the entity.
   * @param id - The ID of the entity.
   * @returns The fields, and if the entity is deleted, has a conflict, or is
   * pending. Or null if the entity does not exist.
   * @throws Malformed if a column has an incorrect type.
   */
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

  /**
   * Get the unsent changes that the log does not hold yet.
   *
   * If the device sent a change but lost the response, the change goes out of
   * the outbox at the next pull. The function keeps the list until the outbox
   * changes (`forgetUnsent`) or the log moves. Each read asks for it, and the
   * batch of an import is 500 changes.
   *
   * @returns The unsent changes, the oldest first. The list is empty while the
   * code applies the log.
   */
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

  /** Forget the kept list of unsent changes, because the outbox changed. */
  forgetUnsent(): void {
    this.unsentMemo = null;
    this.bumpAll();
  }

  /**
   * Add one more change that this device wrote to the kept list.
   *
   * The function does not read the list again (review C.4.5).
   *
   * @param p - The change.
   */
  addUnsent(p: Pending): void {
    if (this.unsentMemo?.at === this.appliedSeq)
      this.unsentMemo = {
        at: this.appliedSeq,
        list: [...this.unsentMemo.list, p],
      };
    else this.unsentMemo = null;
    this.bump(p.entity_type);
  }

  // Each write to the entities, each rollback and each outbox change increases
  // these counts. `entities()` keeps its answer until then. Each type also has
  // its own count. Thus a spend does not discard the kept list of rules
  // (review C.4.5).
  private gen = 0;
  private all = 0;
  private gens = new Map<string, number>();
  /**
   * Get the count of the writes to the entities, the rollbacks and the outbox
   * changes.
   *
   * @returns The count.
   */
  get version(): number {
    return this.gen;
  }
  /**
   * Get the version of a type.
   *
   * The version changes only if something of that type possibly changed.
   *
   * @param type - The type.
   * @returns The version.
   */
  typeVersion(type: string): string {
    return `${this.all}.${this.gens.get(type) ?? 0}`;
  }
  /**
   * Increase the counts after a write to an entity of a type.
   *
   * @param type - The type of the entity.
   */
  private bump(type: string): void {
    this.gen++;
    this.gens.set(type, (this.gens.get(type) ?? 0) + 1);
  }
  /**
   * Increase the counts for all the types, after a rollback or a change of the
   * outbox.
   */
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

  /**
   * Find who last set a field, and when.
   *
   * The time is the time of the change, as the device of the author gave it.
   *
   * @param type - The type of the entity.
   * @param id - The ID of the entity.
   * @param field - The name of the field.
   * @returns The author and the time, or null if no change set the field.
   * @throws Malformed if a column has an incorrect type.
   */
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

  /**
   * Get all the entities of a type that are not deleted, the oldest first.
   *
   * @param type - The type.
   * @returns A copy of the list.
   */
  entities(type: string): Array<{
    id: Bytes;
    fields: wire.Fields;
    conflict: boolean;
    pending?: boolean;
  }> {
    // While the code applies the log, it uses only the log, without the unsent
    // changes.
    const key = this.raw ? `raw ${type}` : type;
    const k = this.kept.get(key);
    if (k?.gen === this.typeVersion(type)) return [...k.list];
    const list = this.readEntities(type);
    this.kept.set(key, {gen: this.typeVersion(type), list});
    return [...list];
  }

  /**
   * Read all the entities of a type that are not deleted, the oldest first,
   * with the unsent changes on them.
   *
   * @param type - The type.
   * @returns The entities.
   * @throws Malformed if a column has an incorrect type.
   */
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
        continue; // already deleted
      const e = unsentOnto(all.get(k) ?? null, p);
      if (e) all.set(k, {...e, id: p.entity_id});
    }
    return [...all.values()].filter(e => !e.deleted);
  }

  /**
   * Get the fields of the record of the workspace itself (review C.1.7).
   *
   * @returns The fields, or undefined if there is no record.
   */
  record(): wire.Fields | undefined {
    return this.entity('workspace', this.id)?.fields;
  }

  /**
   * Get the live entries of each entry type, the oldest first.
   *
   * @returns The entries, each with its type.
   */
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

  // The accounts of the members by ID, with the owner of each. The code makes
  // the index again only when a profile changes (review C.4.5).
  private memberIndex: {
    v: string;
    map: Map<string, {owner: Bytes; fields: wire.Fields}>;
  } | null = null;
  /**
   * Get the accounts of the members by ID, with the owner of each.
   *
   * @returns The accounts, by the hex ID of each account.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * Make the context that the content rules use to check a change.
   *
   * ponytail: each question reads all the live entries. If workspaces become
   * large, keep a running total for each account.
   *
   * @param author - The author of the change that the code checks (for the
   * debts of version 16), if the code knows it.
   * @returns The context.
   */
  context(author: Bytes | null = null): Context {
    // The code reads the live entries one time for each context. Each change
    // gets a new context.
    let live: ReturnType<Workspace['liveEntries']> | null = null;
    // the budget heads that live spends, refunds and moves name
    let named: Bytes[] | null = null;
    /**
     * Get the budget heads that live spends, refunds and moves name.
     *
     * @returns The IDs of the budget heads.
     */
    const used = () =>
      (named ??= [
        ...(live ??= this.liveEntries()),
        ...this.entities('move').map(e => ({type: 'move', ...e})),
      ].flatMap(e => headEffects(e.type, e.fields).map(([h]) => h)));
    /**
     * Get the effects of the live entries on an account.
     *
     * @param a - The ID of the account.
     * @returns For each effect, the amount and the date of the entry.
     */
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

  /**
   * Calculate what each account holds for each long-term head.
   *
   * The function uses `foldHoldings` (content.ts) on the live entries that it
   * reads. Each entry has the seq that made it. An unsent entry is the last.
   *
   * @param rulesVersion - The version of the content rules to use.
   * @returns The holdings.
   */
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

  /**
   * Get the changes that the server stored but that broke rules 1 to 3.
   *
   * These changes show that the server did not obey the protocol (protocol.md,
   * "Detecting tampering").
   *
   * @returns The seq, the verdict and the author of each change.
   */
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

  /**
   * Get the last device seq of a device in this log.
   *
   * @param deviceId - The ID of the device.
   * @returns The last device seq, or 0 if there is none.
   */
  lastDeviceSeq(deviceId: Bytes): number {
    return this.deviceSeqs.get(wire.hex(deviceId)) ?? 0;
  }

  // --- write -----------------------------------------------------------------

  /**
   * Make and sign a control entry for this workspace.
   *
   * If the log already lists the next identity key of this user (D7), that key
   * signs. If not, the identity key signs.
   *
   * @param me - The user and this device.
   * @param type - The type of the control entry.
   * @param fields - The other fields of the body.
   * @returns The control entry.
   * @throws WireError if a field has a type that the format cannot hold.
   */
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

  /**
   * Make, encrypt and sign the entry for an unsent change.
   *
   * @param me - The user and this device.
   * @param p - The unsent change.
   * @param deviceSeq - The device seq, or null for a change that the server
   * queues to release later. That change has no device seq (protocol.md).
   * @returns The entry.
   * @throws Unverifiable if there is no key for the epoch of the change.
   */
  change(me: Me, p: Pending, deviceSeq: number | null): Entry {
    const key = this.key(p.epoch, me);
    if (!key) throw new Unverifiable(`no key for epoch ${p.epoch}`);
    const envelope = wire.encode({
      v: 1,
      rules: RULES_VERSION,
      // The same for each retry. If the device lost the response to a send, the
      // log already has the change.
      change_id: p.change_id,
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

// The state of an entity, as an unsent change reads it and leaves it.
type Onto = {
  fields: wire.Fields;
  deleted: boolean;
  conflict: boolean;
  pending?: boolean;
};

/**
 * Apply an unsent change to an entity.
 *
 * @param e - The entity, or null if it does not exist.
 * @param p - The unsent change.
 * @returns The entity as the change leaves it, or null if the entity does not
 * exist and the change is not a `create`.
 */
function unsentOnto(e: Onto | null, p: Pending): Onto | null {
  // bytes that this device wrote (review C.4.12)
  const sent = wire.decodeStored(p.payload);
  if (p.action === 'create')
    return e ?? {fields: sent, deleted: false, conflict: false, pending: true};
  if (!e) return null;
  if (p.action === 'delete') return {...e, deleted: true};
  if (p.action === 'restore')
    return {...e, deleted: false, fields: {...e.fields, ...sent}};
  return {...e, fields: {...e.fields, ...sent}};
}
