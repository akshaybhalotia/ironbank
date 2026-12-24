// The engine: everything the app does that isn't drawing screens. It runs in the database worker (worker.ts),
// and in Node for tests. Accounts, unlocking, devices, workspaces, membership and sync (protocol.md).

import * as wire from './wire.ts';
import * as rules from './rules.ts';
import * as f from './formats.ts';
import {Api, ApiError, type Json} from './api.ts';
import {
  DEVICE_SCHEMA,
  WORKSPACE_SCHEMA,
  type Db,
  type Storage,
} from './storage.ts';
import * as snap from './snapshot.ts';
import {
  MissingKey,
  NotSealedToYou,
  openKey,
  signControl,
  StopApplying,
  UpdateApp,
  Workspace,
  type Attention,
  type Entry,
  type Me,
  type Pending,
  readLogPage,
  readPending,
  readServerEntry,
} from './workspace.ts';
import {
  ENTRY_TYPES,
  MY_EXPORTS_MAX,
  HOME_KIND,
  RESTORABLE,
  INVITE_DAYS,
  LOAN_TYPES,
  LONG_KINDS,
  MEMBER_ACCOUNT_TYPES,
  PLAN_EMPTY,
  PLAN_NONE,
  RULES_VERSION,
  SHARES,
  SQL_PATH,
  sideAmount,
  canHold,
  contentProblem,
  accountsNamed,
  effects,
  emiInterest,
  emiPaid,
  headEffects,
  heldEffects,
  memberAccountClosed,
  owes,
} from './content.ts';
import {clip, NAME_MAX} from './limits.ts';
import {
  dayText,
  debtText,
  modelText,
  paidFromText,
  snapshotText,
} from './alerts.ts';
import {allSquare, netDebts} from './debts.ts';
import {headHeld, into, type HeadHeld} from './holdings.ts';
import {formatAmount, minorUnits, type Side} from './money.ts';
import {
  handing,
  shareMonths,
  split,
  type ShareHead,
  type ShareMonth,
} from './home.ts';
import {
  cameInUnder,
  milestone,
  onTrack,
  paidOffOn,
  type Sticker,
  type StickerHead,
} from './stickers.ts';
import {
  QUEUE_DAYS,
  dates,
  datesOf,
  weekendsOf,
  onceFor,
  prevDay,
  releaseAt,
  ruleEntry,
  ruleLoan,
  shift,
} from './repeat.ts';
import {plan, readLoan, type Loan} from './loan.ts';
import {
  dueFor,
  statementAfter,
  statementOn,
  statementsBetween,
  cardDays,
} from './card.ts';
import {
  fixedMonth,
  flowMonth,
  monthEnd,
  got,
  headInMain,
  monthDays,
  readHeadDef,
  namedStart,
  plannedStart,
  scheduleProblem,
  settingAt,
  type Day,
  readDaySet,
  readEarly,
  type Schedule,
  headMonths,
  incomeMonths,
  inMain,
  localDay,
  monthName,
  monthStart,
  nextStart,
  dayOf,
  addMonths,
  targetMonth,
  type Flow,
  type IncomeHead,
  type Month,
} from './months.ts';
import {
  BUDGET_FIGURES,
  COLS,
  FIGURES,
  ROWS,
  colOf,
  monthsIn,
  pick,
  pivotTables,
  resolveRange,
  type Cell,
  type Fact,
  type MainCell,
} from './analytics.ts';
import {
  asDecimals,
  createSql,
  csv,
  decimal,
  fileName,
  specOf,
  tableOf,
  zip,
  type Cell as ExportCell,
  type Table,
} from './exports.ts';
import {samples, type ConsoleTable} from './sqldocs.ts';
import {
  headWithModels,
  modelAt,
  modelsOf,
  PLAN_KEYS,
  planAt,
  samePlan,
  workspaceWithModels,
  type Model,
} from './models.ts';
import * as readers from './check.ts';

const {sodium} = wire;
type Bytes = Uint8Array;

// A what-if's place, as the screen sends it and the record keeps it (version 22).
type Place = {
  kind: 'head' | 'group' | 'account';
  id: string;
  amount?: number;
  part?: number;
  rest?: boolean;
};
const placeOut = (x: wire.Fields): Place => {
  const kind = (['head', 'group', 'account'] as const).find(k => x[k])!;
  return {
    kind,
    id: wire.hex(readers.bytes(x[kind])),
    ...(x.amount !== undefined
      ? {amount: readers.num(x.amount)}
      : x.part !== undefined
        ? {part: readers.num(x.part)}
        : {rest: true}),
  };
};
const placeIn = (p: Place): wire.Fields => ({
  [p.kind]: wire.fromHex(p.id),
  ...(p.rest
    ? {rest: true}
    : p.part !== undefined
      ? {part: p.part}
      : {amount: readers.num(p.amount, 'amount')}),
});
// Each place's amount: as given, a part of the income, or what's left after the others (6a, PR 3), never below zero.
export function placeAmounts(
  income: number,
  list: Place[]
): Array<Place & {n: number}> {
  const fixed = list.map(p => ({
    ...p,
    n: p.rest
      ? 0
      : p.part !== undefined
        ? Math.round((income * p.part) / SHARES)
        : (p.amount ?? 0),
  }));
  const rest = income - fixed.reduce((t, p) => t + p.n, 0);
  return fixed.map(p => (p.rest ? {...p, n: Math.max(0, rest)} : p));
}

// A change this device won't write, with the rule's code (shared with the server), so callers switch on the code, not the
// words (review C.1.1). The worker passes `code` to the page.
export class Refused extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

const KDF = {opslimit: 3, memlimit: 64 * 1024 * 1024}; // protocol.md: Argon2id, 64 MiB and 3 passes
const KDF_MAX = {opslimit: 10, memlimit: 1024 * 1024 * 1024}; // more would hang the device
// Not used, cancelled or past the 7 more days a request made before expiry stays valid.
const inviteOpen = (i: rules.Invite) =>
  !i.used && Date.now() <= i.expires + INVITE_DAYS * 86400000;
const REAUTH_MS = 5 * 60 * 1000;

export type Status = 'signed_out' | 'session_expired' | 'locked' | 'ready';
export type EngineEvent =
  | {type: 'status'; status: Status}
  | {type: 'online'; online: boolean}
  | {type: 'workspace'; id: string}
  | {type: 'workspaces'}
  | {type: 'notifications'};

type DeviceRow = {
  device_id: Bytes;
  device_name: string;
  device_sign_seed: Bytes;
  device_exchange_sk: Bytes;
};
type AccountKeys = {
  umk: Bytes | null;
  identity_seed: Bytes | null;
  exchange_sk: Bytes | null;
  notify_sk: Bytes | null;
  recovery_code: Bytes | null;
};
type AccountRow = {user_id: Bytes; username: string} & DeviceRow & AccountKeys;

const maybeBytes = readers.nullable(readers.bytes);

/**
 * Read the device's account row.
 *
 * @param r - The row, as SQLite gives it.
 * @returns The account.
 * @throws Malformed if a column is of the wrong type.
 */
function readAccount(r: Record<string, unknown>): AccountRow {
  return {
    user_id: readers.bytes(r.user_id, 'user_id'),
    username: readers.str(r.username, 'username'),
    device_id: readers.bytes(r.device_id, 'device_id'),
    device_name: readers.str(r.device_name, 'device_name'),
    device_sign_seed: readers.bytes(r.device_sign_seed, 'device_sign_seed'),
    device_exchange_sk: readers.bytes(
      r.device_exchange_sk,
      'device_exchange_sk'
    ),
    umk: maybeBytes(r.umk, 'umk'),
    identity_seed: maybeBytes(r.identity_seed, 'identity_seed'),
    exchange_sk: maybeBytes(r.exchange_sk, 'exchange_sk'),
    notify_sk: maybeBytes(r.notify_sk, 'notify_sk'),
    recovery_code: maybeBytes(r.recovery_code, 'recovery_code'),
  };
}

// What the sign-in screen needs to know (the server's setup).
export type Setup = {
  first_account: boolean;
  signups_open: boolean;
  landing: boolean;
  console: boolean;
};

// A passkey, as the server lists it.
export type Passkey = {
  id: number;
  name: string;
  created_at: string;
  last_used_at: string | null;
};

/**
 * Read a passkey from the server's list.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The passkey.
 * @throws Malformed if a field is missing or of the wrong type.
 */
function readPasskey(v: unknown, what = 'passkey'): Passkey {
  const r = readers.rec(v, what);
  return {
    id: readers.num(r.id, `${what}.id`),
    name: readers.str(r.name, `${what}.name`),
    created_at: readers.str(r.created_at, `${what}.created_at`),
    last_used_at: readers.nullable(readers.str)(
      r.last_used_at,
      `${what}.last_used_at`
    ),
  };
}

// A device signed in to this account: as the server lists it, still being revoked here, or only in a log.
export type Device = {
  id: string;
  name: string;
  created_at?: string;
  last_seen_at?: string;
  this_device?: boolean;
  waiting_since?: string | null;
  unfinished?: 'lost' | 'signed_out';
  unlisted?: true;
};

/**
 * Read a device from the server's list.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The device.
 * @throws Malformed if a field is missing or of the wrong type.
 */
function readDevice(v: unknown, what = 'device'): Device {
  const r = readers.rec(v, what);
  return {
    id: readers.str(r.id, `${what}.id`),
    name: readers.str(r.name, `${what}.name`),
    created_at: readers.str(r.created_at, `${what}.created_at`),
    last_seen_at: readers.str(r.last_seen_at, `${what}.last_seen_at`),
    this_device: readers.bool(r.this_device, `${what}.this_device`),
    waiting_since: readers.nullable(readers.str)(
      r.waiting_since,
      `${what}.waiting_since`
    ),
  };
}

// An entry for the page: its fields (ids as hex), who made it and when, and the names its ids point to.
/**
 * A budget head as the stickers read it.
 *
 * @param h - The head, as the Budget shows it.
 * @returns Its kind, currency, refill, target and months.
 * @throws Malformed if its target isn't a number.
 */
function stickerHead(h: {
  kind: string;
  currency: string;
  refill?: unknown;
  target?: unknown;
  months: Month[];
}): StickerHead {
  const target = readers.opt(readers.num)(h.target, 'target');
  return {
    kind: h.kind,
    currency: h.currency,
    refill: h.refill === true,
    ...(target === undefined ? {} : {target}),
    months: h.months,
  };
}

/**
 * Read what the server says of the latest snapshot.
 *
 * @param v - The server's `snapshot`.
 * @returns The snapshot; null if there's none, or its seq, epoch, size, hash or signature isn't what it should be.
 */
function readLatest(v: unknown): snap.Latest | null {
  if (!readers.isRec(v)) return null;
  const {seq, epoch, size, hash, signature, made_at: madeAt} = v;
  if (
    typeof seq !== 'number' ||
    typeof epoch !== 'number' ||
    !Number.isSafeInteger(seq) ||
    !Number.isSafeInteger(epoch) ||
    typeof size !== 'number' ||
    typeof hash !== 'string' ||
    typeof signature !== 'string'
  )
    return null;
  return {
    seq,
    epoch,
    device_id: typeof v.device_id === 'string' ? v.device_id : '', // a garbled one names no device
    size,
    hash,
    signature,
    ...(typeof madeAt === 'number' ? {made_at: madeAt} : {}),
  };
}

/** A saved SQL snippet, as the console lists it. */
interface Snippet {
  id: string;
  name: string;
  sql: string;
  by: string;
}

/** A saved SQL view's variable: its name, its type and what it starts as. */
interface ViewVar {
  name: string;
  type: string;
  default?: string;
}

/**
 * Read a saved view's variable.
 *
 * @param v - The stored value.
 * @param what - What it is, for the error.
 * @returns The variable.
 * @throws Malformed if it isn't a map of strings.
 */
function readViewVar(v: unknown, what = 'var'): ViewVar {
  const r = readers.rec(v, what);
  const d = readers.opt(readers.str)(r.default, 'default');
  return {
    name: readers.str(r.name, 'name'),
    type: readers.str(r.type, 'type'),
    ...(d === undefined ? {} : {default: d}),
  };
}

/** A row of the Log: a change, a member's, a shared account's, or a head going over. */
interface LogRow {
  seq: number;
  at: number;
  by: string | null;
  type: string;
  id?: string;
  action: string;
  fields?: FieldsOut;
  was?: FieldsOut;
  changed?: string[];
  key?: string;
  unsent?: boolean;
  member?: string;
  role?: string | null;
  open?: Array<{name: string; left: number; currency: string; minor: number}>;
  parts?: Array<{id: string; paid_for: string; amount: number}>;
  total?: number;
  accountNames?: Array<string | null>;
  now?: FieldsOut;
  gone?: boolean;
  addedBy?: string | null;
  addedAt?: number | null;
  repeat?: RuleSummary;
}
type RuleSummary = ReturnType<Engine['ruleSummary']>;

export type EntryOut = ReturnType<Engine['entryJson']>;
type Budget = Awaited<ReturnType<Engine['workBudget']>>;

// Where a budget head that stopped went (version 21): closed and still open, or into other heads by their parts.
type HeadStop = {
  from: string;
  how: string;
  left: number;
  open?: boolean;
  into?: Array<{head: string; part: number; n: number}>;
  started?: boolean;
};

// Where a long-term head's money sits: set on it as `holding` (longTerm).
type Holding = HeadHeld & {
  into: string | null;
  intoName: string | null;
  from: string | null;
  rows: Array<{account: string; n: number; name: string; closed: boolean}>;
  starts: Array<{id: string; account: string; name: string; amount: number}>;
  accounts: Array<{id: string; name: string}>;
};

// Your Home head's household: this month's share, your part, and whether you've left (homeHeadView).
type HomeView = {
  share: {
    month: string;
    amount: number;
    heads: Array<{name: string; amount: number}>;
  } | null;
  part: number | null;
  left: {at: string; removed: boolean} | null;
};

// What a budget head gets after it's made: a Home head's view, a long-term head's holding.
type HeadExtra = Partial<HomeView> & {holding?: Holding};

// A change since an account last balanced, for a reconcile: an entry's (edited, deleted or added late) or the opening's.
type ChangeInfo = {
  moved?: number;
  was: number;
  now: number;
  by: string | null;
  at: number | null;
  byName?: string | null;
  byIsUsername?: boolean;
};
type Changed =
  | (EntryOut & ChangeInfo & {change: 'edited' | 'deleted' | 'added'})
  | (ChangeInfo & {change: 'opening'});

// The ticks a reconcile keeps on this device until it balances (1a).
export type ReconcileDraft = {date?: string; bank?: string; ticks?: string[]};

/**
 * Read a reconcile's kept ticks.
 *
 * @param v - The value, parsed from the row's JSON.
 * @returns The draft.
 * @throws Malformed if it is not an object or a field is of the wrong type.
 */
function readDraft(v: unknown): ReconcileDraft {
  const r = readers.rec(v, 'draft');
  return {
    date: readers.opt(readers.str)(r.date, 'date'),
    bank: readers.opt(readers.str)(r.bank, 'bank'),
    ticks:
      r.ticks === undefined
        ? undefined
        : readers.listOf(r.ticks, readers.str, 'ticks'),
  };
}

// What a snapshot note keeps: whose device made it, when, and what was wrong.
type SnapNote = {
  device: string;
  by?: string | null;
  name?: string | null;
  madeAt?: number | null;
  why?: string;
  mine?: boolean;
  replaced?: boolean;
};

/**
 * Read what a snapshot note keeps.
 *
 * @param v - The value, parsed from the row's JSON.
 * @returns The note's data.
 * @throws Malformed if it is not an object or a field is of the wrong type.
 */
function readSnapNote(v: unknown): SnapNote {
  const r = readers.rec(v, 'data');
  const strOrNull = readers.opt(readers.nullable(readers.str));
  return {
    device: readers.str(r.device, 'device'),
    by: strOrNull(r.by, 'by'),
    name: strOrNull(r.name, 'name'),
    madeAt: readers.opt(readers.nullable(readers.num))(r.madeAt, 'madeAt'),
    why: readers.opt(readers.str)(r.why, 'why'),
    mine: readers.opt(readers.bool)(r.mine, 'mine'),
    replaced: readers.opt(readers.bool)(r.replaced, 'replaced'),
  };
}

// What a notification keeps, by kind: who and what it's about.
type NoteData = {
  member?: string;
  role?: string | null;
  by?: string;
  device?: string;
  name?: string | null;
  lost?: boolean;
  code?: string;
  entityType?: string;
  entity?: string;
  action?: string;
  seq?: number;
  madeAt?: number | null;
  differed?: boolean;
  count?: number;
  // a reminder's (ReminderData)
  kind?: string;
  due?: string;
  when?: string;
  ref?: string;
};

// A notification for the page: what it keeps, with names and words as this device has them now.
export type Notification = Omit<NoteData, 'kind'> & {
  id: number;
  kind: string;
  workspaceId: string | null;
  at: number;
  read: boolean;
  who?: string | null;
  whoIsUsername?: boolean;
  byName?: string | null;
  byIsUsername?: boolean;
  entry?: ReturnType<Engine['entryJson']>;
  yours?: ReturnType<Engine['yourSide']>;
  text?: string | null;
  maker?: string | null;
  roleName?: string;
  path?: string;
};

/**
 * Read what a notification keeps.
 *
 * @param v - The value, parsed from the row's JSON.
 * @returns The notification's data.
 * @throws Malformed if it is not an object or a field is of the wrong type.
 */
function readNote(v: unknown): NoteData {
  const r = readers.rec(v, 'data');
  const str = readers.opt(readers.str);
  const num = readers.opt(readers.num);
  const bool = readers.opt(readers.bool);
  const strOrNull = readers.opt(readers.nullable(readers.str));
  // Only the keys that are stored: the data is spread over the row, and may name its own kind.
  return readers.definedOnly({
    member: str(r.member, 'member'),
    role: strOrNull(r.role, 'role'),
    by: str(r.by, 'by'),
    device: str(r.device, 'device'),
    name: strOrNull(r.name, 'name'),
    lost: bool(r.lost, 'lost'),
    code: str(r.code, 'code'),
    entityType: str(r.entityType, 'entityType'),
    entity: str(r.entity, 'entity'),
    action: str(r.action, 'action'),
    seq: num(r.seq, 'seq'),
    madeAt: readers.opt(readers.nullable(readers.num))(r.madeAt, 'madeAt'),
    differed: bool(r.differed, 'differed'),
    count: num(r.count, 'count'),
    kind: str(r.kind, 'kind'),
    due: str(r.due, 'due'),
    when: str(r.when, 'when'),
    ref: str(r.ref, 'ref'),
  });
}

// What a reminder tells about: a card's due date, an export, an EMI or a repeating entry, on a day.
type ReminderData = {kind: string; due: string; when: string; ref: string};

/**
 * Read a reminder's data from a notification.
 *
 * @param d - The notification's data.
 * @returns The reminder's data.
 * @throws Malformed if a field is missing.
 */
function reminderData(d: NoteData): ReminderData {
  return {
    kind: readers.str(d.kind, 'kind'),
    due: readers.str(d.due, 'due'),
    when: readers.str(d.when, 'when'),
    ref: readers.str(d.ref, 'ref'),
  };
}

/**
 * Read a reminder's data as saved with it.
 *
 * @param v - The value, parsed from the row's JSON.
 * @returns The reminder's data.
 * @throws Malformed if a field is missing or of the wrong type.
 */
function readReminderData(v: unknown): ReminderData {
  return reminderData(readNote(v));
}

// The account as the server tells it: what a sync reads (its workspaces, households left, devices waiting).
type ServerMe = {
  identity_pk: string;
  exchange_pk: string;
  has_password?: boolean;
  umk_by_password?: string | null;
  workspaces: Array<{id: string; kind: string; role: string; last_seq: number}>;
  left?: Array<{id: string; at: string; removed: boolean}>;
  waiting_devices?: Array<{
    id: string;
    pairing: string;
    name: string;
    since: string;
  }>;
};

/**
 * Read an optional list.
 *
 * @param v - The value, if any.
 * @param item - Reads each item.
 * @param what - The field's name, for the error.
 * @returns The items, or undefined if there's no value.
 */
const optList = <T>(
  v: unknown,
  item: (x: unknown, what: string) => T,
  what: string
) => (v === undefined ? undefined : readers.listOf(v, item, what));

/**
 * Read the account as the server tells it.
 *
 * @param r - The server's answer.
 * @returns The account.
 * @throws Malformed if a field is missing or of the wrong type.
 */
function readMe(r: Json): ServerMe {
  return {
    identity_pk: readers.str(r.identity_pk, 'identity_pk'),
    exchange_pk: readers.str(r.exchange_pk, 'exchange_pk'),
    has_password: readers.opt(readers.bool)(r.has_password, 'has_password'),
    umk_by_password: readers.opt(readers.nullable(readers.str))(
      r.umk_by_password,
      'umk_by_password'
    ),
    workspaces: readers.listOf(
      r.workspaces,
      (v, what) => {
        const w = readers.rec(v, what);
        return {
          id: readers.str(w.id, `${what}.id`),
          kind: readers.str(w.kind, `${what}.kind`),
          role: readers.str(w.role, `${what}.role`),
          last_seq: readers.num(w.last_seq, `${what}.last_seq`),
        };
      },
      'workspaces'
    ),
    left: optList(
      r.left,
      (v, what) => {
        const l = readers.rec(v, what);
        return {
          id: readers.str(l.id, `${what}.id`),
          at: readers.str(l.at, `${what}.at`),
          removed: readers.bool(l.removed, `${what}.removed`),
        };
      },
      'left'
    ),
    waiting_devices: optList(
      r.waiting_devices,
      (v, what) => {
        const d = readers.rec(v, what);
        return {
          id: readers.str(d.id, `${what}.id`),
          pairing: readers.str(d.pairing, `${what}.pairing`),
          name: readers.str(d.name, `${what}.name`),
          since: readers.str(d.since, `${what}.since`),
        };
      },
      'waiting_devices'
    ),
  };
}

// A new device waiting for approval, as the server lists it.
type Pairing = {
  id: string;
  device_name: string;
  exchange_pk: string;
  mac: string;
};

/**
 * Read a waiting new device from the server's list.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The pairing.
 * @throws Malformed if a field is missing or of the wrong type.
 */
function readPairing(v: unknown, what = 'pairing'): Pairing {
  const r = readers.rec(v, what);
  return {
    id: readers.str(r.id, `${what}.id`),
    device_name: readers.str(r.device_name, `${what}.device_name`),
    exchange_pk: readers.str(r.exchange_pk, `${what}.exchange_pk`),
    mac: readers.str(r.mac, `${what}.mac`),
  };
}

const signKeys = (seed: Bytes) => sodium.crypto_sign_seed_keypair(seed);
const exchangePk = (sk: Bytes) => sodium.crypto_scalarmult_base(sk);
const uuid = (b: Bytes) => f.uuidText(b);

// Signed in but locked: no master key, and none of the keys it opens.
const LOCKED: AccountKeys = {
  umk: null,
  identity_seed: null,
  exchange_sk: null,
  notify_sk: null,
  recovery_code: null,
};
const keysOf = (umk: Bytes, b: f.KeyBundle): AccountKeys => ({
  umk,
  identity_seed: b.identitySeed,
  exchange_sk: b.exchangeSk,
  notify_sk: b.notifySk,
  recovery_code: b.recoveryCode,
});
const bundleOf = (k: AccountKeys): f.KeyBundle => ({
  identitySeed: k.identity_seed!,
  exchangeSk: k.exchange_sk!,
  notifySk: k.notify_sk!,
  recoveryCode: k.recovery_code!,
});

// A workspace key sealed to a member's exchange key, as the server stores it.
const wrapKey = (epoch: number, userId: Bytes, key: Bytes, pk: Bytes) => ({
  epoch,
  user_id: uuid(userId),
  sealed: wire.b64e(sodium.crypto_box_seal(key, pk)),
});

// A new password: what the server stores (Argon2 settings, auth key), and the key that locks the master key.
function newPassword(password: string): {
  fields: {
    kdf: {salt: string; opslimit: number; memlimit: number};
    auth_key: string;
  };
  passwordKey: Bytes;
} {
  const salt = f.random(16);
  const [authKey, passwordKey] = wire.splitPassword(
    wire.stretchPassword(password, salt, KDF.opslimit, KDF.memlimit)
  );
  return {
    fields: {
      kdf: {salt: wire.b64e(salt), ...KDF},
      auth_key: wire.b64e(authKey),
    },
    passwordKey,
  };
}

/**
 * An amount in a member account's currency.
 *
 * @param n - The amount, in the currency's smallest unit.
 * @param m - The member account.
 * @returns The amount as shown.
 */
const memberAmount = (n: number, m: {fields: wire.Fields}) =>
  formatAmount(n, readers.str(m.fields.currency), readers.num(m.fields.minor)); // a member account always says its minor (content.ts, SHARED)

/**
 * A member account as its owner reads it.
 *
 * @param m - The member account.
 * @returns "your" and the account's name.
 */
const yourAccount = (m: {fields: wire.Fields}) =>
  `your ${readers.opt(readers.str)(m.fields.name) ?? 'account'}`;

/**
 * Run a step, letting a server refusal pass unless it ends the session.
 *
 * @param step - The step.
 */
const tolerate = async (step: () => Promise<void>) => {
  try {
    await step();
  } catch (e) {
    if (!(e instanceof ApiError) || e.endsSession) throw e;
  }
};

/**
 * Turn a server refusal into null; being offline or a session's end still throws.
 *
 * @param e - What was thrown.
 * @returns null.
 */
const quietly = (e: unknown) => {
  if (e instanceof ApiError && e.code !== 'offline' && !e.endsSession)
    return null;
  throw e;
};

/**
 * Remember a lookup's answer for each key.
 *
 * @param fn - The lookup.
 * @returns The lookup, run once per key.
 */
const memoByKey = <T>(fn: (k: Bytes) => T) => {
  const m = new Map<string, T>();
  return (k: Bytes) => {
    const h = wire.hex(k);
    if (!m.has(h)) m.set(h, fn(k));
    return m.get(h)!;
  };
};

/**
 * Read members' parts.
 *
 * @param x - The parts, if any.
 * @returns Each member's hex ID and part.
 */
const shareParts = (x: wire.Value | undefined) =>
  wire.fieldsList(x ?? []).map(p => ({
    member: wire.hex(readers.bytes(p.member)),
    part: readers.num(p.part),
  }));

/**
 * An entry's tags.
 *
 * @param e - The entry's fields.
 * @returns Its tags.
 */
const tagsOf = (e: wire.Fields) => readers.listOf(e.tags ?? [], readers.str);

export class Engine {
  readonly api: Api;
  private storage: Storage;
  private origin: string;
  private db!: Db;
  private account: AccountRow | null = null;
  private workspaces = new Map<string, Workspace>();
  private listeners = new Set<(e: EngineEvent) => void>();
  private reauthAt = 0;
  private running = new Map<string, Promise<void>>(); // per workspace (and "all"): the latest sync
  private waiting = new Map<string, Promise<void>>(); // per workspace (and "all"): one queued, not yet started
  private toppedUp = new Map<string, string>(); // what each top-up last ran on (review C.4.1)
  private currencyMemo = new WeakMap<
    Workspace,
    {key: string; map: Map<string, string>}
  >();
  private cardKept: {
    k: string;
    c: ReturnType<Engine['cardStatus']>;
  } | null = null;
  private liveKept: {
    ws: Workspace;
    v: number;
    list: ReturnType<Workspace['liveEntries']>;
  } | null = null;
  // Live entries, read once while nothing changes (review C.4.8).
  private liveOnce(ws: Workspace): ReturnType<Workspace['liveEntries']> {
    if (this.liveKept?.ws !== ws || this.liveKept.v !== ws.version)
      this.liveKept = {ws, v: ws.version, list: ws.liveEntries()};
    return this.liveKept.list;
  }
  private needsProfile = new Set<string>(); // joined workspaces where this member's display name isn't set yet
  private failures = new Map<string, string>(); // workspace hex -> why its last sync failed, until one works
  online = true;
  status: Status = 'signed_out';

  constructor(api: Api, storage: Storage, origin: string) {
    this.api = api;
    this.storage = storage;
    this.origin = origin;
  }

  on(listener: (e: EngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: EngineEvent): void {
    for (const l of this.listeners) l(e);
  }

  private setStatus(status: Status): void {
    this.status = status;
    this.emit({type: 'status', status});
  }

  async start(): Promise<Status> {
    await wire.ready;
    this.db = await this.storage.open('device', true, DEVICE_SCHEMA);
    const row = this.db.selectObject('select * from account');
    this.account = row ? readAccount(row) : null;
    this.status = !this.account
      ? 'signed_out'
      : this.account.umk
        ? 'ready'
        : 'locked';
    return this.status;
  }

  // --- who we are -----------------------------------------------------------------------------------------

  private me(): Me {
    const a = this.account;
    if (!a?.umk) throw new Error('locked');
    const row = this.db.selectObject(
      'select exchange_sk, identity_seed from pending_keys'
    );
    const pending = row && {
      exchange_sk: readers.bytes(row.exchange_sk, 'exchange_sk'),
      identity_seed: readers.bytes(row.identity_seed, 'identity_seed'),
    };
    const next = pending && signKeys(pending.identity_seed);
    const identity = signKeys(a.identity_seed!);
    return {
      nextExchange: pending
        ? {pk: exchangePk(pending.exchange_sk), sk: pending.exchange_sk}
        : undefined,
      nextIdentity: next
        ? {pk: next.publicKey, sk: next.privateKey}
        : undefined,
      userId: a.user_id,
      deviceId: a.device_id,
      deviceSignSk: signKeys(a.device_sign_seed).privateKey,
      identityPk: identity.publicKey,
      identitySk: identity.privateKey,
      exchangePk: exchangePk(a.exchange_sk!),
      exchangeSk: a.exchange_sk!,
    };
  }

  private get userHex(): string {
    return wire.hex(this.account!.user_id);
  }

  whoami(): {
    userId: string;
    username: string;
    deviceId: string;
    deviceName: string;
  } | null {
    const a = this.account;
    if (!a) return null;
    return {
      userId: uuid(a.user_id),
      username: a.username,
      deviceId: uuid(a.device_id),
      deviceName: a.device_name,
    };
  }

  // Fingerprint: BLAKE2b of the identity and exchange public keys, as 8 groups of 4 digits (protocol.md, Keys).
  static fingerprint(identityPk: Bytes, exchangeKey: Bytes): string {
    const h = wire.blake2b(wire.concat(identityPk, exchangeKey));
    const view = new DataView(h.buffer, h.byteOffset, h.length);
    return Array.from({length: 8}, (group, i) =>
      String(view.getUint32(i * 4) % 10000).padStart(4, '0')
    ).join(' ');
  }

  // --- requests, with the session's state --------------------------------------------------------------------

  private setOnline(online: boolean): void {
    if (online === this.online) return;
    this.online = online;
    this.emit({type: 'online', online});
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      const result = await fn();
      this.setOnline(true);
      return result;
    } catch (e) {
      if (e instanceof ApiError) this.setOnline(e.code !== 'offline');
      if (e instanceof ApiError && e.code === 'device_revoked') {
        await this.wipe(); // revoked from another device: this copy goes (protocol.md, Data on the device)
        throw e;
      }
      if (e instanceof ApiError && e.code === 'not_signed_in' && this.account)
        this.setStatus('session_expired');
      throw e;
    }
  }

  private get = (path: string) => this.call(() => this.api.get(path));
  private post = (path: string, body: Json = {}) =>
    this.call(() => this.api.post(path, body));

  async setup(): Promise<Setup> {
    const r = await this.api.get('setup');
    return {
      first_account: readers.bool(r.first_account, 'first_account'),
      signups_open: readers.bool(r.signups_open, 'signups_open'),
      landing: readers.bool(r.landing, 'landing'),
      console: readers.bool(r.console, 'console'),
    };
  }

  // --- signing up and in -------------------------------------------------------------------------------------

  newRecoveryCode(): string {
    return wire.recoveryCodeText(f.random(20));
  }

  private newDevice(name: string): DeviceRow {
    return {
      device_id: f.newId(),
      device_name: name,
      device_sign_seed: f.random(32),
      device_exchange_sk: f.random(32),
    };
  }

  private devicePayload(d: DeviceRow): {
    id: string;
    name: string;
    sign_pk: string;
    exchange_pk: string;
  } {
    return {
      id: uuid(d.device_id),
      name: d.device_name,
      sign_pk: wire.b64e(signKeys(d.device_sign_seed).publicKey),
      exchange_pk: wire.b64e(exchangePk(d.device_exchange_sk)),
    };
  }

  private deviceEntryFields(): wire.Fields {
    const a = this.account!;
    return {
      device_id: a.device_id,
      sign_pk: signKeys(a.device_sign_seed).publicKey,
      exchange_pk: exchangePk(a.device_exchange_sk),
      notify_pk: exchangePk(a.notify_sk!),
      name: a.device_name,
    };
  }

  private saveAccount(a: AccountRow): void {
    this.db.exec({
      sql: `insert or replace into account values (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      bind: [
        a.user_id,
        a.username,
        a.device_id,
        a.device_name,
        a.device_sign_seed,
        a.device_exchange_sk,
        a.umk,
        a.identity_seed,
        a.exchange_sk,
        a.notify_sk,
        a.recovery_code,
      ],
    });
    this.account = a;
  }

  // The recovery code comes from newRecoveryCode(), shown and confirmed as saved before signing up.
  async signUp(o: {
    username: string;
    password: string;
    deviceName: string;
    recoveryCode: string;
  }): Promise<void> {
    if (this.account) throw new Error('already signed in on this device');
    const userId = f.newId();
    const device = this.newDevice(o.deviceName);
    const umk = f.random(32);
    const bundle: f.KeyBundle = {
      identitySeed: f.random(32),
      exchangeSk: f.random(32),
      notifySk: f.random(32),
      recoveryCode: wire.recoveryCodeBytes(o.recoveryCode),
    };
    const {fields, passwordKey} = newPassword(o.password);
    const account: AccountRow = {
      user_id: userId,
      username: o.username,
      ...device,
      ...keysOf(umk, bundle),
    };
    this.account = account; // in memory only until the server accepts it
    const me = this.me();
    const ws = f.newId();
    const key = f.random(32);
    const entries = this.newWorkspaceEntries(me, ws, 'personal', key);
    let given: Json;
    try {
      given = await this.api.post('signup', {
        user_id: uuid(userId),
        username: o.username,
        ...fields,
        identity_pk: wire.b64e(me.identityPk),
        exchange_pk: wire.b64e(me.exchangePk),
        notify_pk: wire.b64e(exchangePk(bundle.notifySk)),
        private_bundle: wire.b64e(f.sealBundle(umk, userId, bundle)),
        umk_by_password: wire.b64e(
          f.lockUmk('password', passwordKey, userId, umk)
        ),
        umk_by_recovery: wire.b64e(
          f.lockUmk('recovery', wire.recoveryKey(o.recoveryCode), userId, umk)
        ),
        device: this.devicePayload(device),
        personal_workspace: {
          id: uuid(ws),
          entries,
          wrapped_key: wrapKey(0, userId, key, me.exchangePk).sealed,
        },
      });
    } catch (e) {
      this.account = null;
      throw e;
    }
    this.saveAccount(account);
    this.reauthAt = Date.now(); // signing up counts as a password check, on the server too
    await this.addWorkspace(ws, 'personal', true, null, false);
    this.needsProfile.add(wire.hex(ws)); // written in its first sync, and sent with it
    this.setStatus('ready');
    await this.syncAll(given); // one pass, with sign-up's answer for the account
  }

  // A new workspace's first entries: create, then this device's certificate.
  private newWorkspaceEntries(
    me: Me,
    ws: Bytes,
    kind: string,
    key: Bytes
  ): Entry[] {
    const base = {v: 1, workspace_id: ws, signer: me.userId, time: Date.now()};
    const create = wire.encode({
      ...base,
      type: 'create',
      kind,
      key_commitment: wire.keyCommitment(ws, 0, key),
      identity_pk: me.identityPk,
      exchange_pk: me.exchangePk,
    });
    const device = wire.encode({
      ...base,
      type: 'device',
      prev: wire.controlHash(create),
      ...this.deviceEntryFields(),
    });
    return [
      signControl(create, me.identitySk),
      signControl(device, me.identitySk),
    ];
  }

  private async stretchFor(
    username: string,
    password: string
  ): Promise<{authKey: Bytes; passwordKey: Bytes; challenge: Bytes | null}> {
    const s = await this.api.post('salt', {username});
    const salt = wire.b64d(readers.str(s.salt, 'salt'));
    // T2b: a server that lowers these gets a password that's cheap to guess, so never go below protocol.md's minimum;
    // one that raises them far enough hangs the device.
    const within = (k: 'opslimit' | 'memlimit') => {
      const v = s[k];
      return typeof v === 'number' && v >= KDF[k] && v <= KDF_MAX[k];
    };
    if (salt.length !== 16 || !within('opslimit') || !within('memlimit')) {
      throw new Error(
        "the server asked for password settings ironbank doesn't allow; it may have been tampered with"
      );
    }
    const [authKey, passwordKey] = wire.splitPassword(
      wire.stretchPassword(
        password,
        salt,
        readers.num(s.opslimit),
        readers.num(s.memlimit)
      )
    );
    return {
      authKey,
      passwordKey,
      challenge: s.challenge
        ? wire.b64d(readers.str(s.challenge, 'challenge'))
        : null,
    };
  }

  async signIn(o: {
    username: string;
    password: string;
    deviceName: string;
  }): Promise<Status> {
    const username = o.username.trim().toLowerCase();
    const {authKey, passwordKey, challenge} = await this.stretchFor(
      username,
      o.password
    );
    // Signing in again on this device (its session expired) keeps the device and its saved copy.
    const same = this.account?.username === username;
    if (this.account && !same) await this.wipe();
    const device = same ? this.account! : this.newDevice(o.deviceName);
    // A device this account already has signs the challenge, so the server can let it past the per-username limit (review A.13).
    const proof =
      same && challenge
        ? {
            challenge: wire.b64e(challenge),
            signature: wire.b64e(
              sodium.crypto_sign_detached(
                wire.signinDeviceSigningInput(
                  challenge,
                  device.device_id,
                  username
                ),
                signKeys(device.device_sign_seed).privateKey
              )
            ),
          }
        : undefined;
    const me = await this.post('signin', {
      username,
      auth_key: wire.b64e(authKey),
      device: this.devicePayload(device),
      ...(proof ? {device_proof: proof} : {}),
    });
    if (!same)
      this.saveAccount({
        ...device,
        user_id: f.uuidBytes(readers.str(me.user_id, 'user_id')),
        username,
        ...LOCKED,
      });
    this.reauthAt = Date.now();
    if (this.account!.umk) {
      this.setStatus('ready');
    } else if (me.umk_by_password) {
      this.unlock(
        f.unlockUmk(
          'password',
          passwordKey,
          this.account!.user_id,
          wire.b64d(readers.str(me.umk_by_password, 'umk_by_password'))
        ),
        me
      );
    } else {
      this.setStatus('locked'); // after a sign-in reset: unlock with another device or the recovery code
    }
    if (this.status === 'ready') await this.syncAll(me);
    return this.status;
  }

  // --- passkeys: the page runs the browser's prompt (it can't run in a worker) and hands the result back ---------

  // The browser's options, passed on to it as they came.
  async passkeyOptions(kind: 'register' | 'signin' | 'reauth'): Promise<Json> {
    return kind === 'signin'
      ? this.api.post('passkeys/signin/options')
      : this.post(`passkeys/${kind}/options`);
  }

  async passkeys(): Promise<Passkey[]> {
    return readers.listOf(
      (await this.get('passkeys')).passkeys,
      readPasskey,
      'passkeys'
    );
  }

  async addPasskey(credential: Json, name: string): Promise<void> {
    await this.post('passkeys/register', {credential, name});
  }

  async reauthWithPasskey(credential: Json): Promise<void> {
    await this.post('passkeys/reauth', {credential});
    this.reauthAt = Date.now();
  }

  // --- push: the page subscribes in the browser; the server keeps one subscription per device ---------------

  async pushKey(): Promise<string> {
    return readers.str((await this.get('push/key')).public_key, 'public_key');
  }

  async savePushSubscription(subscription: Json): Promise<void> {
    // Again when the browser's changed, and daily anyway: the server drops one the push service calls gone.
    const body = {endpoint: subscription.endpoint, keys: subscription.keys};
    const sent = JSON.stringify(body);
    if (
      this.db.selectValue(
        'select 1 from push_sent where subscription = ? and at > ?',
        [sent, Date.now() - 86_400_000]
      )
    )
      return;
    await this.post('push/subscription', body);
    this.db.exec({
      sql: 'insert or replace into push_sent values (1, ?, ?)',
      bind: [sent, Date.now()],
    });
  }

  async removePushSubscription(): Promise<void> {
    await this.call(() => this.api.request('DELETE', 'push/subscription'));
    this.db.exec('delete from push_sent');
  }

  // A passkey signs in but doesn't unlock data (protocol.md): a new device stays locked until approved or the recovery
  // code is used. Signing in again on this device (its session expired) keeps it as it was.
  async signInWithPasskey(
    credential: Json,
    deviceName: string
  ): Promise<Status> {
    const a = this.account;
    const device = a ?? this.newDevice(deviceName);
    const me = await this.post('passkeys/signin', {
      credential,
      device: this.devicePayload(device),
    });
    if (!a)
      this.saveAccount({
        ...device,
        user_id: f.uuidBytes(readers.str(me.user_id, 'user_id')),
        username: readers.str(me.username, 'username'),
        ...LOCKED,
      });
    this.reauthAt = Date.now();
    this.setStatus(this.account!.umk ? 'ready' : 'locked');
    if (this.status === 'ready') await this.syncAll(me);
    return this.status;
  }

  // The one-time link the server admin printed (`reset_signin`): sets a new password and signs in, but data stays
  // locked until a device approval or the recovery code; then changePassword() locks the master key with it.
  async resetSignIn(o: {
    link: string;
    password: string;
    deviceName: string;
  }): Promise<Status> {
    const token = o.link.slice(o.link.indexOf('#') + 1);
    if (this.account) await this.wipe();
    const device = this.newDevice(o.deviceName);
    const me = await this.api.post('reset-signin', {
      token,
      ...newPassword(o.password).fields,
      device: this.devicePayload(device),
    });
    this.saveAccount({
      ...device,
      user_id: f.uuidBytes(readers.str(me.user_id, 'user_id')),
      username: readers.str(me.username, 'username'),
      ...LOCKED,
    });
    this.reauthAt = Date.now();
    this.setStatus('locked');
    return this.status;
  }

  // Open the key bundle with the master key, and check it matches the account's public keys.
  private unlock(umk: Bytes, me: Json): void {
    const a = this.account!;
    let b: f.KeyBundle;
    try {
      b = f.openBundle(
        umk,
        a.user_id,
        wire.b64d(readers.str(me.private_bundle, 'private_bundle'))
      );
    } catch {
      throw new Error("the master key doesn't open this account's keys");
    }
    const ok =
      wire.equal(
        signKeys(b.identitySeed).publicKey,
        wire.b64d(readers.str(me.identity_pk, 'identity_pk'))
      ) &&
      wire.equal(
        exchangePk(b.exchangeSk),
        wire.b64d(readers.str(me.exchange_pk, 'exchange_pk'))
      ) &&
      wire.equal(
        exchangePk(b.notifySk),
        wire.b64d(readers.str(me.notify_pk, 'notify_pk'))
      );
    if (!ok)
      throw new Error("the account's public keys don't match its private keys");
    this.saveAccount({...a, ...keysOf(umk, b)});
    this.setStatus('ready');
  }

  async unlockWithRecoveryCode(code: string): Promise<void> {
    const me = await this.get('me');
    let umk: Bytes;
    try {
      umk = f.unlockUmk(
        'recovery',
        wire.recoveryKey(code),
        this.account!.user_id,
        wire.b64d(readers.str(me.umk_by_recovery, 'umk_by_recovery'))
      );
    } catch {
      throw new Error("that recovery code isn't right");
    }
    this.unlock(umk, me);
    await this.syncAll(me);
  }

  // After unlocking without the password (device approval, recovery code), a user whose sign-in was reset sets a
  // password again, so it unlocks data too.
  async needsPassword(): Promise<boolean> {
    const me = this.lastMe ?? readMe(await this.get('me')); // the sync's, when there's been one
    return me.has_password === true && !me.umk_by_password;
  }

  // --- approving a new device (protocol.md, Adding a device) ---------------------------------------------------

  // On the new device: signed in, still locked. Shows the link (as a QR code) and the code to type.
  async startPairing(): Promise<{link: string; code: string}> {
    const a = this.account!;
    const secret = f.random(15);
    const pk = exchangePk(a.device_exchange_sk);
    const r = await this.post('pairing', {
      exchange_pk: wire.b64e(pk),
      mac: wire.b64e(wire.pairingMac(secret, pk)),
    });
    this.db.exec({
      sql: 'insert or replace into pairing values (1, ?, ?)',
      bind: [readers.str(r.id, 'id'), secret],
    });
    return {
      link: f.pairingLink(this.origin, {secret, exchangePk: pk}),
      code: f.pairingCode(secret),
    };
  }

  // On the new device: one check for approval. Returns true once unlocked.
  async checkPairing(): Promise<boolean> {
    const a = this.account!;
    const row = this.db.selectObject('select pairing_id, secret from pairing');
    if (!row) throw new Error('start approving this device again');
    const p = {
      pairing_id: readers.str(row.pairing_id, 'pairing_id'),
      secret: readers.bytes(row.secret, 'secret'),
    };
    const r = await this.get(`pairing/${p.pairing_id}`);
    if (r.status !== 'approved') return false;
    const sealed = wire.b64d(readers.str(r.sealed_umk, 'sealed_umk'));
    if (
      !wire.equal(
        wire.pairingMac(p.secret, sealed),
        wire.b64d(readers.str(r.mac, 'mac'))
      )
    )
      throw new Error("the approval didn't come from your other device");
    const umk = sodium.crypto_box_seal_open(
      sealed,
      exchangePk(a.device_exchange_sk),
      a.device_exchange_sk
    );
    this.db.exec('delete from pairing');
    const me = await this.get('me');
    this.unlock(umk, me);
    await this.syncAll(me);
    return true;
  }

  // On an existing device: the scanned link or the typed code. Returns the new device's name.
  // Its name, to show before approving. The new device chose it, so it's a cue, not a check.
  async waitingDevice(scannedOrTyped: string): Promise<string> {
    return (await this.waitingPairing(scannedOrTyped)).match.device_name;
  }

  async approveDevice(scannedOrTyped: string): Promise<string> {
    this.requireReauth(); // D6
    const {match, secret} = await this.waitingPairing(scannedOrTyped);
    const sealed = sodium.crypto_box_seal(
      this.account!.umk!,
      wire.b64d(match.exchange_pk)
    );
    await this.post(`pairing/${match.id}`, {
      sealed_umk: wire.b64e(sealed),
      mac: wire.b64e(wire.pairingMac(secret, sealed)),
    });
    return match.device_name;
  }

  // The waiting device the link or code points to, matched by its secret, never by anything the page passes.
  private async waitingPairing(
    scannedOrTyped: string
  ): Promise<{match: Pairing; secret: Bytes}> {
    let secret: Bytes;
    let pk: Bytes | null = null;
    try {
      ({secret, exchangePk: pk} = f.parsePairingLink(scannedOrTyped));
    } catch {
      secret = f.pairingCodeSecret(scannedOrTyped);
    }
    const pairings = readers.listOf(
      (await this.get('pairing/waiting')).pairings,
      readPairing,
      'pairings'
    );
    // Typed: the key comes from the server, so the MAC under the typed secret proves it's the new device's.
    const match = pairings.find(p => {
      const key = wire.b64d(p.exchange_pk);
      return (
        (!pk || wire.equal(pk, key)) &&
        wire.equal(wire.pairingMac(secret, key), wire.b64d(p.mac))
      );
    });
    if (!match) throw new Error('no new device is waiting with that code');
    return {match, secret};
  }

  // --- sensitive actions (D6) ----------------------------------------------------------------------------------

  async reauth(password: string): Promise<void> {
    await this.checkPassword(password);
  }

  // The password_key, once the server has confirmed the password.
  private async checkPassword(password: string): Promise<Bytes> {
    const {authKey, passwordKey} = await this.stretchFor(
      this.account!.username,
      password
    );
    await this.post('reauth', {auth_key: wire.b64e(authKey)});
    this.reauthAt = Date.now();
    return passwordKey;
  }

  // Also for the page's own sensitive steps, such as turning the app lock on or off.
  requireReauth(): void {
    if (Date.now() - this.reauthAt > REAUTH_MS)
      throw new ApiError(403, 'reauth_required', {
        message: 'Confirm your password first.',
      });
  }

  async changePassword(password: string): Promise<void> {
    const a = this.account!;
    const {fields, passwordKey} = newPassword(password);
    await this.post('password', {
      ...fields,
      umk_by_password: wire.b64e(
        f.lockUmk('password', passwordKey, a.user_id, a.umk!)
      ),
    });
    this.reauthAt = Date.now();
  }

  recoveryCode(): string {
    this.requireReauth();
    return wire.recoveryCodeText(this.account!.recovery_code!);
  }

  // A new code replaces the old one: a new recovery copy of the master key, and a key bundle holding the new code.
  async replaceRecoveryCode(): Promise<string> {
    this.requireReauth();
    const a = this.account!;
    const code = this.newRecoveryCode();
    const raw = wire.recoveryCodeBytes(code);
    const bundle = {...bundleOf(a), recoveryCode: raw};
    await this.post('recovery', {
      umk_by_recovery: wire.b64e(
        f.lockUmk('recovery', wire.recoveryKey(code), a.user_id, a.umk!)
      ),
      private_bundle: wire.b64e(f.sealBundle(a.umk!, a.user_id, bundle)),
    });
    this.saveAccount({...a, recovery_code: raw});
    return code;
  }

  // --- signing out and wiping --------------------------------------------------------------------------------

  // Sends what's waiting first. What still can't be sent (offline, say) is returned, and nothing is erased unless
  // `erase` is set: the page asks first.
  async signOut(
    erase = false
  ): Promise<
    Array<{workspace_id: string; entity_type: string; action: string}>
  > {
    if (this.status === 'ready') await this.syncAll().catch(() => {});
    const unsent = this.db.selectObjects(
      'select workspace_id, entity_type, action from outbox order by id'
    );
    if (unsent.length && !erase)
      return unsent.map(r => ({
        workspace_id: wire.hex(readers.bytes(r.workspace_id)),
        entity_type: readers.str(r.entity_type, 'entity_type'),
        action: readers.str(r.action, 'action'),
      }));
    await this.removePushSubscription().catch(() => {}); // no alerts to a browser nobody is signed in on
    await this.api.post('signout').catch(() => {});
    this.account = null; // a request still in flight now finds no session: it's signed out, not "session expired"
    await this.wipe();
    return [];
  }

  async wipe(): Promise<void> {
    await this.storage.wipe();
    this.workspaces.clear();
    this.toppedUp.clear();
    this.account = null;
    this.lastMe = null;
    this.copied.clear();
    this.db = await this.storage.open('device', true, DEVICE_SCHEMA);
    this.setStatus('signed_out');
  }

  // --- devices -----------------------------------------------------------------------------------------------

  // The server's list, and any revocation this device started but didn't finish (the server no longer lists those).
  async devices(): Promise<Device[]> {
    const unfinished = this.db
      .selectObjects('select device_id, name, lost from revoking')
      .map((r): Device => ({
        id: uuid(readers.bytes(r.device_id)),
        name: readers.str(r.name, 'name'),
        unfinished: r.lost ? 'lost' : 'signed_out',
      }));
    const listed = readers
      .listOf((await this.get('devices')).devices, readDevice, 'devices')
      .filter(d => !unfinished.some(u => u.id === d.id));
    // Certificates of yours in the logs that the server didn't list: it can't hide one from you (review B.1.2).
    const shown = new Set([...listed, ...unfinished].map(d => d.id));
    const unlisted = new Map<string, Device>();
    for (const ws of await this.activeWorkspaces()) {
      for (const [hex, c] of ws.state.devices) {
        const id = uuid(wire.fromHex(hex));
        if (c.userId === this.userHex && !c.revoked && !shown.has(id))
          unlisted.set(id, {id, name: c.name, unlisted: true});
      }
    }
    return [...listed, ...unfinished, ...unlisted.values()];
  }

  // Revoke another of your devices (after reauth). Lost or stolen: the account's keys are replaced too (D7), and
  // the password is needed to lock the new master key; the new recovery code is returned and must be shown.
  // Safe to run again after a failure: what's done is skipped.
  async revokeDevice(
    deviceId: string,
    lost: boolean,
    password?: string
  ): Promise<string | null> {
    // D7 locks the new master key with the password, so it's checked before anything changes.
    const passwordKey =
      lost && password !== undefined
        ? await this.checkPassword(password)
        : null;
    if (lost && !passwordKey && (await this.get('me')).has_password)
      throw new Error('your password is needed to replace your keys');
    // Listed, with Finish, until every step is done. Named while the server still lists it; a retry keeps that name.
    const id = f.uuidBytes(deviceId);
    const retry = !!this.db.selectValue(
      'select 1 from revoking where device_id = ?',
      [id]
    );
    const name =
      readers
        .listOf((await this.get('devices')).devices, readDevice, 'devices')
        .find(d => d.id === deviceId)?.name ?? 'A device';
    this.db.exec({
      sql: 'insert into revoking values (?, ?, ?) on conflict (device_id) do update set lost = max(lost, excluded.lost)',
      bind: [id, name, lost ? 1 : 0],
    });
    try {
      await this.post(`devices/${deviceId}/revoke`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        // already revoked, on an earlier try
      } else {
        // Refused on a first try (say, the password check is stale): nothing happened, so nothing to finish. A retry, a
        // server error or no connection stays listed: an earlier try may have got through.
        if (
          !retry &&
          e instanceof ApiError &&
          e.status >= 400 &&
          e.status < 500
        )
          this.db.exec({
            sql: 'delete from revoking where device_id = ?',
            bind: [id],
          });
        throw e;
      }
    }
    for (const ws of await this.activeWorkspaces()) {
      await this.pull(ws); // its certificate may have arrived since this device last read the log
      const cert = ws.state.devices.get(wire.hex(id));
      if (cert && !cert.revoked)
        await this.postControl(ws, () => ({
          type: 'revoke-device',
          fields: {device_id: id, lost},
        }));
    }
    const code = lost ? await this.replaceKeys(passwordKey) : null;
    this.db.exec({sql: 'delete from revoking where device_id = ?', bind: [id]});
    return code;
  }

  // Resumable: the new keys are saved before the first workspace hears of them, and reused if this is run again.
  private async replaceKeys(passwordKey: Bytes | null): Promise<string> {
    const a = this.account!;
    const old = this.me();
    const row = this.db.selectObject(
      'select umk, identity_seed, exchange_sk, notify_sk, recovery_code from pending_keys'
    );
    let p: AccountKeys | undefined = row && {
      umk: maybeBytes(row.umk, 'umk'),
      identity_seed: maybeBytes(row.identity_seed, 'identity_seed'),
      exchange_sk: maybeBytes(row.exchange_sk, 'exchange_sk'),
      notify_sk: maybeBytes(row.notify_sk, 'notify_sk'),
      recovery_code: maybeBytes(row.recovery_code, 'recovery_code'),
    };
    if (!p) {
      p = {
        umk: f.random(32),
        identity_seed: f.random(32),
        exchange_sk: f.random(32),
        notify_sk: f.random(32),
        recovery_code: f.random(20),
      };
      this.db.exec({
        sql: 'insert into pending_keys values (1, ?, ?, ?, ?, ?)',
        bind: [
          p.umk,
          p.identity_seed,
          p.exchange_sk,
          p.notify_sk,
          p.recovery_code,
        ],
      });
    }
    const umk = p.umk!;
    const bundle = bundleOf(p);
    const code = wire.recoveryCodeText(bundle.recoveryCode);
    const identity = signKeys(bundle.identitySeed);
    const newExchangePk = exchangePk(bundle.exchangeSk);
    for (const ws of await this.activeWorkspaces()) {
      // each just read by revokeDevice, its only caller
      if (
        wire.equal(
          ws.state.members.get(this.userHex)!.identityPk,
          identity.publicKey
        )
      )
        continue; // done on an earlier run
      const proof = sodium.crypto_sign_detached(
        wire.replaceKeysProofInput(
          ws.id,
          old.identityPk,
          identity.publicKey,
          newExchangePk
        ),
        identity.privateKey
      );
      // Every epoch's key, sealed to the new exchange key, worked out after reading the latest log.
      await this.postControl(ws, () => ({
        type: 'replace-keys',
        fields: {
          identity_pk: identity.publicKey,
          exchange_pk: newExchangePk,
          proof,
          keep: a.device_id,
        }, // its other certificates go
        wrapped: [...ws.allKeys(old)].map(([epoch, key]) =>
          wrapKey(epoch, a.user_id, key, newExchangePk)
        ),
      }));
    }
    await this.post('account/keys', {
      identity_pk: wire.b64e(identity.publicKey),
      exchange_pk: wire.b64e(newExchangePk),
      notify_pk: wire.b64e(exchangePk(bundle.notifySk)),
      private_bundle: wire.b64e(f.sealBundle(umk, a.user_id, bundle)),
      umk_by_recovery: wire.b64e(
        f.lockUmk('recovery', wire.recoveryKey(code), a.user_id, umk)
      ),
      ...(passwordKey && {
        umk_by_password: wire.b64e(
          f.lockUmk('password', passwordKey, a.user_id, umk)
        ),
      }), // none for passkey-only accounts
    });
    this.saveAccount({...a, ...p});
    this.db.exec('delete from pending_keys');
    await this.syncAll(); // earners' devices (this one included) rotate every workspace
    return code;
  }

  // --- workspaces --------------------------------------------------------------------------------------------

  // Workspaces this device added, by when: a refresh only takes for gone those it had before it asked for its list.
  private adds = 0;
  private addedAt = new Map<string, number>();

  private async addWorkspace(
    id: Bytes,
    kind: string,
    saved: boolean,
    createHash: Bytes | null,
    sync = true
  ): Promise<Workspace> {
    const hex = wire.hex(id);
    this.db.exec({
      sql: 'insert or ignore into workspaces (id, kind, saved, create_hash) values (?, ?, ?, ?)',
      bind: [id, kind, saved ? 1 : 0, createHash],
    });
    this.addedAt.set(hex, ++this.adds);
    this.emit({type: 'workspaces'});
    const ws = await this.open(hex);
    if (sync) await this.sync(hex);
    return ws;
  }

  private async open(hex: string): Promise<Workspace> {
    let ws = this.workspaces.get(hex);
    if (ws) return ws;
    const row = this.db.selectObject('select * from workspaces where id = ?', [
      wire.fromHex(hex),
    ]);
    if (!row) throw new Error('no such workspace on this device');
    const db = await this.storage.open(
      `ws-${hex}`,
      !!row.saved,
      WORKSPACE_SCHEMA
    );
    ws = new Workspace(
      wire.fromHex(hex),
      db,
      readers.opt(readers.bytes)(row.create_hash) ?? null
    );
    const id = ws.id;
    ws.pending = (): Pending[] =>
      this.db
        .selectObjects(
          'select * from outbox where workspace_id = ? order by id',
          [id]
        )
        .map(readPending);
    this.workspaces.set(hex, ws);
    return ws;
  }

  private async activeWorkspaces(): Promise<Workspace[]> {
    const rows = this.db.selectObjects(
      "select id from workspaces where status = 'ok'"
    );
    return Promise.all(rows.map(r => this.open(wire.hex(readers.bytes(r.id)))));
  }

  async listWorkspaces() {
    const out = [];
    for (const r of this.db.selectObjects(
      'select id, kind, status, reason from workspaces order by rowid'
    )) {
      const hex = wire.hex(readers.bytes(r.id));
      const ws = await this.open(hex);
      const member = ws.state.members.get(this.userHex);
      const own = ws.record();
      out.push({
        id: hex,
        kind: readers.str(r.kind, 'kind'),
        status: readers.str(r.status, 'status'),
        reason: readers.nullable(readers.str)(r.reason, 'reason'),
        name: readers.opt(readers.str)(own?.name) ?? null,
        currency: readers.opt(readers.str)(own?.currency) ?? null, // the main currency, once set
        role: member?.active ? member.role : null,
        scopes: member?.active ? [...rules.scopes(ws.state, this.userHex)] : [], // what this user may write here
        pending: Number(
          this.db.selectValue(
            'select count(*) from outbox where workspace_id = ?',
            [readers.bytes(r.id)]
          )
        ),
        syncFailure: this.failures.get(hex) ?? null,
        serverProblems: ws.serverProblems().length,
        download: this.downloads.get(hex) ?? null, // a snapshot coming in (7a)
        snapshotNotice: this.snapshotNotice(ws), // a difference a check found (13a)
      });
    }
    return out;
  }

  async createHousehold(name: string): Promise<string> {
    const me = this.me();
    const id = f.newId();
    const key = f.random(32);
    await this.post('workspaces', {
      id: uuid(id),
      entries: this.newWorkspaceEntries(me, id, 'household', key),
      wrapped_keys: [wrapKey(0, me.userId, key, me.exchangePk)],
    });
    const hex = wire.hex(id);
    await this.addWorkspace(id, 'household', true, null);
    await this.write(hex, 'workspace', id, 'create', {name}, false);
    await this.write(
      hex,
      'profile',
      me.userId,
      'create',
      {name: this.account!.username},
      false
    );
    await this.sync(hex); // both in one send
    return hex;
  }

  // The workspace list from the server: add new ones (made on another device, or joined). One no longer listed is
  // kept, marked "gone": the server could be wrong (say, restored from an old backup), and departed members keep
  // what they had anyway.
  // asOf: how many workspaces this device had added when the list was asked for. One added since can't be in it yet:
  // a household made while a refresh was under way was taken for gone, and its first changes refused.
  private lastMe: ServerMe | null = null;
  private async refresh(given?: Json, asOf = this.adds): Promise<void> {
    const me = (this.lastMe = readMe(given ?? (await this.get('me'))));
    if (this.lockIfReplaced(me)) return;
    const listed = new Map(
      me.workspaces.map(w => [wire.hex(f.uuidBytes(w.id)), w])
    );
    let changed = false; // the list itself: a status change announces its own workspace
    for (const r of this.db.selectObjects(
      'select id, status, saved from workspaces'
    )) {
      const hex = wire.hex(readers.bytes(r.id));
      const w = listed.get(hex);
      if (!w) {
        if ((this.addedAt.get(hex) ?? 0) > asOf) continue;
        if (r.status !== 'gone') {
          this.setWorkspaceStatus(
            hex,
            'gone',
            "you're no longer a member, or the server lost it"
          );
          this.notify(
            `gone:${hex}:${Date.now()}`,
            'gone',
            readers.bytes(r.id),
            Date.now()
          ); // leaving drops the row first
        }
        continue;
      }
      if (r.status === 'gone') this.setWorkspaceStatus(hex, 'ok', null);
    }
    for (const [hex, w] of listed) {
      // Let in: new here, or a former member back in a workspace this device still holds, marked gone.
      const joining = this.db.selectObject(
        'select invite_id, create_hash from joining where workspace_id = ?',
        [wire.fromHex(hex)]
      );
      this.db.exec({
        sql: 'delete from joining where workspace_id = ?',
        bind: [wire.fromHex(hex)],
      });
      changed ||= this.db.changes() > 0;
      if (
        !this.db.selectValue('select 1 from workspaces where id = ?', [
          wire.fromHex(hex),
        ])
      ) {
        changed = true;
        // Viewers keep no saved copy (prompt_enhancement.md, Decisions).
        this.db.exec({
          sql: 'insert into workspaces (id, kind, saved, create_hash) values (?, ?, ?, ?)',
          bind: [
            wire.fromHex(hex),
            w.kind,
            ['earner', 'spender'].includes(w.role) ? 1 : 0,
            readers.opt(readers.bytes)(joining?.create_hash) ?? null,
          ], // a custom role starts unsaved; the first sync saves it if it writes
        });
      }
      if (joining) {
        this.needsProfile.add(hex);
        this.notify(
          `let-in:${hex}:${wire.hex(readers.bytes(joining.invite_id))}`,
          'let-in',
          wire.fromHex(hex),
          Date.now()
        );
      }
    }
    for (const d of me.waiting_devices ?? []) {
      if (d.id !== uuid(this.me().deviceId))
        this.notify(
          `device-waiting:${d.pairing}`,
          'device-waiting',
          null,
          Date.parse(d.since),
          {device: d.id, name: d.name}
        ); // each time it waits
    }
    this.db.exec({
      sql: 'delete from notifications where at < ?',
      bind: [Date.now() - 90 * 86_400_000],
    });
    if (changed) this.emit({type: 'workspaces'});
  }

  // Another device replaced the account's keys (D7): this one locks, and unlocks again (password, recovery code or
  // another device) before it can read keys sealed to the new ones. A key replacement this device is making
  // itself (pending_keys) isn't another device's.
  private lockIfReplaced(me: ServerMe): boolean {
    const a = this.account!;
    if (this.db.selectValue('select 1 from pending_keys')) return false;
    if (!a.umk) return true; // another workspace's sync, at the same time, just locked it
    const mine = this.me();
    if (
      wire.equal(mine.identityPk, wire.b64d(me.identity_pk)) &&
      wire.equal(mine.exchangePk, wire.b64d(me.exchange_pk))
    )
      return false;
    this.saveAccount({...a, ...LOCKED});
    this.setStatus('locked');
    return true;
  }

  // The local copy goes; the next open starts it again, empty.
  private discardCopy(hex: string): void {
    this.workspaces.delete(hex);
    this.storage.drop(`ws-${hex}`);
  }

  private dropWorkspace(hex: string): void {
    this.discardCopy(hex);
    for (const k of [`rules:${hex}`, `reminders:${hex}`])
      this.toppedUp.delete(k);
    for (const t of [
      'workspaces',
      'outbox',
      'import_queue',
      'attention',
      'notifications',
      'snapshot_notes',
    ])
      this.db.exec({
        sql: `delete from ${t} where ${t === 'workspaces' ? 'id' : 'workspace_id'} = ?`,
        bind: [wire.fromHex(hex)],
      });
    this.emit({type: 'workspaces'});
  }

  // --- notifications ---------------------------------------------------------------------------------------------

  // Recorded once each (by key), kept 90 days, read or unread on this device only. `at` is when it happened.
  // Sealed alerts (answers 5b, 10, 15): to whoever owns an account a spend or refund you're sending names, sealed to their
  // notification key and signed with your identity key, so the server learns only that one member alerted another.
  private alertsFor(
    ws: Workspace,
    items: Pending[]
  ): Array<{to: Bytes; what: wire.AlertWhat}> {
    const ctx = ws.context();
    const out: Array<{to: Bytes; what: wire.AlertWhat}> = [];
    const seen = new Set<string>(); // one per entry: its edits sent together say it once
    for (const p of items) {
      if (p.entity_type === 'workspace' && p.action === 'update') {
        // the month's day changed, or a month started early: other earners (1a, PR 4)
        const sent = wire.decode(p.payload);
        if (!('days' in sent) && !('early' in sent)) continue;
        const on = localDay(new Date(p.client_time));
        const action =
          'days' in sent
            ? 'day'
            : wire.fieldsList(sent.early ?? []).some(x => x.on === on)
              ? 'early'
              : 'undo';
        for (const [u, m] of ws.state.members) {
          if (
            m.active &&
            u !== this.userHex &&
            rules.may(ws.state, u, 'model', 'create')
          )
            out.push({
              to: wire.fromHex(u),
              what: {
                workspace: ws.id,
                type: 'workspace',
                action,
                entity: ws.id,
              },
            });
        }
        continue;
      }
      if (p.entity_type === 'model' && p.action === 'create') {
        // a draft made live: to the other earners (2a, round 2)
        for (const [u, m] of ws.state.members) {
          if (
            m.active &&
            u !== this.userHex &&
            rules.may(ws.state, u, 'model', 'create')
          )
            out.push({
              to: wire.fromHex(u),
              what: {
                workspace: ws.id,
                type: 'model',
                action: 'create',
                entity: p.entity_id,
              },
            });
        }
        continue;
      }
      if (
        DEBT_TYPES.includes(p.entity_type) &&
        !seen.has(wire.hex(p.entity_id))
      ) {
        // its two people, not you (9a)
        seen.add(wire.hex(p.entity_id));
        const x = ws.entity(p.entity_type, p.entity_id)?.fields ?? {};
        for (const u of [x.paid_by, x.paid_for ?? x.paid_to]) {
          if (u instanceof Uint8Array && wire.hex(u) !== this.userHex)
            out.push({
              to: u,
              what: {
                workspace: ws.id,
                type: p.entity_type,
                action: p.action,
                entity: p.entity_id,
              },
            });
        }
        continue;
      }
      if (
        !MEMBER_ACCOUNT_TYPES.includes(p.entity_type) ||
        seen.has(wire.hex(p.entity_id))
      )
        continue;
      const e = ws.entity(p.entity_type, p.entity_id);
      if (!e || e.fields.import !== undefined) continue; // an import, or undoing one, alerts nobody per entry
      seen.add(wire.hex(p.entity_id));
      const sides =
        p.entity_type === 'transfer'
          ? [e.fields.from, e.fields.to]
          : [e.fields.account];
      const owners = new Set<string>();
      for (const a of sides) {
        const m = ctx.member(readers.bytes(a));
        if (m && wire.hex(m.owner) !== this.userHex)
          owners.add(wire.hex(m.owner)); // your own: no alert (10c, 23b)
      }
      for (const o of owners)
        out.push({
          to: wire.fromHex(o),
          what: {
            workspace: ws.id,
            type: p.entity_type,
            action: p.action,
            entity: p.entity_id,
          },
        });
    }
    return out;
  }

  // An alert's words, written by its recipient from its own copy (review A.7): "Partner paid ₹340.00 for Cabs from your
  // Credit card", "Partner moved ₹35,000.00 from your Savings to Joint savings". Null if the copy doesn't have it yet.
  private alertText(
    ws: Workspace,
    type: string,
    action: string,
    x: wire.Fields,
    by: string
  ): string | null {
    if (DEBT_TYPES.includes(type))
      return this.debtNews(ws, type, action, x, by);
    if (type === 'workspace') {
      // the month's day (version 23): its newest change, as the copy has it
      const early = wire.fieldsList(x.early ?? []);
      if (action === 'day')
        return dayText(
          by,
          {days: wire.fieldsList(x.days ?? []).slice(0, -1)},
          {days: x.days}
        );
      if (action === 'early' && early.length)
        return dayText(by, {early: early.slice(0, -1)}, {early});
      return action === 'undo' ? `${by} undid an early start` : null;
    }
    if (type === 'model')
      return modelText(
        by,
        readers.str(x.reason),
        wire.list(x.changed).length,
        monthName(readers.str(x.from), monthDays(ws.record()))
      );
    const ctx = ws.context();
    const mine = (a: unknown) => {
      const m = a instanceof Uint8Array ? ctx.member(a) : null;
      return m && wire.hex(m.owner) === this.userHex ? m : null;
    };
    if (type === 'transfer') {
      const side = mine(x.from) ? 'from' : mine(x.to) ? 'to' : null;
      if (!side) return null;
      const m = mine(x[side])!;
      const n = sideAmount(x, side);
      const other =
        this.accountName(
          ws,
          readers.bytes(x[side === 'from' ? 'to' : 'from'])
        ) ?? undefined;
      return paidFromText({
        by,
        type,
        action,
        yours: yourAccount(m),
        amount: memberAmount(n, m),
        side,
        other,
      });
    }
    const m = mine(x.account);
    if (!m || (type !== 'spend' && type !== 'refund')) return null;
    const head =
      readers.opt(readers.str)(
        ws.entity('head', readers.bytes(x.head))?.fields.name
      ) ?? undefined;
    return paidFromText({
      by,
      type,
      action,
      yours: yourAccount(m),
      amount: memberAmount(readers.num(x.amount), m),
      head,
    });
  }

  // A debt or settling that names you, in words (9a); null if it doesn't name you.
  private debtNews(
    ws: Workspace,
    type: string,
    action: string,
    x: wire.Fields,
    by: string
  ): string | null {
    const other = type === 'debt' ? x.paid_for : x.paid_to;
    if (!(x.paid_by instanceof Uint8Array) || !(other instanceof Uint8Array))
      return null;
    const paid = wire.hex(x.paid_by) === this.userHex;
    if (!paid && wire.hex(other) !== this.userHex) return null;
    const name = (u: Bytes) =>
      readers.opt(readers.str)(ws.entity('profile', u)?.fields.name) ??
      'A member'; // kept once they've left (7a)
    const amount = formatAmount(
      readers.num(x.amount),
      readers.str(x.currency),
      readers.num(x.minor)
    );
    return debtText({
      by,
      type,
      action,
      amount,
      other: name(paid ? other : x.paid_by),
      you: paid ? 'paid' : 'owe',
    });
  }

  // Once the changes are in the log (15c). Not again if this fails: your copy in their books still tells them.
  // Queued with a recurring occurrence: sent on its day, under IDs from its change, so withdrawing it withdraws them (9a).
  // change: the queued occurrence they tell about; the server drops them with it (review A.24). False if they didn't go.
  private async sendAlerts(
    ws: Workspace,
    alerts: Array<{to: Bytes; what: wire.AlertWhat}>,
    at = Date.now(),
    change: Bytes | null = null
  ): Promise<boolean> {
    if (!alerts.length) return true;
    const me = this.me();
    const reminders = alerts.flatMap(({to, what}) => {
      const cert = [...ws.state.devices.values()]
        .filter(d => d.userId === wire.hex(to) && !d.revoked)
        .at(-1);
      if (!cert) return [];
      const sealed = f.sealAlert(
        what,
        me.userId,
        to,
        at,
        me.identitySk,
        cert.notifyPk
      );
      return [
        {
          id: change ? alertId(change, to) : uuid(f.random(16)),
          workspace_id: uuid(ws.id),
          recipient: uuid(to),
          sealed: wire.b64e(sealed),
          send_at: at,
          ...(change ? {change_id: uuid(change)} : {}),
        },
      ];
    });
    return (
      !reminders.length ||
      this.post('reminders', {reminders}).then(
        () => true,
        () => false
      )
    );
  }

  // A sealed alert the service worker was sent, opened by this tab (15a b): its text, or null if it doesn't check out.
  openAlert(sealed: string): {title: string; body: string} | null {
    const a = this.account;
    if (!a?.notify_sk) return null;
    const x = f.openAlert(wire.b64d(sealed), a.notify_sk, a.user_id, (u, w) => {
      const m = this.workspaces
        .get(wire.hex(w))
        ?.state.members.get(wire.hex(u));
      return m?.active ? m.identityPk : null; // a member of the workspace it names, now
    });
    const ws = x && this.workspaces.get(wire.hex(x.workspace));
    if (!x || !ws) return null;
    // Each shown once: a replay within its 2 days gets nothing (review A.15).
    const hash = sodium.crypto_generichash(32, wire.b64d(sealed), null);
    this.db.exec({
      sql: 'delete from seen_alerts where at < ?',
      bind: [Date.now() - 2 * 86_400_000],
    });
    if (this.db.selectValue('select 1 from seen_alerts where hash = ?', [hash]))
      return null;
    this.db.exec({
      sql: 'insert into seen_alerts (hash, at) values (?, ?)',
      bind: [hash, Date.now()],
    });
    if (x.type === 'remind') {
      // your own reminder (step 4, part 4): its words from your copy, now
      if (!wire.equal(x.from, a.user_id)) return null; // only from yourself (review A.15)
      const [kind, due, when] = x.action.split(':');
      const r = this.reminderText(ws, {
        kind,
        due,
        when,
        ref: wire.hex(x.entity),
      });
      return {
        title: readers.opt(readers.str)(ws.record()?.name) ?? 'ironbank',
        body: r.text,
      };
    }
    if (x.type === 'snapshot') {
      // a snapshot that didn't check out on another member's device (Q4 b)
      const [seqText, madeText, kind] = x.action.split(':');
      const [seq, madeAt, differed] = [
        Number(seqText),
        Number(madeText),
        kind === 'differed',
      ]; // a check found it didn't match (13b)
      const device = wire.hex(x.entity);
      this.notify(
        `snapshot-bad:${ws.hex}:${seq}${differed ? ':differed' : ''}`,
        'snapshot-bad',
        ws.id,
        Date.now(),
        {by: wire.hex(x.from), device, seq, madeAt: madeAt || null, differed}
      );
      const owner = ws.state.devices.get(device)?.userId;
      const maker = owner
        ? `${alertName(ws.entity('profile', wire.fromHex(owner))?.fields.name)}'s device`
        : null;
      const name = readers.opt(readers.str)(ws.record()?.name) ?? 'ironbank';
      return {
        title: name,
        body: snapshotText(
          name,
          maker,
          madeAt
            ? new Date(madeAt).toLocaleDateString('en-GB', {
                day: 'numeric',
                month: 'short',
              })
            : null,
          differed
        ),
      };
    }
    const by = alertName(ws.entity('profile', x.from)?.fields.name);
    // The action as the log has it, not as the sender says; one not read yet gets the general words (review A.15).
    const did =
      ws.lastActionBy(x.type, x.entity, x.from) === x.action ? x.action : null;
    const e = did ? ws.entity(x.type, x.entity) : null;
    const body =
      (e && this.alertText(ws, x.type, did!, e.fields, by)) ??
      `${by} ${did === 'create' ? 'added' : did === 'delete' ? 'deleted' : did === 'restore' ? 'restored' : did ? 'changed' : 'made a change to'} an entry with one of your accounts. Open ironbank to see which.`;
    return {
      title: readers.opt(readers.str)(ws.record()?.name) ?? 'ironbank',
      body,
    };
  }

  // A change that didn't count: kept for "needs attention", and told once in the notifications under key, if any.
  private recordAttention(
    ws: Workspace,
    a: Omit<Attention, 'seq'>,
    key: (id: number) => string | null
  ): void {
    this.db.exec({
      sql: 'insert into attention (workspace_id, code, entity_type, entity_id, action, payload, client_time) values (?, ?, ?, ?, ?, ?, ?)',
      bind: [
        ws.id,
        a.code,
        a.entityType,
        a.entityId,
        a.action,
        a.payload,
        a.clientTime,
      ],
    });
    const k = key(Number(this.db.selectValue('select last_insert_rowid()')));
    if (k)
      this.notify(k, 'didnt-count', ws.id, Date.now(), {
        code: a.code,
        entityType: a.entityType,
        action: a.action,
      });
  }

  private notify(
    key: string,
    kind: string,
    workspaceId: Bytes | null,
    at: number,
    data: NoteData = {},
    read = false
  ): void {
    this.db.exec({
      sql: 'insert or ignore into notifications (key, kind, workspace_id, data, at, read) values (?, ?, ?, ?, ?, ?)',
      bind: [key, kind, workspaceId, JSON.stringify(data), at, read ? 1 : 0],
    });
    if (this.db.changes() > 0) this.emit({type: 'notifications'});
  }

  // From the log: someone joining, this user's role changed by someone else, and another of their devices signed out
  // (one entry per workspace, so keyed by the device).
  private noteControl(
    ws: Workspace,
    control: Array<{seq: number; body: wire.Fields}>,
    after: number
  ): void {
    const me = this.userHex;
    for (const {seq, body} of control) {
      if (seq <= after) continue;
      const signer = wire.hex(readers.bytes(body.signer));
      const at = readers.num(body.time);
      if (body.type === 'join' && wire.hex(readers.bytes(body.member)) !== me) {
        const member = wire.hex(readers.bytes(body.member));
        this.notify(`joined:${ws.hex}:${seq}`, 'joined', ws.id, at, {
          member,
          role:
            ws.state.invites.get(wire.hex(readers.bytes(body.invite_id)))
              ?.role ?? null,
        });
      } else if (
        body.type === 'role' &&
        wire.hex(readers.bytes(body.member)) === me &&
        signer !== me
      ) {
        this.notify(`role:${ws.hex}:${seq}`, 'role', ws.id, at, {
          role: readers.str(body.role, 'role'),
          by: signer,
        });
      } else if (body.type === 'revoke-device' && signer === me) {
        const device = wire.hex(readers.bytes(body.device_id));
        if (device === wire.hex(this.me().deviceId)) continue;
        const mine = !!this.db.selectValue(
          'select 1 from revoking where device_id = ?',
          [wire.fromHex(device)]
        ); // this device is doing it: read
        this.notify(
          `device-revoked:${device}`,
          'device-revoked',
          null,
          at,
          {
            device,
            name: ws.state.devices.get(device)?.name ?? null,
            lost: body.lost === true,
          },
          mine
        );
      }
    }
  }

  // Newest first, with names as this device knows them now: a member's own name for their household (or, before
  // they've set it, their username, when online), and role names.
  async notifications(): Promise<Notification[]> {
    const rows = this.db.selectObjects(
      'select id, kind, workspace_id, data, at, read from notifications order by at desc, id desc'
    );
    const open = new Map<string, Workspace | null>();
    const ids = new Map<string, Set<string>>(); // the people each held workspace's notifications name
    const parsed = [];
    for (const r of rows) {
      const hex = r.workspace_id
        ? wire.hex(readers.bytes(r.workspace_id))
        : null;
      const data = readNote(JSON.parse(readers.str(r.data)));
      // Only households this device holds: never a copy of one it asked to join and wasn't let in to.
      const held =
        hex &&
        this.db.selectValue('select 1 from workspaces where id = ?', [
          readers.bytes(r.workspace_id),
        ]);
      if (hex && !open.has(hex))
        open.set(hex, held ? await this.open(hex).catch(() => null) : null);
      if (hex && open.get(hex))
        for (const id of [data.member, data.by])
          if (id) ids.set(hex, (ids.get(hex) ?? new Set()).add(id));
      parsed.push({r, hex, data});
    }
    const names = new Map<string, Record<string, {name: string | null}>>();
    for (const [hex, people] of ids)
      names.set(hex, await this.nameMap(hex, open.get(hex)!, people));
    return parsed.map(({r, hex, data: stored}) => {
      const data: Notification = {
        id: readers.num(r.id, 'id'),
        kind: readers.str(r.kind, 'kind'),
        workspaceId: hex,
        at: readers.num(r.at, 'at'),
        read: !!r.read,
        ...stored,
      };
      const ws = hex ? open.get(hex) : null;
      const kind = readers.str(r.kind, 'kind'); // the row's: a reminder's data has a kind of its own
      if (ws && data.member) {
        data.who = names.get(hex!)![data.member].name;
        data.whoIsUsername = !ws.entity('profile', wire.fromHex(data.member)); // labelled: the server could relabel it
      }
      if (ws && data.by) {
        data.byName = names.get(hex!)![data.by].name;
        data.byIsUsername =
          !!data.byName && !ws.entity('profile', wire.fromHex(data.by)); // labelled, as above
      }
      const entityType = readers.opt(readers.str)(data.entityType) ?? '';
      if (ws && data.entity && kind !== 'model')
        data.entry = this.entryJson(ws, entityType, wire.fromHex(data.entity));
      if (ws && kind === 'paid-from' && data.entry)
        data.yours = this.yourSide(
          ws,
          entityType,
          wire.fromHex(readers.str(data.entity, 'entity')),
          readers.num(data.seq, 'seq')
        );
      if (ws && kind === 'debt') {
        // as it was when it happened, named as now
        const seq = readers.num(data.seq, 'seq');
        const x = ws.fieldsAt(
          entityType,
          wire.fromHex(readers.str(data.entity, 'entity')),
          data.action === 'delete' ? seq - 1 : seq
        ).fields;
        data.text = this.debtNews(
          ws,
          entityType,
          readers.str(data.action, 'action'),
          x,
          data.byName ?? 'Someone'
        );
      }
      if (ws && kind === 'reminder')
        Object.assign(data, this.reminderText(ws, reminderData(data)));
      if (ws && kind === 'model' && entityType === 'workspace') {
        // the month's day (version 23)
        const at = (n: number) => ws.fieldsAt('workspace', ws.id, n).fields;
        const seq = readers.num(data.seq, 'seq');
        data.text =
          dayText(data.byName ?? 'Someone', at(seq - 1), at(seq)) ??
          `${data.byName ?? 'Someone'} changed the month's day`;
      } else if (ws && kind === 'model')
        data.text = this.alertText(
          ws,
          'model',
          'create',
          ws.entity('model', wire.fromHex(readers.str(data.entity, 'entity')))
            ?.fields ?? {},
          data.byName ?? 'Someone'
        );
      if (ws && kind === 'snapshot-bad')
        data.maker = this.deviceName(ws, readers.str(data.device, 'device'));
      if (ws && data.role) data.roleName = this.roleName(ws, data.role);
      return data;
    });
  }

  unreadNotifications(): number {
    return Number(
      this.db.selectValue('select count(*) from notifications where read = 0')
    );
  }

  // One, or all (no id).
  markRead(id?: number): void {
    this.db.exec({
      sql: `update notifications set read = 1 where read = 0${id === undefined ? '' : ' and id = ?'}`,
      bind: id === undefined ? [] : [id],
    });
    if (this.db.changes() > 0) this.emit({type: 'notifications'});
  }

  // --- sync ------------------------------------------------------------------------------------------------------

  // `me`: the account as the server just returned it (signing in, unlocking), so it isn't fetched again.
  // A `me` just fetched (signing in or unlocking) serves the next pass, even one queued without it: becoming ready
  // has the worker queue one before the caller gets here.
  private freshMe: Json | null = null;
  syncAll(me?: Json): Promise<void> {
    if (me) this.freshMe = me;
    return this.coalesce('all', () => this.syncAllOnce());
  }

  // Opening or waking: one pass, which the worker and the page share. syncAll would queue a second one after it.
  private catchingUp: Promise<void> | null = null;
  catchUp(): Promise<void> {
    return (this.catchingUp ??= this.syncAll().finally(
      () => (this.catchingUp = null)
    ));
  }

  private async syncAllOnce(): Promise<void> {
    const me = this.freshMe ?? undefined; // taken even if this pass stops here, so a later one can't use it stale
    this.freshMe = null;
    if (this.status !== 'ready') return;
    await this.refresh(me);
    if (this.status !== 'ready') return;
    const rows = this.db.selectObjects(
      "select id from workspaces where status = 'ok'"
    );
    const results = await Promise.allSettled(
      rows.map(r => this.sync(wire.hex(readers.bytes(r.id))))
    ); // all at once
    const failed = results.find(r => r.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  }

  // "Verify this workspace": rebuild the local copy from the whole log, e.g. after it stopped as unverifiable.
  async reverify(hex: string): Promise<string> {
    this.discardCopy(hex);
    this.setWorkspaceStatus(hex, 'ok', null);
    this.replayAll.add(hex); // never from a snapshot: this is the check of one
    try {
      await this.sync(hex);
    } finally {
      this.replayAll.delete(hex);
    }
    return this.workspaceStatus(hex);
  }

  // Remove a workspace's copy from this device (one that's gone, or can't be verified).
  forgetWorkspace(hex: string): void {
    this.dropWorkspace(hex);
  }

  // topUps "after": a save's sync, which doesn't wait for the recurring and reminder top-ups (review C.4.1).
  async sync(hex: string, topUps: 'wait' | 'after' = 'wait'): Promise<void> {
    await this.coalesce(hex, () =>
      this.noteFailure(hex, () => this.syncOnce(hex))
    );
    if (topUps === 'wait') await this.topUps(hex);
    else void this.topUps(hex).catch(() => {}); // tried again with the next sync
  }

  // The recurring entries queued ahead and your own reminders, each skipped when nothing it reads has changed
  // since it last ran: the types it reads, its member's role and devices, and the hour.
  private topUps(hex: string): Promise<void> {
    return this.coalesce(`top:${hex}`, async () => {
      const ws = await this.open(hex);
      if (
        !this.online ||
        this.status !== 'ready' ||
        this.workspaceStatus(hex) !== 'ok' ||
        !rules.isMember(ws.state, this.userHex)
      )
        return;
      const me = ws.state.members.get(this.userHex);
      const at = `${Math.floor(Date.now() / 3_600_000)}|${me?.role}|${ws.state.epoch}|${ws.state.devices.size}|${ws.state.members.size}`;
      const of = (types: string[]) =>
        `${at}|${types.map(t => ws.typeVersion(t)).join(',')}`;
      const rulesKey = of([
        'rule',
        'due',
        'account',
        'head',
        'workspace',
        'profile',
        'emi',
      ]); // an EMI recorded by hand makes its date
      if (this.toppedUp.get(`rules:${hex}`) !== rulesKey) {
        await this.topUpRules(ws);
        this.toppedUp.set(`rules:${hex}`, rulesKey);
      }
      const ps = this.personalHex();
      const remindersKey = `${of(['rule', 'due', 'account', 'export', 'workspace', ...ENTRY_TYPES])}|${ps ? (await this.open(ps)).version : ''}|${JSON.stringify(await this.reminderPrefs())}`;
      if (this.toppedUp.get(`reminders:${hex}`) !== remindersKey) {
        await this.topUpReminders(ws);
        this.toppedUp.set(`reminders:${hex}`, remindersKey);
      }
    });
  }

  isOnline(): boolean {
    return this.online;
  }

  // A failed sync is noted once, here, for the screens; the next one that works clears it. Being offline, signed out or
  // revoked isn't a failure of this workspace.
  private async noteFailure(
    hex: string,
    run: () => Promise<void>
  ): Promise<void> {
    try {
      await run();
      if (this.failures.delete(hex)) this.emit({type: 'workspace', id: hex});
    } catch (e) {
      if (!(e instanceof ApiError && (e.code === 'offline' || e.endsSession))) {
        this.failures.set(hex, e instanceof Error ? e.message : String(e));
        this.emit({type: 'workspace', id: hex});
      }
      throw e;
    }
  }

  // For a live update: once any sync in flight is done, sync only if this device still lacks entries up to `lastSeq`.
  // Opening the app, or this device's own send coming back, then costs nothing more.
  private async syncIfBehind(hex: string, lastSeq: number): Promise<void> {
    await (this.running.get(hex) ?? Promise.resolve()).catch(() => {});
    if ((await this.open(hex)).appliedSeq < lastSeq) await this.sync(hex);
  }

  // At most one running and one waiting per key. Callers share the waiting one: it hasn't started, so it sees
  // whatever they did before calling (a change in the outbox, say). Never one that's already running.
  private coalesce(key: string, run: () => Promise<void>): Promise<void> {
    const queued = this.waiting.get(key);
    if (queued) return queued;
    const next = (this.running.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(() => {
        this.waiting.delete(key);
        return run();
      });
    this.waiting.set(key, next);
    this.running.set(key, next);
    return next;
  }

  private async syncOnce(hex: string): Promise<void> {
    let ws = await this.open(hex);
    if (this.workspaceStatus(hex) !== 'ok') return;
    if (ws.appliedSeq === 0 && !this.replayAll.has(hex))
      ws = await this.fromSnapshot(ws);
    await this.pull(ws);
    if (
      this.status !== 'ready' ||
      this.workspaceStatus(hex) !== 'ok' ||
      !rules.isMember(ws.state, this.userHex)
    )
      return;
    await this.tellSnapshotFaults(ws);
    // Members who can't write keep no saved copy: viewers, or a custom role with no scopes, as the server judges it
    // for snapshots. The role comes from the verified log, not the server's word: on a change, the copy moves.
    const saved = rules.writes(ws.state, this.userHex);
    if (
      saved !==
      !!this.db.selectValue('select saved from workspaces where id = ?', [
        ws.id,
      ])
    ) {
      this.discardCopy(hex);
      this.db.exec({
        sql: 'update workspaces set saved = ? where id = ?',
        bind: [saved ? 1 : 0, ws.id],
      });
      await this.syncOnce(hex);
      return;
    }
    const me = this.me();
    // A device's certificate must be in the log before its changes count (protocol.md, Control entries); one a key
    // replacement revoked is signed for again under the new key, once this device has it (review B.1.2).
    const cert = ws.state.devices.get(wire.hex(me.deviceId));
    if (!cert || cert.replaced)
      await this.postControl(ws, () => ({
        type: 'device',
        fields: this.deviceEntryFields(),
      }));
    if (this.needsProfile.delete(hex) && !ws.entity('profile', me.userId))
      await this.write(
        hex,
        'profile',
        me.userId,
        'create',
        {name: this.account!.username},
        false
      ); // kept from before, if let back in
    if (rules.isEarner(ws.state, this.userHex)) {
      // Another earner's device may be doing the same: a failure here mustn't hold up this device's own changes.
      // Separately, so a failed admission never holds up a due rotation.
      if (
        ws.state.kind === 'household' &&
        [...ws.state.invites.values()].some(inviteOpen)
      )
        await tolerate(() => this.admitWaiting(ws));
      if (ws.state.rotationDue) await tolerate(() => this.rotate(hex, true));
    }
    await this.push(ws);
    if (ws.state.kind === 'household') await this.copyMoves(ws);
    this.snapshotLater(ws);
    this.checkLater(ws);
  }

  private workspaceStatus(hex: string): string {
    return (
      readers.opt(readers.str)(
        this.db.selectValue('select status from workspaces where id = ?', [
          wire.fromHex(hex),
        ])
      ) ?? 'gone'
    );
  }

  private setWorkspaceStatus(
    hex: string,
    status: string,
    reason: string | null
  ): void {
    this.db.exec({
      sql: 'update workspaces set status = ?, reason = ? where id = ?',
      bind: [status, reason, wire.fromHex(hex)],
    });
    this.emit({type: 'workspace', id: hex});
  }

  private async pull(ws: Workspace): Promise<void> {
    const me = this.me();
    // Notifications count entries above where this device's first sync of the workspace ended. Null: this is it.
    const notified = readers.opt(readers.nullable(readers.num))(
      this.db.selectValue('select notified_seq from workspaces where id = ?', [
        ws.id,
      ]),
      'notified_seq'
    );
    const counted = Math.max(
      notified ?? 0,
      ...ws.serverProblems().map(p => p.seq)
    ); // problems above it are new
    let applied = false; // the screen reloads once per pull, not once per page (review C.4.3)
    for (;;) {
      // The caller's keys come with each page, read after its entries: a missing one is withheld, not late.
      const page = readLogPage(
        await this.get(`workspaces/${uuid(ws.id)}/log?after=${ws.appliedSeq}`)
      );
      ws.offerKeys(page.keys);
      if (!page.entries.length) break;
      try {
        const {attention, control, touched} = ws.apply(page.entries, me);
        for (const a of attention) {
          if (a.entityType === 'moved') continue; // a copy is worked out again from the household; nothing to do
          if (
            a.code === 'no_such_entity' &&
            !ws.entity(a.entityType, a.entityId)
          )
            continue; // an edit queued behind a refused create: one row is enough
          this.recordAttention(ws, a, () =>
            notified != null && a.seq > notified
              ? `attention:${ws.hex}:${a.seq}`
              : null
          );
        }
        if (notified != null) this.noteControl(ws, control, notified);
        for (const c of touched) {
          const kind =
            c.kind ??
            (c.action === 'delete'
              ? 'entry-deleted'
              : c.action === 'restore'
                ? 'entry-restored'
                : 'entry-changed'); // paid-from: action says which
          if (notified != null && c.seq > notified)
            this.notify(`entry:${ws.hex}:${c.seq}`, kind, ws.id, c.at, {
              entityType: c.type,
              entity: wire.hex(c.id),
              by: wire.hex(c.author),
              seq: c.seq,
              action: c.action,
            });
        }
        this.db.exec({
          sql: 'update workspaces set notified_seq = max(coalesce(notified_seq, 0), ?) where id = ?',
          bind: [ws.appliedSeq, ws.id],
        });
      } catch (e) {
        // Replaced on another device (D7)? Then this device unlocks again; otherwise the key was planted.
        if (
          e instanceof NotSealedToYou &&
          this.lockIfReplaced(readMe(await this.get('me')))
        )
          return;
        if (e instanceof MissingKey)
          this.setWorkspaceStatus(
            ws.hex,
            'unverifiable',
            `${e.message}: the server may be withholding it`
          );
        else if (e instanceof UpdateApp)
          this.setWorkspaceStatus(ws.hex, 'update_app', e.message);
        else if (e instanceof StopApplying)
          this.setWorkspaceStatus(ws.hex, 'unverifiable', e.message);
        else throw e;
        if (applied) this.emit({type: 'workspace', id: ws.hex});
        return;
      }
      applied = true;
      if (!page.more) break;
    }
    if (applied) this.emit({type: 'workspace', id: ws.hex});
    if (notified == null)
      this.db.exec({
        sql: 'update workspaces set notified_seq = max(coalesce(notified_seq, 0), ?) where id = ?',
        bind: [ws.appliedSeq, ws.id],
      }); // started from a snapshot, nothing after it
    const found = ws.serverProblems().filter(p => p.seq > counted);
    if (notified != null && found.length)
      this.notify(
        `server-problem:${ws.hex}:${found.at(-1)!.seq}`,
        'server-problem',
        ws.id,
        Date.now(),
        {count: found.length}
      );
    // Sent changes that the log now holds (a send whose answer was lost) leave the outbox.
    for (const r of this.db.selectObjects(
      'select id, change_id from outbox where workspace_id = ?',
      [ws.id]
    )) {
      if (
        ws.db.selectValue('select 1 from changes where change_id = ?', [
          readers.bytes(r.change_id),
        ])
      )
        this.db.exec({
          sql: 'delete from outbox where id = ?',
          bind: [readers.num(r.id)],
        });
    }
    ws.forgetUnsent();
  }

  // Send unsent changes. A refused one goes to "needs attention", and the next reuses its device_seq (protocol.md).
  private async push(ws: Workspace): Promise<void> {
    const me = this.me();
    let pulled = false; // once a batch: a refusal that a pull can cure is tried again after one (review A.17)
    for (;;) {
      // At most SEND_MAX a request: the server takes bodies up to 5 MB (an import fills the outbox 500 at a time).
      const items = this.db
        .selectObjects(
          'select * from outbox where workspace_id = ? order by id limit ?',
          [ws.id, SEND_MAX]
        )
        .map(readPending);
      if (!items.length) return;
      let seq = ws.lastDeviceSeq(me.deviceId);
      const entries = items.map(p => ws.change(me, p, ++seq));
      const alerts =
        ws.state.kind === 'household' ? this.alertsFor(ws, items) : [];
      try {
        await this.post(`workspaces/${uuid(ws.id)}/log`, {entries});
      } catch (e) {
        if (
          e instanceof ApiError &&
          e.code === 'entry_rejected' &&
          typeof e.data.index === 'number' &&
          items[e.data.index]
        ) {
          const bad = items[e.data.index];
          const reason = readers.opt(readers.str)(e.data.reason, 'reason');
          if (reason === 'rules_too_old')
            return this.setWorkspaceStatus(ws.hex, 'update_app', e.message);
          if (!pulled && reason !== undefined && AFTER_PULL.includes(reason)) {
            pulled = true;
            await this.pull(ws); // a key rotation or another device's changes landed first
            if (
              this.status !== 'ready' ||
              this.workspaceStatus(ws.hex) !== 'ok'
            )
              return;
            continue;
          }
          const refused = {
            code: reason ?? 'refused',
            entityType: bad.entity_type,
            entityId: bad.entity_id,
            action: bad.action,
            payload: bad.payload,
            clientTime: bad.client_time,
          };
          this.recordAttention(ws, refused, id => `refused:${id}`); // never in the log, so never read again
          // Its edits and delete, queued behind it, go too: one row for it in "Changes that didn't count".
          this.db.exec({
            sql: 'delete from outbox where workspace_id = ? and entity_type = ? and entity_id = ? and id >= ?',
            bind: [ws.id, bad.entity_type, bad.entity_id, bad.id],
          });
          ws.forgetUnsent();
          continue;
        }
        throw e;
      }
      await this.pull(ws); // sent: each leaves the outbox once the log holds it, so a pull that fails doesn't lose it
      pulled = false;
      await this.sendAlerts(ws, alerts);
      if (items.length < SEND_MAX) return;
      // A pull that stopped leaves the batch unread: the next one's device_seq would be wrong, and the server would refuse it.
      if (
        this.status !== 'ready' ||
        this.workspaceStatus(ws.hex) !== 'ok' ||
        this.db.selectValue('select 1 from outbox where change_id = ?', [
          items[0].change_id,
        ])
      )
        return;
    }
  }

  // --- snapshots (step 7) --------------------------------------------------------------------------------------

  private downloads = new Map<string, {got: number; size: number}>(); // for the line that says how much (7a)
  private snapshotting: Promise<void> = Promise.resolve(); // one at a time on this device (Q2)
  private snapshotQueued = new Set<string>();
  private replayAll = new Set<string>(); // rebuilding from the whole log ("verify this workspace")

  // An empty copy (a new device, or a viewer's open) starts from the latest snapshot when it saves enough changes (4a)
  // and checks out (5a). Otherwise the log is replayed as before; one that fails its checks is noted in Status and
  // told to every earner (Q4 b).
  private async fromSnapshot(ws: Workspace): Promise<Workspace> {
    const row = this.db.selectObject(
      'select saved, notified_seq from workspaces where id = ?',
      [ws.id]
    )!;
    const head = this.lastMe?.workspaces.find(
      w => w.id === uuid(ws.id)
    )?.last_seq;
    if (typeof head === 'number' && head < snap.SAVES_AT_LEAST) return ws; // too short for one: not asked
    const latest = await this.latestSnapshot(ws);
    if (!latest || latest.seq < snap.SAVES_AT_LEAST) return ws;
    // A viewer's device away since before it replays, so it still hears what happened meanwhile.
    if (row.notified_seq != null && latest.seq > readers.num(row.notified_seq))
      return ws;
    const seen: {maker?: snap.Maker} = {};
    try {
      let shown = 0;
      const progress = (downloaded: number) => {
        this.downloads.set(ws.hex, {got: downloaded, size: latest.size});
        if (Date.now() - shown < 250 && downloaded < latest.size) return;
        shown = Date.now();
        this.emit({type: 'workspace', id: ws.hex});
      };
      const file = await this.fetchSnapshot(ws, latest, seen, progress);
      this.workspaces.delete(ws.hex);
      await this.storage.restore(
        `ws-${ws.hex}`,
        !!row.saved,
        file,
        WORKSPACE_SCHEMA
      );
      // Its own first one a week on, as if it had made this one (12b).
      this.db.exec({
        sql: 'update workspaces set started_from = ?, started_made_at = ?, started_device = ?, snapshot_at = coalesce(snapshot_at, ?), snapshot_epoch = coalesce(snapshot_epoch, ?) where id = ?',
        bind: [
          latest.seq,
          latest.made_at ?? null,
          snapshotDevice(latest),
          Date.now(),
          latest.epoch,
          ws.id,
        ],
      });
      return await this.open(ws.hex);
    } catch (e) {
      if (e instanceof snap.NotUsed) {
        if (!e.quiet)
          this.snapshotNote(ws, 'bad', latest, seen.maker ?? null, {
            why: e.message,
          });
        return ws;
      }
      if (
        e instanceof StopApplying ||
        (e instanceof ApiError && e.code !== 'offline' && !e.endsSession)
      )
        return ws; // the replay says why, if it's anything
      throw e;
    } finally {
      if (this.downloads.delete(ws.hex))
        this.emit({type: 'workspace', id: ws.hex});
    }
  }

  // What the server says of the latest snapshot; null if none, or if asking fails other than offline.
  private async latestSnapshot(ws: Workspace): Promise<snap.Latest | null> {
    return readLatest(
      await this.get(`workspaces/${uuid(ws.id)}/snapshots`).then(
        r => r.snapshot,
        quietly
      )
    );
  }

  // The latest snapshot's file, checked against the control entries before and after downloading (5a). Throws NotUsed;
  // `seen.maker` is set once the maker checks out, for the note.
  private async fetchSnapshot(
    ws: Workspace,
    latest: snap.Latest,
    seen: {maker?: snap.Maker},
    progress: (got: number) => void = () => {}
  ): Promise<Bytes> {
    const createHash =
      readers.opt(readers.bytes)(
        this.db.selectValue('select create_hash from workspaces where id = ?', [
          ws.id,
        ])
      ) ?? null;
    const {control, keys} = await this.controlEntries(ws);
    const {at, now} = snap.controlStates(
      control,
      ws.id,
      createHash,
      latest.seq
    );
    const made = (seen.maker = snap.checkMaker(latest, at, now));
    const sealedKey = keys.get(latest.epoch);
    if (!sealedKey)
      throw new snap.NotUsed('this member has no key for it', true);
    const key = openKey(
      ws.id,
      latest.epoch,
      sealedKey,
      now.keyCommitments.get(latest.epoch)!,
      this.me()
    );
    progress(0);
    const sealed = await this.call(() =>
      this.api.download(
        `workspaces/${uuid(ws.id)}/snapshots/${latest.seq}`,
        progress
      )
    );
    snap.checkSigned(sealed, latest, ws.id, made.signPk);
    const file = snap.open(sealed, key, ws.id, latest.seq, latest.epoch);
    snap.checkFile(this.readSnapshot(file), latest.seq, control, ws.id, now);
    return file;
  }

  // A snapshot that failed its checks ("bad", Q4) or didn't match the log ("differed", 13): kept for Status, told to
  // every other earner once, and a difference shown until dismissed (4a, round 2).
  private snapshotNote(
    ws: Workspace,
    kind: 'bad' | 'differed',
    latest: {seq: number; made_at?: number; device_id?: string},
    maker: {userId: string; name: string} | null,
    more: {why?: string; replaced?: boolean; mine?: boolean},
    device = ''
  ): void {
    const data = {
      ...more,
      device: device || snapshotDevice(latest),
      by: maker?.userId ?? null,
      name: maker?.name ?? null,
      madeAt: latest.made_at ?? null,
    };
    this.db.exec({
      sql: 'insert or ignore into snapshot_notes (workspace_id, seq, kind, data, at) values (?, ?, ?, ?, ?)',
      bind: [ws.id, latest.seq, kind, JSON.stringify(data), Date.now()],
    });
    if (kind === 'differed') this.emit({type: 'workspace', id: ws.hex});
  }

  // The log's control entries alone (Q1), and this member's sealed keys.
  private async controlEntries(ws: Workspace): Promise<{
    control: Array<{seq: number; body: Bytes; signature: Bytes}>;
    keys: Map<number, Bytes>;
  }> {
    const control: Array<{seq: number; body: Bytes; signature: Bytes}> = [];
    let keys: Array<{epoch: number; sealed: string}> = [];
    for (let after = 0; ;) {
      const page = readLogPage(
        await this.get(
          `workspaces/${uuid(ws.id)}/log?kind=control&after=${after}`
        )
      );
      keys = page.keys;
      for (const e of page.entries) {
        if (e.kind !== 'control' || e.seq <= after)
          throw new snap.NotUsed(
            'the server sent the control entries out of order'
          );
        control.push({
          seq: e.seq,
          body: wire.b64d(e.body),
          signature: wire.b64d(e.signature),
        });
        after = e.seq;
      }
      if (!page.more || !page.entries.length) break;
    }
    return {
      control,
      keys: new Map(keys.map(k => [k.epoch, wire.b64d(k.sealed)])),
    };
  }

  // What checkFile reads from the opened file. One from a newer app isn't read further.
  private readSnapshot(file: Bytes): Parameters<typeof snap.checkFile>[0] {
    let db: Db;
    try {
      db = this.storage.openBytes(file);
    } catch {
      throw new snap.NotUsed("the file inside isn't a saved copy");
    }
    try {
      const version = Number(db.selectValue('pragma user_version'));
      if (version > WORKSPACE_SCHEMA.length)
        throw new snap.NotUsed(
          'it was made by a newer version of the app',
          true
        );
      return {
        ok: db.selectValue('pragma quick_check') === 'ok',
        appliedSeq: Number(
          db.selectValue("select v from meta where k = 'applied_seq'") ?? 0
        ),
        control: db
          .selectObjects(
            'select seq, body, signature from control order by seq'
          )
          .map(r => ({
            seq: readers.num(r.seq, 'seq'),
            body: readers.bytes(r.body, 'body'),
            signature: readers.bytes(r.signature, 'signature'),
          })),
        keys: db.selectObjects('select epoch, key from keys').map(r => ({
          epoch: readers.num(r.epoch, 'epoch'),
          key: readers.bytes(r.key, 'key'),
        })),
      };
    } catch (e) {
      if (e instanceof snap.NotUsed) throw e;
      throw new snap.NotUsed("the file inside isn't a saved copy");
    } finally {
      db.close();
    }
  }

  // "Partner's Phone": a device by its member's name here and its own.
  private deviceName(ws: Workspace, deviceHex: string): string | null {
    const d = ws.state.devices.get(deviceHex);
    if (!d) return null;
    const who = readers.opt(readers.str)(
      ws.entity('profile', wire.fromHex(d.userId))?.fields.name
    );
    return who ? `${who}'s ${d.name}` : d.name;
  }

  // Every other earner, at once, about each snapshot this device found wrong (Q4 b, 13b); tried again until it goes.
  private async tellSnapshotFaults(ws: Workspace): Promise<void> {
    for (const r of this.db.selectObjects(
      "select seq, kind, data from snapshot_notes where workspace_id = ? and kind in ('bad', 'differed') and told = 0",
      [ws.id]
    )) {
      const d = readSnapNote(JSON.parse(readers.str(r.data)));
      const what: wire.AlertWhat = {
        workspace: ws.id,
        type: 'snapshot',
        action: `${readers.num(r.seq, 'seq')}:${d.madeAt ?? 0}:${readers.str(r.kind, 'kind')}`,
        entity: wire.fromHex(d.device),
      };
      const to = [...ws.state.members.keys()].filter(
        id => id !== this.userHex && rules.isEarner(ws.state, id)
      );
      if (
        await this.sendAlerts(
          ws,
          to.map(id => ({to: wire.fromHex(id), what}))
        )
      ) {
        this.db.exec({
          sql: 'update snapshot_notes set told = 1 where workspace_id = ? and seq = ? and kind = ?',
          bind: [ws.id, readers.num(r.seq), readers.str(r.kind)],
        });
      }
    }
  }

  // --- checking a workspace (step 7, PR 2: 6b, 13) ---------------------------------------------------------------

  private checks = new Map<
    string,
    {done: number; total: number; stop: boolean}
  >(); // in progress, for Backups
  private latestKept = new Map<
    string,
    {at: number; latest: snap.Latest | null}
  >(); // Backups reloads often while checking

  // "Check this workspace": the whole log replayed into a second copy, compared with this device's copy and with the
  // latest snapshot brought up to date. A copy that differs gives way to the rebuilt one; a snapshot that differs is
  // shown until dismissed and told to every other earner (13a, 13b).
  checkWorkspace(hex: string): Promise<void> {
    return this.coalesce(`check:${hex}`, () => this.runCheck(hex));
  }

  stopCheck(hex: string): void {
    const c = this.checks.get(hex);
    if (c) c.stop = true;
  }

  private async runCheck(hex: string): Promise<void> {
    await this.sync(hex); // to the log's head
    const ws = await this.ws(hex);
    if (!rules.writes(ws.state, this.userHex))
      throw new Error('Only earners and spenders keep a copy to check');
    const c = {done: 0, total: ws.appliedSeq, stop: false};
    this.checks.set(hex, c);
    this.emit({type: 'workspace', id: hex});
    try {
      const rebuilt = await this.replayInto(
        this.storage.scratch(WORKSPACE_SCHEMA),
        ws,
        () => ws.appliedSeq,
        done => {
          c.done = done;
          c.total = Math.max(ws.appliedSeq, done);
          this.emit({type: 'workspace', id: hex});
        }
      );
      if (!rebuilt) return; // stopped
      const latest = await this.latestSnapshot(ws);
      let theirs: Workspace | null = null;
      const seen: {maker?: snap.Maker} = {};
      if (latest && latest.seq <= rebuilt.appliedSeq) {
        try {
          const at = rebuilt.appliedSeq;
          theirs = await this.replayInto(
            this.storage.scratch(
              WORKSPACE_SCHEMA,
              await this.fetchSnapshot(ws, latest, seen)
            ),
            ws,
            () => at,
            () => {}
          );
          if (!theirs) {
            rebuilt.db.close(); // stopped
            return;
          }
        } catch (e) {
          if (!(e instanceof snap.NotUsed)) throw e;
          if (!e.quiet)
            this.snapshotNote(ws, 'bad', latest, seen.maker ?? null, {
              why: e.message,
            });
        }
      }
      // Compared at the same seq: the latest brought up to date, then this device's copy, which may have moved on.
      const theirsDiffer =
        !!theirs &&
        theirs.appliedSeq === rebuilt.appliedSeq &&
        digest(theirs.db) !== digest(rebuilt.db);
      theirs?.db.close();
      while (rebuilt.appliedSeq < ws.appliedSeq)
        if (
          !(await this.replayInto(
            rebuilt.db,
            ws,
            () => ws.appliedSeq,
            () => {},
            rebuilt
          ))
        )
          return;
      const mineDiffers = digest(ws.db) !== digest(rebuilt.db);
      const row = this.db.selectObject(
        'select saved, started_from, started_made_at, started_device from workspaces where id = ?',
        [ws.id]
      )!;
      const from = readers.nullable(readers.num)(row.started_from);
      if (theirsDiffer)
        this.snapshotNote(ws, 'differed', latest!, seen.maker ?? null, {
          replaced: true,
          mine: mineDiffers && from === latest!.seq,
        });
      if (mineDiffers) {
        // Blamed on the snapshot this copy started from, if any; with none, there's no one to tell.
        if (from && !(theirsDiffer && from === latest!.seq)) {
          const device =
            readers.opt(readers.str)(row.started_device) ?? '00'.repeat(16);
          const d = ws.state.devices.get(device);
          this.snapshotNote(
            ws,
            'differed',
            {
              seq: from,
              made_at:
                readers.opt(readers.num)(row.started_made_at) ?? undefined,
            },
            d ? {userId: d.userId, name: d.name} : null,
            {mine: true},
            device
          );
        } else if (!from) {
          this.db.exec({
            sql: "insert or ignore into snapshot_notes (workspace_id, seq, kind, data, at, told) values (?, 0, 'differed', ?, ?, 1)",
            bind: [
              ws.id,
              JSON.stringify({mine: true, device: '00'.repeat(16)}),
              Date.now(),
            ],
          });
        }
        const bytes = this.storage.bytesOf(rebuilt.db);
        rebuilt.db.close();
        this.workspaces.delete(hex);
        await this.storage.restore(
          `ws-${hex}`,
          !!row.saved,
          bytes,
          WORKSPACE_SCHEMA
        );
        this.db.exec({
          sql: 'update workspaces set started_from = null, started_made_at = null, started_device = null where id = ?',
          bind: [ws.id],
        });
        await this.open(hex);
      } else rebuilt.db.close();
      this.db.exec({
        sql: 'update workspaces set checked_at = ?, check_result = ? where id = ?',
        bind: [
          Date.now(),
          mineDiffers || theirsDiffer ? 'differed' : 'matched',
          ws.id,
        ],
      });
      if (mineDiffers) await this.sync(hex); // the rebuilt copy is offered this member's keys
      if (theirsDiffer) await this.makeSnapshot(hex, true).catch(() => {}); // so new devices stop starting from it
      this.latestKept.delete(hex);
      await this.tellSnapshotFaults(await this.open(hex));
    } finally {
      this.checks.delete(hex);
      this.emit({type: 'workspace', id: hex});
    }
  }

  // The log applied to `db` (a fresh copy, or a snapshot's file) up to `until()`, as a Workspace apart from the one this
  // device uses; null if stopped. `onto` carries on with one already made.
  private async replayInto(
    db: Db,
    ws: Workspace,
    until: () => number,
    progress: (done: number) => void,
    onto?: Workspace
  ): Promise<Workspace | null> {
    const createHash =
      readers.opt(readers.bytes)(
        this.db.selectValue('select create_hash from workspaces where id = ?', [
          ws.id,
        ])
      ) ?? null;
    const copy = onto ?? new Workspace(ws.id, db, createHash);
    const me = this.me();
    while (copy.appliedSeq < until()) {
      if (this.checks.get(ws.hex)?.stop) {
        copy.db.close();
        return null;
      }
      const page = readLogPage(
        await this.get(`workspaces/${uuid(ws.id)}/log?after=${copy.appliedSeq}`)
      );
      copy.offerKeys(page.keys);
      const entries = page.entries.filter(e => e.seq <= until());
      if (!entries.length) break;
      copy.apply(entries, me);
      progress(copy.appliedSeq);
    }
    return copy;
  }

  // Once a month on an earner's device, in the background, after a sync, once the log is long enough to have snapshots
  // (6b); the first a month after this device got its copy.
  private checkLater(ws: Workspace): void {
    if (
      !rules.isEarner(ws.state, this.userHex) ||
      ws.appliedSeq < snap.SAVES_AT_LEAST ||
      this.checks.has(ws.hex)
    )
      return;
    const at = readers.opt(readers.nullable(readers.num))(
      this.db.selectValue('select checked_at from workspaces where id = ?', [
        ws.id,
      ]),
      'checked_at'
    );
    if (at == null) {
      this.db.exec({
        sql: 'update workspaces set checked_at = ? where id = ?',
        bind: [Date.now(), ws.id],
      });
      return;
    }
    if (Date.now() - at < CHECK_EVERY_MS) return;
    this.snapshotting = this.snapshotting
      .then(() => this.checkWorkspace(ws.hex))
      .catch(() => {});
  }

  // Backups' Saved copy section (7a): the latest on the server, where this device's copy started, the last check.
  async savedCopy(hex: string) {
    const ws = await this.open(hex);
    let kept = this.latestKept.get(hex);
    if (this.online && (!kept || Date.now() - kept.at > 30_000))
      this.latestKept.set(
        hex,
        (kept = {
          at: Date.now(),
          latest: await this.latestSnapshot(ws).catch(() => null),
        })
      );
    const latest = kept?.latest ?? null;
    const row: Record<string, unknown> =
      this.db.selectObject(
        'select started_from, started_made_at, checked_at, check_result from workspaces where id = ?',
        [ws.id]
      ) ?? {};
    const num = readers.opt(readers.nullable(readers.num));
    const startedFrom = num(row.started_from, 'started_from');
    const checkResult = readers.opt(readers.nullable(readers.str))(
      row.check_result,
      'check_result'
    );
    const c = this.checks.get(hex);
    return {
      latest: latest
        ? {
            seq: latest.seq,
            madeAt: latest.made_at ?? null,
            maker: this.deviceName(ws, snapshotDevice(latest)),
          }
        : null,
      unknown: !kept, // offline, and not asked yet
      startedFrom: startedFrom
        ? {
            seq: startedFrom,
            madeAt: num(row.started_made_at, 'started_made_at') ?? null,
          }
        : null,
      checked:
        rules.writes(ws.state, this.userHex) && checkResult
          ? {at: num(row.checked_at, 'checked_at') ?? null, result: checkResult}
          : null,
      checking: c ? {done: c.done, total: c.total} : null,
      mayCheck: rules.writes(ws.state, this.userHex),
      monthly: rules.isEarner(ws.state, this.userHex),
    };
  }

  // The difference shown at the top of every screen, until dismissed (4a, round 2).
  dismissSnapshotNotice(hex: string): void {
    this.db.exec({
      sql: "update snapshot_notes set dismissed = 1 where workspace_id = ? and kind = 'differed'",
      bind: [wire.fromHex(hex)],
    });
    this.emit({type: 'workspace', id: hex});
  }

  private snapshotNotice(ws: Workspace): {
    seq: number;
    madeAt: number | null;
    maker: string | null;
    mine: boolean;
    replaced: boolean;
  } | null {
    const r = this.db.selectObject(
      "select seq, data from snapshot_notes where workspace_id = ? and kind = 'differed' and dismissed = 0 order by at desc limit 1",
      [ws.id]
    );
    if (!r) return null;
    const d = readSnapNote(JSON.parse(readers.str(r.data)));
    return {
      seq: readers.num(r.seq, 'seq'),
      madeAt: d.madeAt ?? null,
      maker: this.deviceName(ws, d.device) ?? d.name ?? null,
      mine: !!d.mine,
      replaced: !!d.replaced,
    };
  }

  // This device's own, after a sync that worked: once a week, or when the epoch has changed since (Q2, 11b, 12b);
  // not before the log holds enough changes for one to be used (4a).
  private snapshotDue(ws: Workspace): boolean {
    if (
      this.workspaceStatus(ws.hex) !== 'ok' ||
      !rules.writes(ws.state, this.userHex) ||
      ws.appliedSeq < snap.SAVES_AT_LEAST
    )
      return false;
    const r = this.db.selectObject(
      'select snapshot_at, snapshot_epoch from workspaces where id = ?',
      [ws.id]
    );
    return (
      r?.snapshot_at == null ||
      Date.now() - readers.num(r.snapshot_at) >= snap.EVERY_MS ||
      r.snapshot_epoch !== ws.state.epoch
    );
  }

  // In the background, one at a time; a failure waits for the next sync, without a word.
  private snapshotLater(ws: Workspace): void {
    if (this.snapshotQueued.has(ws.hex) || !this.snapshotDue(ws)) return;
    this.snapshotQueued.add(ws.hex);
    this.snapshotting = this.snapshotting
      .then(() => this.makeSnapshot(ws.hex))
      .catch(() => {})
      .finally(() => this.snapshotQueued.delete(ws.hex));
  }

  private async makeSnapshot(hex: string, force = false): Promise<void> {
    const ws = await this.open(hex);
    if (this.status !== 'ready' || (!force && !this.snapshotDue(ws))) return;
    const me = this.me();
    const {appliedSeq: seq} = ws;
    const epoch = ws.state.epoch;
    const key = ws.key(epoch, me);
    if (!key) return;
    const sealed = snap.seal(
      this.storage.bytesOf(ws.db),
      key,
      ws.id,
      seq,
      epoch
    );
    const done = () =>
      void this.db.exec({
        sql: 'update workspaces set snapshot_at = ?, snapshot_epoch = ? where id = ?',
        bind: [Date.now(), epoch, ws.id],
      });
    if (sealed.length > snap.MAX_BYTES) {
      // noted once, tried again in a week (Q3)
      this.db.exec({
        sql: "insert or replace into snapshot_notes (workspace_id, seq, kind, data, at, told) values (?, 0, 'too_big', ?, ?, 1)",
        bind: [ws.id, JSON.stringify({size: sealed.length, seq}), Date.now()],
      });
      done();
      return;
    }
    const signature = snap.signature(
      sealed,
      me.deviceSignSk,
      ws.id,
      seq,
      epoch
    );
    await this.call(() =>
      this.api.upload(`workspaces/${uuid(ws.id)}/snapshots`, sealed, {
        'X-Ironbank-Seq': String(seq),
        'X-Ironbank-Epoch': String(epoch),
        'X-Ironbank-Device': uuid(me.deviceId),
        'X-Ironbank-Signature': wire.b64e(signature),
      })
    );
    this.db.exec({
      sql: "delete from snapshot_notes where workspace_id = ? and kind = 'too_big'",
      bind: [ws.id],
    });
    done();
  }

  // Record a change. It's sent with the next sync, so it works offline (protocol.md, Data changes).
  async write(
    hex: string,
    entityType: string,
    entityId: Bytes,
    action: 'create' | 'update' | 'delete' | 'restore',
    fields: wire.Fields,
    sync = true
  ): Promise<void> {
    const ws = await this.ws(hex); // not on a workspace that's gone or can't be verified: the change would never be sent
    this.me(); // unlocked
    this.toOutbox(ws, entityType, entityId, action, fields);
    this.emit({type: 'workspace', id: hex});
    if (sync)
      await this.sync(hex, 'after').catch(e => {
        if (!(e instanceof ApiError && e.code === 'offline')) throw e;
      });
  }

  private toOutbox(
    ws: Workspace,
    entityType: string,
    entityId: Bytes,
    action: string,
    fields: wire.Fields
  ): void {
    if (
      !rules.mayWrite(
        ws.state,
        this.userHex,
        entityType,
        wire.hex(entityId),
        action
      )
    )
      throw new Refused("your role doesn't allow this", 'not_allowed');
    const problem = contentProblem(
      ws.hex,
      entityType,
      wire.hex(entityId),
      action,
      fields,
      ws.existing(entityType, entityId),
      RULES_VERSION,
      ws.context(this.account!.user_id)
    );
    if (problem)
      throw new Refused(`that change isn't valid (${problem})`, problem);
    const row = {
      change_id: f.newChangeId(),
      entity_type: entityType,
      entity_id: entityId,
      action,
      payload: wire.encode(fields),
      seen_seq: ws.appliedSeq,
      epoch: ws.state.epoch,
      client_time: Date.now(),
    };
    this.db.exec({
      sql: 'insert into outbox (workspace_id, change_id, entity_type, entity_id, action, payload, seen_seq, epoch, client_time) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      bind: [
        ws.id,
        row.change_id,
        row.entity_type,
        row.entity_id,
        row.action,
        row.payload,
        row.seen_seq,
        row.epoch,
        row.client_time,
      ],
    });
    ws.addUnsent({
      id: Number(this.db.selectValue('select last_insert_rowid()')),
      ...row,
    });
  }

  renameWorkspace(hex: string, name: string): Promise<void> {
    return this.write(hex, 'workspace', wire.fromHex(hex), 'update', {name});
  }

  setDisplayName(hex: string, name: string): Promise<void> {
    return this.write(hex, 'profile', this.account!.user_id, 'update', {name});
  }

  // --- accounts (build.md, Step 2) ---------------------------------------------------------------------------------
  // Everything here needs a connection; only spends and refunds work offline.

  private needOnline(): void {
    if (!this.online) throw new ApiError(0, 'offline');
  }

  // A personal workspace has no record of its own until this makes one (it has no name).
  async setMainCurrency(hex: string, currency: string): Promise<void> {
    this.needOnline();
    const ws = await this.open(hex);
    await this.write(
      hex,
      'workspace',
      ws.id,
      ws.existing('workspace', ws.id).exists ? 'update' : 'create',
      {currency}
    );
  }

  // Oldest first. balance is in the currency's smallest unit, signed as held; side says where Books totals it.
  // Kept until anything changes or the day turns: the spend sheet and the palette ask for names (review C.4.12).
  async accounts(hex: string) {
    const ws = await this.open(hex);
    const key = `${localDay()}|${ws.version}|${ws.appliedSeq}`;
    const kept = this.accountsKept.get(hex);
    if (kept?.key === key && kept.ws === ws) return kept.value; // a workspace opened again counts its versions from 0
    const value = this.workAccounts(ws);
    this.accountsKept.set(hex, {ws, key, value});
    return value;
  }

  private workAccounts(ws: Workspace) {
    const live = ws.liveEntries();
    const reconciles = ws.entities('reconcile');
    const moved = new Map<string, number>();
    for (const e of live)
      for (const [a, n] of effects(e.type, e.fields))
        moved.set(wire.hex(a), (moved.get(wire.hex(a)) ?? 0) + n);
    const emis = live.filter(e => e.type === 'emi').map(e => e.fields);
    return ws.entities('account').map(({id, fields: a}) => {
      const side: Side = owes(readers.str(a.type), a.owed === true)
        ? 'owed'
        : 'held';
      const closedAt =
        a.closed === true
          ? (ws.fieldChange('account', id, 'closed')?.at ?? null)
          : null;
      const k = wire.hex(id);
      const r = this.reconciled(
        ws,
        id,
        readers.num(a.opening),
        live,
        reconciles
      );
      return merged(merged({id: k}, a), {
        name: readers.str(a.name, 'name'),
        type: readers.str(a.type, 'type'),
        currency: readers.str(a.currency, 'currency'),
        minor: readers.num(a.minor, 'minor'),
        opening: readers.num(a.opening, 'opening'),
        opened: readers.str(a.opened, 'opened'),
        closed: a.closed === true,
        closedAt,
        side,
        balance: readers.num(a.opening) + (moved.get(k) ?? 0),
        hasEntries: moved.has(k),
        balancedOn: r.balancedOn,
        balancedSeq: r.balancedSeq,
        changedSince: r.changedSince,
        corrections: r.corrections,
        ...(LOAN_TYPES.includes(readers.str(a.type))
          ? {
              emiDues: emis
                .filter(e => wire.equal(readers.bytes(e.loan), id) && e.due)
                .map(e => readers.str(e.due)),
            }
          : {}),
        ...(a.type === 'card' && a.statement_day !== undefined
          ? {card: this.cardStatus(ws, id, a, live)}
          : {}),
      });
    });
  }

  // A card's latest statement (step 4, part 5), worked out from what's recorded, never stored: what was owed at its day,
  // what's been paid in since (transfers into it), what's left, the minimum typed from it, and when it's due. With its
  // earlier statements, newest first (2b). Before its first statement, only when that is.
  private cardStatus(
    ws: Workspace,
    id: Bytes,
    a: wire.Fields,
    live = ws.liveEntries(),
    today = localDay()
  ) {
    const days = cardDays(a);
    const latest = statementOn(days, today);
    if (latest < readers.str(a.opened))
      return {
        next: statementsBetween(
          days,
          readers.str(a.opened),
          statementAfter(days, readers.str(a.opened))
        )[0],
      };
    const on = live.flatMap(e =>
      effects(e.type, e.fields)
        .filter(([x]) => wire.equal(x, id))
        .map(([, n]) => ({e, n}))
    );
    const owedAt = (day: string) =>
      Math.max(
        0,
        -(
          readers.num(a.opening) +
          on
            .filter(x => readers.str(x.e.fields.date) <= day)
            .reduce((s, x) => s + x.n, 0)
        )
      );
    const minimumOf = (day: string) =>
      readers.opt(readers.num)(
        ws.entity('statement', f.statementId(id, day))?.fields.minimum
      ) || undefined;
    const paid = on
      .filter(
        x =>
          x.e.type === 'transfer' &&
          x.n > 0 &&
          readers.str(x.e.fields.date) > latest
      )
      .reduce((s, x) => s + x.n, 0);
    const owed = owedAt(latest);
    const earlier = statementsBetween(days, readers.str(a.opened), latest)
      .toReversed()
      .slice(1, 12)
      .map(day => ({
        date: day,
        owed: owedAt(day),
        minimum: minimumOf(day),
        due: dueFor(days, day),
      }));
    return {
      statement: latest,
      owed,
      paid,
      left: Math.max(0, owed - paid),
      minimum: minimumOf(latest),
      due: dueFor(days, latest),
      next: statementAfter(days, latest),
      earlier,
    };
  }

  // The minimum due as typed from a statement (2b), one record per card and statement date; 0 for none.
  async setStatementMinimum(
    hex: string,
    accountId: string,
    date: string,
    minimum: number
  ): Promise<void> {
    const ws = await this.open(hex);
    const account = wire.fromHex(accountId);
    const id = f.statementId(account, date);
    if (ws.existing('statement', id).exists)
      await this.write(hex, 'statement', id, 'update', {minimum});
    else
      await this.write(hex, 'statement', id, 'create', {
        account,
        date,
        minimum,
      });
  }

  // Where an account stands against the bank (build.md, Step 2: Reconciling), worked out each time, never stored.
  // base: its starting balance plus every entry a reconcile ticked, as they are now, so a later edit shows as a difference.
  // ponytail: reads every reconcile and entry per account; keep a per-account index if workspaces grow large.
  private reconciled(
    ws: Workspace,
    account: Bytes,
    opening: number,
    live: Array<{type: string; id: Bytes; fields: wire.Fields}>,
    reconciles = ws.entities('reconcile')
  ) {
    const mine = reconciles.filter(r =>
      wire.equal(readers.bytes(r.fields.account), account)
    );
    const ticked = new Set(
      mine.flatMap(r =>
        readers.listOf(r.fields.ticked, readers.bytes).map(x => wire.hex(x))
      )
    );
    const on = live.flatMap(e =>
      effects(e.type, e.fields)
        .filter(([a]) => wire.equal(a, account))
        .map(([, n]) => ({e, n}))
    );
    const base =
      opening +
      on
        .filter(x => ticked.has(wire.hex(x.e.id)))
        .reduce((sum, x) => sum + x.n, 0);
    const last = mine.at(-1);
    let changedSince = false;
    const lastSeq = last ? (ws.creator('reconcile', last.id)?.seq ?? 0) : 0;
    if (last) {
      // Its numbers no longer add up, or an entry dated before its statement's day was added afterwards.
      changedSince =
        base !== last.fields.balance ||
        on.some(
          x =>
            !ticked.has(wire.hex(x.e.id)) &&
            readers.str(x.e.fields.date) < readers.str(last.fields.date) &&
            (ws.creator(x.e.type, x.e.id)?.seq ?? 0) > lastSeq
        );
    }
    const corrections = on
      .filter(x => x.e.type === 'correction')
      .map(x => ({
        id: wire.hex(x.e.id),
        amount: x.n,
        date: readers.str(x.e.fields.date),
        note: readers.opt(readers.str)(x.e.fields.note) ?? '',
      }));
    return {
      base,
      ticked,
      on,
      balancedOn: readers.opt(readers.str)(last?.fields.date) ?? null,
      balancedSeq: lastSeq,
      changedSince,
      corrections,
    };
  }

  // A reconcile's starting point: the base, since when, the entries not yet ticked (oldest first), the account's
  // corrections for the top, and the ticks this device kept from last time (1a).
  async reconcileView(hex: string, accountId: string) {
    const ws = await this.open(hex);
    const id = wire.fromHex(accountId);
    const a = ws.entity('account', id);
    if (!a || a.deleted) throw new Error('no such account');
    const r = this.reconciled(
      ws,
      id,
      readers.num(a.fields.opening),
      ws.liveEntries()
    );
    const entries = r.on
      .filter(x => !r.ticked.has(wire.hex(x.e.id)))
      .map(x => merged(this.entryJson(ws, x.e.type, x.e.id), {moved: x.n}))
      .toSorted(
        (p, q) =>
          readers.str(p.date).localeCompare(readers.str(q.date)) ||
          p.seq - q.seq
      );
    const draft = this.db.selectValue(
      'select data from reconcile_drafts where workspace_id = ? and account_id = ?',
      [ws.id, id]
    );
    const changed = r.balancedSeq ? this.changedSince(ws, id, r) : [];
    const names = await this.nameMap(
      hex,
      ws,
      new Set(changed.flatMap(c => (c.by ? [c.by] : [])))
    );
    for (const c of changed) {
      const n = c.by ? names[c.by] : undefined;
      c.byName = n?.name ?? null;
      c.byIsUsername = !!n?.username;
    }
    return {
      base: r.base,
      since: r.balancedOn ?? readers.str(a.fields.opened),
      first: !r.balancedOn,
      entries,
      corrections: r.corrections,
      draft: draft ? readDraft(JSON.parse(readers.str(draft))) : null,
      changed,
      changedTotal: changed
        .filter(c => c.change !== 'added')
        .reduce((sum, c) => sum + c.now - c.was, 0),
    };
  }

  // What changed since the account last balanced, so a reconcile can name it: ticked entries edited or deleted since (by
  // what they add to the account), entries dated before its statement but added afterwards, and the starting balance.
  private changedSince(
    ws: Workspace,
    account: Bytes,
    r: ReturnType<Engine['reconciled']>
  ): Changed[] {
    const seq = r.balancedSeq;
    const on = (type: string, entryFields: wire.Fields) =>
      effects(type, entryFields)
        .filter(([x]) => wire.equal(x, account))
        .reduce((sum, [, n]) => sum + n, 0);
    const out: Changed[] = [];
    for (const idHex of r.ticked) {
      const id = wire.fromHex(idHex);
      const type = ENTRY_TYPES.find(t => ws.entity(t, id));
      if (!type) continue;
      const then = ws.fieldsAt(type, id, seq);
      const now = ws.entity(type, id)!;
      const was = then.live ? on(type, then.fields) : 0;
      const is = now.deleted ? 0 : on(type, now.fields);
      const change = ws.lastChangeAfter(type, id, seq);
      if (was === is || !change) continue;
      out.push(
        merged(this.entryJson(ws, type, id), {
          change: now.deleted ? ('deleted' as const) : ('edited' as const),
          moved: was || is,
          was,
          now: is,
          by: wire.hex(change.author),
          at: change.at,
        })
      );
    }
    for (const x of r.on) {
      const made = ws.creator(x.e.type, x.e.id);
      if (
        r.ticked.has(wire.hex(x.e.id)) ||
        !made ||
        made.seq <= seq ||
        readers.str(x.e.fields.date) >= (r.balancedOn ?? '')
      )
        continue;
      out.push(
        merged(this.entryJson(ws, x.e.type, x.e.id), {
          change: 'added' as const,
          moved: x.n,
          was: 0,
          now: x.n,
          by: wire.hex(made.author),
          at: made.at,
        })
      );
    }
    const opening = (s: number) =>
      readers.num(ws.fieldsAt('account', account, s).fields.opening);
    const nowOpening = readers.num(
      ws.entity('account', account)!.fields.opening
    );
    if (opening(seq) !== nowOpening) {
      const c = ws.fieldChange('account', account, 'opening'); // set after seq: it differs from then
      out.push({
        change: 'opening',
        was: opening(seq),
        now: nowOpening,
        by: c ? wire.hex(c.author) : null,
        at: c?.at ?? null,
      });
    }
    return out;
  }

  // Ticks kept on this device until the reconcile balances (null: forget them).
  saveReconcileDraft(
    hex: string,
    accountId: string,
    data: ReconcileDraft | null
  ): void {
    const key = [wire.fromHex(hex), wire.fromHex(accountId)];
    if (data)
      this.db.exec({
        sql: 'insert or replace into reconcile_drafts values (?, ?, ?)',
        bind: [...key, JSON.stringify(data)],
      });
    else
      this.db.exec({
        sql: 'delete from reconcile_drafts where workspace_id = ? and account_id = ?',
        bind: key,
      });
  }

  // Saved once the two agree: the statement's day, the bank's balance (signed as held) and the entries ticked. Ticks for
  // entries no longer on the account (deleted, or moved off since) are dropped, and it must still balance as things are now.
  async saveReconcile(
    hex: string,
    accountId: string,
    r: {date: string; balance: number; ticked: string[]}
  ): Promise<void> {
    this.needOnline();
    const ws = await this.open(hex);
    const id = wire.fromHex(accountId);
    const a = ws.entity('account', id);
    if (!a || a.deleted) throw new Error('no such account');
    const now = this.reconciled(
      ws,
      id,
      readers.num(a.fields.opening),
      ws.liveEntries()
    );
    const open = new Map(
      now.on
        .filter(x => !now.ticked.has(wire.hex(x.e.id)))
        .map(x => [wire.hex(x.e.id), x.n])
    );
    const ticked = [...new Set(r.ticked)].filter(t => open.has(t));
    if (
      now.base + ticked.reduce((sum, t) => sum + open.get(t)!, 0) !==
      r.balance
    )
      throw new Error("it doesn't balance any more: look at it again");
    await this.write(hex, 'reconcile', f.newId(), 'create', {
      account: id,
      date: r.date,
      balance: r.balance,
      ticked: ticked.map(x => wire.fromHex(x)),
    });
    this.saveReconcileDraft(hex, accountId, null);
  }

  // a: name, type, own_type and owed (for your own type), currency, opening (signed as held) and opened. A loan's too:
  // lent_to, principal, first_emi and terms (loan.ts).
  async addAccount(hex: string, a: wire.Fields): Promise<string> {
    this.needOnline();
    const id = f.newId();
    await this.write(hex, 'account', id, 'create', {
      ...a,
      minor: minorUnits(readers.str(a.currency)),
    });
    return wire.hex(id);
  }

  async editAccount(
    hex: string,
    id: string,
    changes: wire.Fields
  ): Promise<void> {
    this.needOnline();
    // A household that can use it sees its name and starting day: those go there first, since Home may refuse the day.
    const follow = Object.fromEntries(
      Object.entries(changes).filter(([k]) => k === 'name' || k === 'opened')
    );
    if (hex === this.personalHex() && Object.keys(follow).length)
      for (const h of await this.sharing(id))
        if (h.listed) await this.setShared(h.id, id, follow);
    return this.write(hex, 'account', wire.fromHex(id), 'update', changes);
  }

  // Only at a zero balance. Every device checks it too (not_zero); asking first gives a plainer error. Closing stops any
  // household using it (5a), after copying what it recorded up to then.
  async closeAccount(hex: string, id: string): Promise<void> {
    this.needOnline();
    const zero = async () => {
      const a = (await this.accounts(hex)).find(x => x.id === id);
      if (!a) throw new Error('no such account');
      if (a.balance !== 0)
        throw new Error('only an account at a zero balance can be closed');
    };
    await zero();
    if (hex === this.personalHex())
      for (const h of await this.sharing(id))
        if (h.uses) await this.setShared(h.id, id, {stopped: true});
    await zero(); // a copy written on stopping may have moved it
    await this.editAccount(hex, id, {closed: true});
  }

  // --- a member's account a household can use (build.md, Step 2; protocol.md, D2) ------------------------------------
  // Listed on the member's own profile in the household, which only they can write. The household sees its name, currency
  // and starting day; the owner's devices copy each transfer with it into their personal books.

  private personalHex(): string | null {
    const id = readers.opt(readers.bytes)(
      this.db.selectValue(
        "select id from workspaces where kind = 'personal' and status = 'ok'"
      )
    );
    return id ? wire.hex(id) : null;
  }

  // How a household names a member's account: "Partner's Savings", or "Your Savings".
  private memberLabel(ws: Workspace, owner: Bytes, name: string): string {
    if (wire.hex(owner) === this.userHex) return `Your ${name}`;
    return `${readers.opt(readers.str)(ws.entity('profile', owner)?.fields.name) ?? 'A member'}'s ${name}`;
  }

  private accountName(ws: Workspace, id: Bytes): string | null {
    const own = readers.opt(readers.str)(ws.entity('account', id)?.fields.name);
    if (own !== undefined) return own;
    const m = ws.context().member(id);
    return m ? this.memberLabel(ws, m.owner, readers.str(m.fields.name)) : null;
  }

  // The members' accounts a household can use, oldest first. No balance: the household can't see one.
  async memberAccounts(hex: string) {
    const ws = await this.open(hex);
    const live = ws.liveEntries();
    return ws.entities('profile').flatMap(p =>
      wire.fieldsList(p.fields.accounts ?? [], 'accounts').map(x => {
        const owner = wire.hex(p.id);
        return {
          id: wire.hex(readers.bytes(x.id)),
          name: readers.str(x.name, 'name'),
          label: this.memberLabel(ws, p.id, readers.str(x.name)),
          currency: readers.str(x.currency, 'currency'),
          minor: readers.num(x.minor, 'minor'),
          opened: readers.str(x.opened, 'opened'),
          owner,
          ownerName: readers.opt(readers.str)(p.fields.name) ?? null,
          mine: owner === this.userHex,
          member: true,
          stopped: x.stopped === true,
          closed: memberAccountClosed(x, rules.isMember(ws.state, owner)),
          hasEntries: live.some(e =>
            effects(e.type, e.fields).some(([a]) =>
              wire.equal(a, readers.bytes(x.id))
            )
          ),
        };
      })
    );
  }

  // Each household you're in, and whether it lists this personal account (listed), can use it now (uses), and whether
  // its last sync failed, so copies may be waiting.
  async sharing(accountId: string) {
    const id = wire.fromHex(accountId);
    const out = [];
    for (const r of this.db.selectObjects(
      "select id from workspaces where kind = 'household' and status = 'ok' order by rowid"
    )) {
      const hex = wire.hex(readers.bytes(r.id));
      const ws = await this.open(hex);
      if (!rules.isMember(ws.state, this.userHex)) continue;
      const x = ws
        .profileAccounts(this.account!.user_id)
        .find(y => wire.equal(readers.bytes(y.id), id));
      out.push({
        id: hex,
        name: readers.opt(readers.str)(ws.record()?.name) ?? null,
        listed: !!x,
        uses: !!x && x.stopped !== true,
        waiting: this.failures.has(hex),
      });
    }
    return out;
  }

  // Let a household use one of your personal accounts (stopped: false), or stop (true).
  async shareAccount(
    homeHex: string,
    accountId: string,
    stopped = false
  ): Promise<void> {
    this.needOnline();
    const personal = this.personalHex();
    const a = personal
      ? (await this.open(personal)).entity('account', wire.fromHex(accountId))
      : null;
    if (!a || a.deleted || (a.fields.closed === true && !stopped))
      throw new Error('no such account');
    await this.setShared(homeHex, accountId, {
      name: a.fields.name,
      currency: a.fields.currency,
      minor: a.fields.minor,
      opened: a.fields.opened,
      stopped,
    });
  }

  // Changes this account's entry on your profile in a household, adding it if it's new. Stopping copies what came before.
  private async setShared(
    homeHex: string,
    accountId: string,
    changes: wire.Fields
  ): Promise<void> {
    const home = await this.ws(homeHex);
    await this.pull(home); // the whole list is written back: start from the latest
    const me = this.account!.user_id;
    const id = wire.fromHex(accountId);
    const profile = home.entity('profile', me);
    const items = home.profileAccounts(me).slice();
    const at = items.findIndex(x => wire.equal(readers.bytes(x.id), id));
    if (
      at >= 0 &&
      Object.entries(changes).every(([k, v]) => items[at][k] === v)
    )
      return;
    if (at < 0) items.push({id, ...changes});
    else items[at] = {...items[at], ...changes};
    await this.write(
      homeHex,
      'profile',
      me,
      profile ? 'update' : 'create',
      profile
        ? {accounts: items}
        : {name: this.account!.username, accounts: items}
    );
    if (changes.stopped === true) await this.copyMoves(home);
  }

  // Your shares first, so your Home heads exist, then the copies, which come out of them (protocol.md, D2 and D3).
  private async copyMoves(home: Workspace): Promise<void> {
    await this.copyShares(home);
    await this.copyEntries(home);
  }

  // Writes, changes and deletes the copies of a household's transfers, spends and refunds with your accounts in your personal
  // books, so they match it (D2). From version 9 each comes out of your Home head: in the account's currency, or else in the
  // currency of the household's side, at its amount there. A copy that can't be written (its account closed) waits; the next
  // sync tries again.
  private copied = new Map<string, string>(); // per household: both logs' seqs at its last pass that changed nothing
  private async copyEntries(home: Workspace): Promise<void> {
    const mine = home
      .profileAccounts(this.account!.user_id)
      .map(x => readers.bytes(x.id));
    const personal = this.personalHex();
    if (!mine.length || !personal) return;
    const ps = await this.open(personal);
    const at = `${home.appliedSeq}:${ps.appliedSeq}`; // the copies follow from these two logs alone
    if (this.copied.get(home.hex) === at) return;
    const umk = this.account!.umk!;
    const where =
      readers.opt(readers.str)(home.record()?.name) ?? 'A household';
    // Your Home head by what it is, not an id from your keys, which "Report lost" changes (as in copyShares, review A.6).
    const pctx = ps.context();
    const homeHead = (currency: string) => pctx.homeHead(home.id, currency);
    // Each lookup once per pass, not once per entry (review C.4.4).
    const currencyOf = memoByKey(a => this.accountCurrency(home, a));
    const nameOf = memoByKey(a => this.accountName(home, a));
    const headOf = memoByKey(h => home.entity('head', h)?.fields);
    const nameBy = memoByKey(u =>
      readers.opt(readers.str)(home.entity('profile', u)?.fields.name)
    );
    const creators = new Map(
      MEMBER_ACCOUNT_TYPES.map(t => [t, home.creators(t)])
    );
    // The copy's id needs the entry's history replayed and two key derivations: only for a copy about to be made.
    const want = new Map<string, {id: () => Bytes; fields: wire.Fields}>(); // by entry and account: a key replacement (D7) changes the UMK, not the copies
    for (const e of home.liveEntries()) {
      if (e.type !== 'transfer' && e.type !== 'spend' && e.type !== 'refund')
        continue;
      for (const [a, n] of effects(e.type, e.fields)) {
        if (!mine.some(m => wire.equal(m, a))) continue;
        const by = creators.get(e.type)!.get(wire.hex(e.id))!.author;
        const byName = nameBy(by);
        const currency = currencyOf(a);
        const fields: wire.Fields = {
          account: a,
          amount: n,
          date: e.fields.date,
          household: home.id,
          entry: e.id,
          where,
          recorded_by: by,
          kind: e.type,
          ...(byName ? {recorded_by_name: byName} : {}),
        };
        let head = currency ? homeHead(currency) : null;
        let there = 0; // the household's side, in its own currency, when your Home head is in that one
        if (e.type === 'transfer') {
          const other = readers.bytes(
            wire.equal(a, readers.bytes(e.fields.from))
              ? e.fields.to
              : e.fields.from
          );
          fields.other = nameOf(other) ?? 'An account';
          const otherCurrency = currencyOf(other);
          if (!head && otherCurrency)
            [head, there] = [
              homeHead(otherCurrency),
              wire.equal(other, readers.bytes(e.fields.to))
                ? readers.opt(readers.num)(e.fields.amount_to) ||
                  readers.num(e.fields.amount)
                : readers.num(e.fields.amount),
            ];
        } else {
          const h = e.fields.head
            ? headOf(readers.bytes(e.fields.head))
            : undefined; // an import's may have none
          fields.other = fields.spent_on =
            readers.opt(readers.str)(h?.name) ?? 'A budget head';
          if (!head && h)
            [head, there] = [
              homeHead(readers.str(h.currency)),
              readers.opt(readers.num)(e.fields.amount_head) || 0,
            ];
        }
        if (head) fields.head = head;
        if (head && there) fields.amount_head = there;
        want.set(`${wire.hex(e.id)}:${wire.hex(a)}`, {
          id: () =>
            f.copyId(
              umk,
              home.id,
              e.id,
              this.namedSince(home, e.type, e.id, a)
            ),
          fields,
        });
      }
    }
    let wrote = false;
    let failed = false;
    const put = async (
      id: Bytes,
      action: 'create' | 'update' | 'delete',
      fields: wire.Fields
    ) => {
      try {
        await this.write(personal, 'moved', id, action, fields, false);
        wrote = true;
      } catch {
        failed = true; // stays waiting, e.g. on an account closed since
      }
    };
    // Not twice: copies written but not yet sent wait for their sync.
    const unsent = new Set(
      this.db
        .selectObjects(
          "select entity_id from outbox where workspace_id = ? and entity_type = 'moved'",
          [ps.id]
        )
        .map(r => wire.hex(readers.bytes(r.entity_id)))
    );
    for (const c of ps.entities('moved')) {
      if (
        !wire.equal(readers.bytes(c.fields.household), home.id) ||
        unsent.has(wire.hex(c.id))
      )
        continue;
      const k = `${wire.hex(readers.bytes(c.fields.entry))}:${wire.hex(readers.bytes(c.fields.account))}`;
      const w = want.get(k);
      want.delete(k);
      if (!w) {
        await put(c.id, 'delete', {});
        continue;
      }
      // A copy written before version 9 keeps having no kind: it's fixed once written.
      const diff = Object.fromEntries(
        Object.entries(w.fields).filter(
          ([n, v]) =>
            !['account', 'household', 'entry', 'kind'].includes(n) &&
            !wire.same(c.fields[n], v)
        )
      );
      // A field stays once set: a second amount the copy no longer needs (no Home head, or one in its own currency) goes to 0 (review A.19).
      if (c.fields.amount_head && !w.fields.amount_head)
        Object.assign(diff, {amount_head: 0});
      if (Object.keys(diff).length) await put(c.id, 'update', diff);
    }
    for (const w of want.values()) {
      const id = w.id();
      if (!unsent.has(wire.hex(id)) && !ps.existing('moved', id).exists)
        await put(id, 'create', w.fields);
    }
    if (!wrote && !failed) this.copied.set(home.hex, at);
    if (wrote)
      await this.sync(personal).catch(e => {
        if (!(e instanceof ApiError && e.code === 'offline')) throw e;
      });
  }

  // For "paid from your account" (10, 23): which of yours an entry named, as it stood at seq (a delete: just before), by its
  // own name, and its amount on your side.
  private yourSide(ws: Workspace, type: string, id: Bytes, seq: number) {
    const x = ws.fieldsAt(
      type,
      id,
      ws.applied(type, id).some(c => c.seq === seq && c.action === 'delete')
        ? seq - 1
        : seq
    ).fields;
    for (const k of ['account', 'from', 'to']) {
      const m =
        x[k] instanceof Uint8Array
          ? ws.context().member(readers.bytes(x[k]))
          : null;
      if (!m || wire.hex(m.owner) !== this.userHex) continue;
      const amount = sideAmount(x, k);
      const other = k === 'from' ? x.to : k === 'to' ? x.from : null;
      return {
        id: wire.hex(readers.bytes(x[k])),
        side: k,
        name: readers.str(m.fields.name, 'name'),
        currency: readers.str(m.fields.currency, 'currency'),
        minor: readers.num(m.fields.minor, 'minor'),
        amount,
        head: x.head
          ? (readers.opt(readers.str)(
              ws.entity('head', readers.bytes(x.head))?.fields.name
            ) ?? null)
          : null,
        other: other ? this.accountName(ws, readers.bytes(other)) : null,
      };
    }
    return null;
  }

  // An account's currency, the household's own or a member's.
  private accountCurrency(ws: Workspace, id: Bytes): string | null {
    const key = `${ws.typeVersion('account')}|${ws.typeVersion('profile')}`;
    let c = this.currencyMemo.get(ws);
    if (c?.key !== key) {
      // every live account's and member account's currency, once per change to them (review C.4.3)
      const map = new Map<string, string>();
      for (const a of ws.entities('account'))
        map.set(wire.hex(a.id), readers.str(a.fields.currency));
      for (const p of ws.entities('profile'))
        for (const x of wire.fieldsList(p.fields.accounts ?? []))
          if (!map.has(wire.hex(readers.bytes(x.id))))
            map.set(wire.hex(readers.bytes(x.id)), readers.str(x.currency));
      this.currencyMemo.set(ws, (c = {key, map}));
    }
    return (
      c.map.get(wire.hex(id)) ??
      readers.opt(readers.str)(ws.entity('account', id)?.fields.currency) ??
      null
    ); // a deleted one: looked up
  }

  // Each head's first day, from the kept list; a deleted head's looked up (review C.4.3).
  private headFrom(ws: Workspace): (hid: string) => string {
    const froms = new Map(
      ws.entities('head').map(h => [wire.hex(h.id), readers.str(h.fields.from)])
    );
    return hid =>
      froms.get(hid) ??
      readers.str(ws.entity('head', wire.fromHex(hid))?.fields.from);
  }

  // The seq of the change from which a household entry has named this account, replaying its changes.
  private namedSince(
    home: Workspace,
    type: string,
    entry: Bytes,
    account: Bytes
  ): number {
    let fields: wire.Fields = {};
    let since = 0;
    const names = (x: wire.Fields) =>
      accountsNamed(type, x).some(a => wire.equal(a, account));
    for (const c of home.applied(type, entry)) {
      const was = names(fields);
      fields = {...fields, ...c.fields};
      if (!was && names(fields)) since = c.seq;
    }
    return since;
  }

  // Each member's share of a household's budget heads, by month and currency, to this month (home.ts). With no ratio, the
  // member who made the household has the lot, until an earner sets one (build.md, Months).
  private homeShares(
    home: Workspace,
    today: string
  ): {shares: ShareMonth[]; day: Day; main: string | null; members: string[]} {
    const models = this.modelsIn(home);
    const w = this.wsFields(home, models);
    const day = monthDays(w);
    const main = readers.opt(readers.str)(w.currency) ?? null;
    const all = this.allMonths(home, today, false, models);
    const members = [...home.state.members]
      .filter(([, m]) => m.active)
      .map(([u]) => u);
    const heads = this.modelHeads(home, models)
      .filter(h => h.fields.kind !== HOME_KIND)
      .map(({id, fields: h}): ShareHead => {
        const months = all
          .get(wire.hex(id))!
          .months.filter(m => m.state !== 'ahead');
        return {
          name: readers.str(h.name),
          currency: readers.str(h.currency),
          shares: shareParts(h.shares),
          reshared: wire.fieldsList(h.reshared ?? []).map(r => ({
            from: readers.str(r.from),
            shares: shareParts(r.shares),
          })),
          months: months.map(m => ({start: m.start, given: m.given})),
          inMain: h.currency === main ? undefined : n => headInMain(h, n),
        };
      });
    const ratio = wire.fieldsList(w.ratio ?? []).map(r => ({
      from: readers.str(r.from),
      shares: shareParts(r.shares),
    }));
    return {
      shares: shareMonths(heads, ratio, day, firstMember(home)),
      day,
      main,
      members,
    };
  }

  // Your Home head per currency, in a "Households" group, and your share of each month, kept in step with the household
  // (D3; build.md, Your Home head). Each with an id from the household, so your devices write it once.
  private shared = new Map<string, string>();
  private async copyShares(home: Workspace): Promise<void> {
    const personal = this.personalHex();
    if (!personal) return;
    const ps = await this.open(personal);
    const today = localDay();
    const at = `${home.appliedSeq}:${ps.appliedSeq}:${today}`;
    if (this.shared.get(home.hex) === at) return;
    const umk = this.account!.umk!;
    const all = this.homeShares(home, today);
    const myMain = readers.opt(readers.str)(ps.record()?.currency);
    const mine = all.shares.flatMap(m => {
      const s = m.byMember.get(this.userHex);
      // In your main currency too, at Home's rate, when Home's main currency is yours (8b, 19b).
      const main =
        m.currency !== myMain && all.main === myMain
          ? {amount_main: s?.main ?? 0}
          : {};
      return s
        ? [
            {
              start: m.start,
              currency: m.currency,
              amount: s.amount,
              heads: s.heads,
              ...main,
            },
          ]
        : [];
    });
    const unsent = new Set(
      this.db
        .selectObjects('select entity_id from outbox where workspace_id = ?', [
          ps.id,
        ])
        .map(r => wire.hex(readers.bytes(r.entity_id)))
    );
    const known = (type: string, id: Bytes) =>
      unsent.has(wire.hex(id)) || ps.existing(type, id).exists;
    let [wrote, failed] = [false, false];
    const put = async (
      type: string,
      id: Bytes,
      action: 'create' | 'update' | 'delete',
      fields: wire.Fields
    ) => {
      try {
        await this.write(personal, type, id, action, fields, false);
        unsent.add(wire.hex(id));
        wrote = true;
      } catch {
        failed = true; // tried again on the next sync
      }
    };
    const where =
      readers.opt(readers.str)(home.record()?.name) ?? 'A household';
    // Found by what they are, not by the ids they were made with: "Report lost" (D7) changes the key those come from (review
    // A.6). A derived id names a new one, so each device writes it once; one already used (deleted since) gets a random id.
    const fresh = (type: string, label: string, scope = home.id) => {
      const id = f.homeId(umk, scope, label);
      return known(type, id) ? f.newId() : id;
    };
    const live = (type: string, id: Bytes) =>
      !!ps.entity(type, id) && !ps.entity(type, id)!.deleted;
    const ctx = ps.context();
    const homeHeads = ps
      .entities('head')
      .filter(h => h.fields.kind === HOME_KIND);
    let group: Bytes | null =
      homeHeads
        .map(h => readers.bytes(h.fields.group))
        .find(g => live('group', g)) ?? null;
    const heads = new Map<string, Bytes>();
    for (const currency of new Set(mine.map(x => x.currency))) {
      const had = ctx.homeHead(home.id, currency);
      if (had) {
        heads.set(currency, had);
        continue;
      }
      const derived = f.homeId(umk, home.id, `head ${currency}`);
      if (unsent.has(wire.hex(derived))) {
        heads.set(currency, derived);
        continue;
      }
      if (!group) {
        const g = f.homeId(umk, new Uint8Array(16), 'group households');
        group =
          unsent.has(wire.hex(g)) || live('group', g)
            ? g
            : fresh('group', 'group households', new Uint8Array(16));
        if (!unsent.has(wire.hex(group)) && !live('group', group))
          await put('group', group, 'create', {
            name: 'Households',
            colour: 'neutral',
          });
      }
      const id = fresh('head', `head ${currency}`);
      heads.set(currency, id);
      await put('head', id, 'create', {
        name: where,
        group,
        currency,
        minor: minorUnits(currency),
        kind: HOME_KIND,
        household: home.id,
        from: mine.find(x => x.currency === currency)!.start,
      });
    }
    // Shares by head and month (review A.16): one deleted can be written again, under a new id.
    const key = (head: Bytes, month: string) => `${wire.hex(head)} ${month}`;
    const want = new Map<string, wire.Fields>();
    for (const {start, currency, amount, heads: parts, ...x} of mine)
      want.set(key(heads.get(currency)!, start), {
        head: heads.get(currency)!,
        month: start,
        amount,
        heads: parts,
        ...('amount_main' in x ? {amount_main: x.amount_main} : {}),
      });
    const ours = new Set(
      [...ps.entities('head')]
        .filter(
          h =>
            h.fields.kind === HOME_KIND &&
            wire.equal(readers.bytes(h.fields.household), home.id)
        )
        .map(h => wire.hex(h.id))
    );
    for (const c of ps.entities('share')) {
      if (
        !ours.has(wire.hex(readers.bytes(c.fields.head))) ||
        unsent.has(wire.hex(c.id))
      )
        continue;
      const k = key(readers.bytes(c.fields.head), readers.str(c.fields.month));
      const w = want.get(k);
      want.delete(k);
      if (!w) await put('share', c.id, 'delete', {});
      else {
        const diff = Object.fromEntries(
          Object.entries(w).filter(
            ([n, v]) =>
              n !== 'head' && n !== 'month' && !wire.same(c.fields[n], v)
          )
        );
        if (c.fields.amount_main !== undefined && w.amount_main === undefined)
          diff.amount_main = 0; // a field stays once set
        if (Object.keys(diff).length) await put('share', c.id, 'update', diff);
      }
    }
    const pending = new Set(
      this.db
        .selectObjects(
          "select entity_id, payload from outbox where workspace_id = ? and entity_type = 'share'",
          [ps.id]
        )
        .map(r => {
          const p = wire.decode(readers.bytes(r.payload));
          return p.head ? key(readers.bytes(p.head), readers.str(p.month)) : '';
        })
    );
    const currencyOf = new Map([...heads].map(([c, h]) => [wire.hex(h), c]));
    for (const [k, w] of want)
      if (!pending.has(k))
        await put(
          'share',
          fresh(
            'share',
            `share ${readers.str(w.month)} ${currencyOf.get(k.slice(0, 32))}`
          ),
          'create',
          w
        );
    if (!wrote && !failed) this.shared.set(home.hex, at);
    if (wrote)
      await this.sync(personal).catch(e => {
        if (!(e instanceof ApiError && e.code === 'offline')) throw e;
      });
  }

  reopenAccount(hex: string, id: string): Promise<void> {
    return this.editAccount(hex, id, {closed: false});
  }

  // Only while it has no entries (has_entries). Any household using it stops first, as on closing.
  async deleteAccount(hex: string, id: string): Promise<void> {
    this.needOnline();
    if (hex === this.personalHex())
      for (const h of await this.sharing(id))
        if (h.uses) await this.setShared(h.id, id, {stopped: true});
    return this.write(hex, 'account', wire.fromHex(id), 'delete', {});
  }

  // --- entries: transfers, income, corrections, spends and refunds ------------------------------------------------
  // A transfer: from, to, amount (in from's units), amount_to (in to's, when the currencies differ), date, note.
  // Income: account, amount, kind, whose, date, note. A correction: account, amount (signed as held), date, note; delete only.
  // A spend or refund: account, head, amount (in the account's units), amount_head (in the head's, when they differ), date, note.
  // Ids come and go as hex. Only spends and refunds work offline.

  async addEntry(
    hex: string,
    type: string,
    fields: wire.Fields
  ): Promise<string> {
    if (!OFFLINE.includes(type)) this.needOnline();
    const id = f.newId();
    const ws = await this.ws(hex);
    await this.write(
      hex,
      entryType(type),
      id,
      'create',
      this.withMain(ws, type, idsIn(fields))
    );
    return wire.hex(id);
  }

  async editEntry(
    hex: string,
    type: string,
    id: string,
    changes: wire.Fields
  ): Promise<void> {
    if (!OFFLINE.includes(type)) this.needOnline();
    const ws = await this.ws(hex);
    const was = ws.entity(entryType(type), wire.fromHex(id))?.fields ?? null;
    return this.write(
      hex,
      entryType(type),
      wire.fromHex(id),
      'update',
      this.withMain(ws, type, idsIn(changes), was)
    );
  }

  deleteEntry(hex: string, type: string, id: string): Promise<void> {
    if (!OFFLINE.includes(type)) this.needOnline();
    return this.write(hex, entryType(type), wire.fromHex(id), 'delete', {});
  }

  // "This was an EMI" (10a): the EMI is recorded first, then the transfer deleted, so there's never a moment with neither.
  // If the delete fails, the EMI stays and the transfer's page offers to delete it again.
  async emiFromTransfer(
    hex: string,
    transferId: string,
    fields: wire.Fields
  ): Promise<{id: string; deleted: boolean}> {
    const id = await this.addEntry(hex, 'emi', fields);
    try {
      await this.deleteEntry(hex, 'transfer', transferId);
      return {id, deleted: true};
    } catch {
      return {id, deleted: false};
    }
  }

  // --- recurring entries (build.md, Step 4, PR 3) -------------------------------------------------------------------
  // A rule's first entry is written now; the rest are queued on the server QUEUE_DAYS ahead, topped up on every sync by
  // any device whose member may add that kind (16a). A rule that asks first queues a `due` record instead (5a).

  // A new rule, and the entry it starts with. EMI rules ask first and follow the loan's schedule (7b).
  async addRule(
    hex: string,
    r: {
      kind: string;
      entry: wire.Fields;
      every?: number;
      unit?: string;
      last_day?: boolean;
      weekends: string;
      ask: boolean;
      first: wire.Fields;
      follows?: string;
    }
  ): Promise<string> {
    this.needOnline();
    const ws = await this.ws(hex);
    const id = f.newId();
    const start =
      r.kind === 'emi' ? readers.str(r.first.due) : readers.str(r.first.date);
    const rule: wire.Fields = {
      kind: r.kind,
      entry: this.withMain(ws, r.kind, idsIn(r.entry)),
      start,
      weekends: r.weekends,
      ask: r.kind === 'emi' || r.ask,
      tz: zone(),
      ...(r.kind === 'emi'
        ? {}
        : {
            every: r.every!,
            unit: r.unit!,
            ...(r.last_day ? {last_day: true} : {}),
          }),
      ...(r.follows ? {follows: wire.fromHex(r.follows)} : {}),
    };
    this.toOutbox(ws, 'rule', id, 'create', rule);
    this.toOutbox(
      ws,
      entryType(r.kind),
      f.occurrenceId(id, start, 'entry'),
      'create',
      {...this.withMain(ws, r.kind, idsIn(r.first)), rule: id, rule_due: start}
    );
    await this.sync(hex).catch(e => {
      if (!(e instanceof ApiError && e.code === 'offline')) throw e;
    });
    return wire.hex(id);
  }

  // Changed from now on (answer 1): this rule ends before `from`, and a new one starts there, pointing back to it.
  async changeRule(
    hex: string,
    id: string,
    from: string,
    c: {
      entry?: wire.Fields;
      every?: number;
      unit?: string;
      last_day?: boolean;
      weekends?: string;
      ask?: boolean;
    }
  ): Promise<string> {
    this.needOnline();
    const ws = await this.ws(hex);
    const old = ws.entity('rule', wire.fromHex(id))?.fields;
    if (!old) throw new Refused('that rule is gone', 'no_rule');
    const nid = f.newId();
    const unit = c.unit ?? readers.opt(readers.str)(old.unit);
    const lastDay =
      (c.last_day ?? old.last_day === true) && monthEnd(from) === from; // only from a month's end (review A.23)
    const rule: wire.Fields = {
      kind: old.kind,
      entry: this.withMain(
        ws,
        readers.str(old.kind),
        c.entry ? idsIn(c.entry) : wire.fields(old.entry)
      ), // review A.12
      start: from,
      weekends: c.weekends ?? old.weekends,
      ask: old.kind === 'emi' || (c.ask ?? old.ask === true),
      tz: zone(),
      follows: wire.fromHex(id),
      ...(old.kind === 'emi'
        ? {}
        : {
            every: c.every ?? old.every,
            unit: unit!,
            ...(lastDay && (unit === 'm' || unit === 'y')
              ? {last_day: true}
              : {}),
          }),
    };
    if (!old.ends || readers.str(old.ends) > from)
      this.toOutbox(ws, 'rule', wire.fromHex(id), 'update', {ends: from});
    this.toOutbox(ws, 'rule', nid, 'create', rule);
    await this.sync(hex).catch(e => {
      if (!(e instanceof ApiError && e.code === 'offline')) throw e;
    });
    return wire.hex(nid);
  }

  // One date only (4a): skipped, or with other amounts, day or note; null puts it back as the rule has it.
  async ruleOnce(
    hex: string,
    id: string,
    due: string,
    change: {skip: true} | {fields: wire.Fields} | null
  ): Promise<void> {
    this.needOnline();
    const ws = await this.open(hex);
    const r = ws.entity('rule', wire.fromHex(id))?.fields;
    if (!r) throw new Refused('that rule is gone', 'no_rule');
    const once = wire.fieldsList(r.once ?? []).filter(o => o.due !== due);
    if (change)
      once.push({
        due,
        ...('skip' in change
          ? {skip: true}
          : {
              fields: this.withMain(
                ws,
                readers.str(r.kind),
                change.fields,
                wire.fields(r.entry, 'entry')
              ),
            }),
      }); // review A.12
    once.sort((a, b) => readers.str(a.due).localeCompare(readers.str(b.due)));
    await this.write(hex, 'rule', wire.fromHex(id), 'update', {once});
  }

  // Stopped from a day on: nothing on or after it posts; entries already made stay.
  async stopRule(hex: string, id: string, from = localDay()): Promise<void> {
    this.needOnline();
    const start = readers.opt(readers.str)(
      (await this.open(hex)).entity('rule', wire.fromHex(id))?.fields.start
    );
    await this.write(hex, 'rule', wire.fromHex(id), 'update', {
      ends: start && start > from ? start : from,
    }); // one not started yet: none at all
  }

  deleteRule(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'rule', wire.fromHex(id), 'delete', {});
  }

  // A waiting occurrence (5a): confirmed with what it would post, or what the person changed first.
  async confirmDue(
    hex: string,
    dueId: string,
    fields: wire.Fields
  ): Promise<void> {
    const ws = await this.open(hex);
    const d = ws.entity('due', wire.fromHex(dueId))?.fields;
    const r = d && ws.entity('rule', readers.bytes(d.rule))?.fields;
    if (!d || !r) throw new Refused("that's gone", 'no_rule');
    const due = readers.str(d.rule_due);
    const extra: wire.Fields = r.kind === 'emi' ? {due} : {};
    await this.write(
      hex,
      entryType(readers.str(r.kind)),
      f.occurrenceId(readers.bytes(d.rule), due, 'entry'),
      'create',
      {
        ...this.withMain(ws, readers.str(r.kind), idsIn(fields)),
        ...extra,
        rule: d.rule,
        rule_due: due,
      }
    ); // review A.12
  }

  skipDue(hex: string, dueId: string): Promise<void> {
    return this.write(hex, 'due', wire.fromHex(dueId), 'update', {
      skipped: true,
    });
  }

  // What a rule posts and its loan: repeat.ts's, which the content rules use too (review A.4).
  private ruleEntry(r: wire.Fields, due: string): wire.Fields {
    return ruleEntry(r, due);
  }

  private ruleLoan(ws: Workspace, r: wire.Fields): Loan | null {
    return ruleLoan(r, id => ws.entity('account', id));
  }

  // Each date's state, from `from` to `to`: made (its entry, or its waiting record, exists), skipped, or still to come.
  private ruleDates(
    ws: Workspace,
    id: Bytes,
    r: wire.Fields,
    from: string,
    to: string
  ): Array<{
    due: string;
    day: string;
    state: 'made' | 'waiting' | 'skipped' | 'next';
    entry: string | null;
  }> {
    const loan = this.ruleLoan(ws, r);
    if (r.kind === 'emi' && !loan) return [];
    const type = entryType(readers.str(r.kind));
    return dates(datesOf(r), from, to, loan).map(due => {
      const eid = f.occurrenceId(id, due, 'entry');
      const once = onceFor(r, due);
      const day =
        readers.opt(readers.str)(
          once?.fields === undefined ? undefined : wire.fields(once.fields).date
        ) ?? shift(due, weekendsOf(r.weekends));
      if (
        ws.existing(type, eid).exists ||
        (loan &&
          ws.context().emiFor(readers.bytes(wire.fields(r.entry).loan), due))
      )
        return {due, day, state: 'made' as const, entry: wire.hex(eid)};
      if (once?.skip) return {due, day, state: 'skipped' as const, entry: null};
      const d =
        r.ask === true
          ? ws.entity('due', f.occurrenceId(id, due, 'due'))
          : null;
      if (d)
        return {
          due,
          day,
          state: d.fields.skipped ? ('skipped' as const) : ('waiting' as const),
          entry: null,
        };
      return {due, day, state: 'next' as const, entry: null};
    });
  }

  // On every sync (16a): queue what's due in the next QUEUE_DAYS that isn't queued since the rule last changed; withdraw
  // what's stale where this member may. A date gone by with nothing made is written now if it still can be, or else
  // stops its rule, saying why (8b). Failures here never hold up the sync.
  private async topUpRules(ws: Workspace): Promise<void> {
    if (!this.online || !ws.entities('rule').length) return;
    const me = this.me();
    const now = Date.now();
    // In UTC, so devices in different time zones agree on the last day queued (review A.19).
    const horizon = new Date(now + QUEUE_DAYS * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const back = new Date(now - QUEUE_DAYS * 86_400_000)
      .toISOString()
      .slice(0, 10);
    let queued: Array<{
      entity: string;
      seen: number;
      change: Bytes;
      author: string;
      release: number;
    }>;
    try {
      const list = await this.get(`workspaces/${uuid(ws.id)}/queue/list`);
      queued = readers.listOf(list.items, readers.rec, 'items').map(x => ({
        entity: wire.hex(wire.b64d(readers.str(x.entity_id, 'entity_id'))),
        seen: readers.num(x.seen_seq, 'seen_seq'),
        change: wire.b64d(readers.str(x.change_id, 'change_id')),
        author: wire.hex(wire.b64d(readers.str(x.author, 'author'))),
        release: readers.num(x.release_at, 'release_at'),
      }));
    } catch (e) {
      if (e instanceof ApiError && !e.endsSession) return;
      throw e;
    }
    const byEntity = new Map<string, typeof queued>(); // not a scan of the queue per date (review C.4.1)
    for (const q of queued)
      byEntity.set(q.entity, [...(byEntity.get(q.entity) ?? []), q]);
    const fresh: Array<{p: Pending; at: number; alerts: Bytes[]}> = [];
    const keep = new Set<string>(); // queued copies still as their rule makes them
    const earner = rules.isEarner(ws.state, this.userHex);
    let wrote = false;
    for (const {id, fields: r} of ws.entities('rule')) {
      if (
        !rules.may(
          ws.state,
          this.userHex,
          entryType(readers.str(r.kind)),
          'create'
        )
      )
        continue;
      const lastSeq = ws.applied('rule', id).at(-1)?.seq ?? 0;
      const from = readers.str(r.start) > back ? readers.str(r.start) : back;
      for (const d of this.ruleDates(ws, id, r, from, horizon)) {
        if (d.state !== 'next') continue;
        const ask = r.ask === true;
        const type = ask ? 'due' : entryType(readers.str(r.kind));
        const eid = f.occurrenceId(id, d.due, ask ? 'due' : 'entry');
        const fields: wire.Fields = ask
          ? {rule: id, rule_due: d.due}
          : {...this.ruleEntry(r, d.due), rule: id, rule_due: d.due};
        const at = releaseAt(d.day, readers.str(r.tz));
        // A copy still listed 2 hours past its release won't be released: it's withdrawn, and written here (review A.18).
        const good = (byEntity.get(wire.hex(eid)) ?? []).find(
          q => q.seen >= lastSeq && q.release >= now - 2 * 3_600_000
        );
        if (good) {
          keep.add(wire.hex(good.change));
          continue;
        }
        const problem = contentProblem(
          ws.hex,
          type,
          wire.hex(eid),
          'create',
          fields,
          ws.existing(type, eid),
          RULES_VERSION,
          ws.context(me.userId)
        );
        if (at < now - 2 * 3_600_000) {
          // gone by, and not made
          if (!problem) this.toOutbox(ws, type, eid, 'create', fields);
          else
            this.toOutbox(ws, 'rule', id, 'update', {
              ends: d.due,
              failed: {due: d.due, code: problem},
            });
          wrote = true;
          if (problem) break;
          continue;
        }
        if (problem) continue; // it may be valid by its day (an account opened later, say); if not, it stops the rule then
        const p: Pending = {
          id: 0,
          change_id: f.newChangeId(),
          entity_type: type,
          entity_id: eid,
          action: 'create',
          payload: wire.encode(fields),
          seen_seq: ws.appliedSeq,
          epoch: ws.state.epoch,
          client_time: now,
        };
        fresh.push({
          p,
          at,
          alerts: ask ? [] : this.queuedAlerts(ws, type, fields),
        });
      }
    }
    // The rest are stale (a rule changed, skipped, stopped or deleted since), or doubles: withdrawn where this member may.
    const stale = queued
      .filter(
        q =>
          !keep.has(wire.hex(q.change)) && (earner || q.author === this.userHex)
      )
      .map(q => q.change);
    if (stale.length) {
      await this.post(`workspaces/${uuid(ws.id)}/queue/withdraw`, {
        change_ids: stale.map(uuid),
      }).catch(() => {}); // their alerts go with them
    }
    for (let i = 0; i < fresh.length; i += 100) {
      const batch = fresh.slice(i, i + 100);
      try {
        await this.post(`workspaces/${uuid(ws.id)}/queue`, {
          items: batch.map(x => ({
            entry: ws.change(me, x.p, null),
            release_at: x.at,
          })),
        });
      } catch (e) {
        if (e instanceof ApiError && !e.endsSession) break; // full (too_many_queued), or refused: the next sync tries again
        throw e;
      }
      const failed: Bytes[] = [];
      for (const x of batch) {
        if (
          x.alerts.length &&
          !(await this.sendAlerts(
            ws,
            x.alerts.map(to => ({
              to,
              what: {
                workspace: ws.id,
                type: x.p.entity_type,
                action: 'create',
                entity: x.p.entity_id,
              },
            })),
            x.at,
            x.p.change_id
          ))
        )
          failed.push(x.p.change_id);
      }
      if (failed.length) {
        // withdrawn, so the next sync queues them again with their alerts (review A.25)
        await this.post(`workspaces/${uuid(ws.id)}/queue/withdraw`, {
          change_ids: failed.map(uuid),
        }).catch(() => {});
        break;
      }
    }
    if (wrote) await this.push(ws);
  }

  // Who an occurrence will alert on its day (9a): the owners of members' accounts it uses, other than you.
  private queuedAlerts(ws: Workspace, type: string, x: wire.Fields): Bytes[] {
    if (ws.state.kind !== 'household' || !MEMBER_ACCOUNT_TYPES.includes(type))
      return [];
    const ctx = ws.context();
    const owners = new Set<string>();
    for (const a of type === 'transfer' ? [x.from, x.to] : [x.account]) {
      const m = ctx.member(readers.bytes(a));
      if (m && wire.hex(m.owner) !== this.userHex)
        owners.add(wire.hex(m.owner));
    }
    return [...owners].map(wire.fromHex);
  }

  // Repeating (More): each rule that nothing carries on from, with its next date, newest first.
  async repeating(hex: string, today = localDay()) {
    const ws = await this.open(hex);
    const all = ws.entities('rule');
    const followed = new Set(
      all
        .filter(r => r.fields.follows)
        .map(r => wire.hex(readers.bytes(r.fields.follows)))
    );
    const list = all
      .filter(r => !followed.has(wire.hex(r.id)))
      .map(({id, fields: r}) => {
        // A month ahead first, the rest only if nothing's next in it: a daily rule needn't work out 400 dates (review C.4.10).
        const within = (days: number) =>
          this.ruleDates(
            ws,
            id,
            r,
            today,
            localDay(new Date(Date.now() + days * 86_400_000))
          ).find(d => d.state !== 'made' && d.state !== 'skipped');
        const next = within(35) ?? within(400);
        return {...this.ruleSummary(ws, id, r), next: next?.day ?? null};
      });
    return {
      rules: list.toSorted((a, b) =>
        (a.next ?? '~').localeCompare(b.next ?? '~')
      ),
      may: rules.may(ws.state, this.userHex, 'rule', 'create'),
    };
  }

  private ruleSummary(ws: Workspace, id: Bytes, r: wire.Fields) {
    const e = wire.fields(r.entry, 'entry');
    const str = readers.opt(readers.str);
    const num = readers.opt(readers.num);
    const failed = r.failed === undefined ? undefined : wire.fields(r.failed);
    const acct = (a: unknown) =>
      a instanceof Uint8Array ? this.accountName(ws, a) : null;
    const head =
      e.head instanceof Uint8Array
        ? (readers.opt(readers.str)(ws.entity('head', e.head)?.fields.name) ??
          null)
        : null;
    const account = ws.entity(
      'account',
      readers.bytes(e.account ?? e.from ?? e.loan)
    )?.fields;
    return {
      id: wire.hex(id),
      kind: readers.str(r.kind, 'kind'),
      every: num(r.every, 'every') ?? null,
      unit: str(r.unit, 'unit') ?? null,
      last_day: r.last_day === true,
      weekends: weekendsOf(r.weekends),
      ask: r.ask === true,
      start: readers.str(r.start, 'start'),
      ends: str(r.ends, 'ends') ?? null,
      failed: failed
        ? {
            due: readers.str(failed.due, 'failed.due'),
            code: readers.str(failed.code, 'failed.code'),
          }
        : null,
      note: str(e.note, 'note') ?? null,
      head,
      account: acct(e.account ?? e.from),
      to: acct(e.to),
      loan: acct(e.loan),
      amount: num(e.amount, 'amount') ?? null,
      currency: str(account?.currency, 'currency') ?? null,
      minor: num(account?.minor, 'minor') ?? null,
      entry: idsOut(e),
    };
  }

  // A rule's page: the rule, what's coming (each to change or skip), what it made, and the rules before it.
  async rulePage(hex: string, id: string, today = localDay()) {
    const ws = await this.open(hex);
    const rid = wire.fromHex(id);
    const rec = ws.entity('rule', rid);
    if (!rec) return null;
    const r = rec.fields;
    const chain: Bytes[] = [rid];
    for (
      let p = readers.opt(readers.bytes)(r.follows);
      p && chain.length < 100;
      p = readers.opt(readers.bytes)(ws.entity('rule', p)?.fields.follows)
    )
      chain.push(p);
    const coming = rec.deleted
      ? []
      : this.ruleDates(
          ws,
          rid,
          r,
          today,
          localDay(new Date(Date.now() + QUEUE_DAYS * 86_400_000))
        )
          .filter(d => d.state !== 'made')
          .map(d => ({
            ...d,
            entry: idsOut(this.ruleEntry(r, d.due)),
            once: !!onceFor(r, d.due),
          }));
    const made = ws
      .liveEntries()
      .filter(
        e =>
          e.fields.rule instanceof Uint8Array &&
          chain.some(c => wire.equal(c, readers.bytes(e.fields.rule)))
      )
      .toSorted((a, b) =>
        readers.str(b.fields.date).localeCompare(readers.str(a.fields.date))
      )
      .slice(0, 24)
      .map(e => ({
        id: wire.hex(e.id),
        type: e.type,
        date: readers.str(e.fields.date, 'date'),
        amount: readers.opt(readers.num)(e.fields.amount, 'amount'),
      }));
    const creator = ws.creator('rule', rid);
    return {
      ...this.ruleSummary(ws, rid, r),
      deleted: rec.deleted,
      coming,
      made,
      by: creator
        ? (readers.opt(readers.str)(
            ws.entity('profile', creator.author)?.fields.name
          ) ?? 'A member')
        : null,
      before: chain.slice(1).map(c => ({
        id: wire.hex(c),
        start:
          readers.opt(readers.str)(ws.entity('rule', c)?.fields.start) ?? null,
      })),
      may:
        !rec.deleted &&
        rules.may(
          ws.state,
          this.userHex,
          entryType(readers.str(r.kind)),
          'create'
        ),
      today,
    };
  }

  // What's waiting for a yes (5a), for the top of the Log: oldest first, with what it would post.
  async waitingDues(hex: string) {
    const ws = await this.open(hex);
    // Each rule's latest entry, found in one pass, not a sort per due (review C.4.14).
    const latest = new Map<string, wire.Fields>();
    for (const e of ws.liveEntries()) {
      if (!(e.fields.rule instanceof Uint8Array)) continue;
      const k = wire.hex(e.fields.rule);
      if (
        !latest.has(k) ||
        readers.str(latest.get(k)!.date) < readers.str(e.fields.date)
      )
        latest.set(k, e.fields);
    }
    return ws
      .entities('due')
      .filter(d => !d.fields.skipped)
      .flatMap(({id, fields: d}) => {
        const r = ws.entity('rule', readers.bytes(d.rule));
        const due = readers.str(d.rule_due);
        if (
          !r ||
          r.deleted ||
          ws.existing(
            entryType(readers.str(r.fields.kind)),
            f.occurrenceId(readers.bytes(d.rule), due, 'entry')
          ).exists
        )
          return [];
        if (
          r.fields.kind === 'emi' &&
          ws
            .context()
            .emiFor(readers.bytes(wire.fields(r.fields.entry).loan), due)
        )
          return [];
        const last = latest.get(wire.hex(readers.bytes(d.rule)));
        return [
          {
            id: wire.hex(id),
            due,
            rule: this.ruleSummary(ws, readers.bytes(d.rule), r.fields),
            entry: idsOut({
              ...this.ruleEntry(r.fields, due),
              ...(last?.amount !== undefined ? {amount: last.amount} : {}),
            }),
            may: rules.may(
              ws.state,
              this.userHex,
              entryType(readers.str(r.fields.kind)),
              'create'
            ),
          },
        ];
      })
      .toSorted((a, b) => readers.str(a.due).localeCompare(readers.str(b.due)));
  }

  // --- reminders (build.md, Step 4, PR 4) ---------------------------------------------------------------------------
  // Your own devices write your own reminders, sealed to yourself (1a), 60 days ahead (2b), on every sync; they say no
  // words, so the device that opens one writes them from its copy, as things stand then (3a).

  // Your time and the kinds you've turned off, kept on your personal workspace's record (4a), the same on every device.
  async reminderPrefs(): Promise<{at: string; off: string[]}> {
    const ps = this.personalHex();
    const w = ps ? (await this.open(ps)).record() : undefined;
    return {
      at: readers.opt(readers.str)(w?.remind_at) ?? REMIND_AT,
      off: readers.listOf(w?.remind_off ?? [], readers.str),
    };
  }

  async setReminderPrefs(p: {at?: string; off?: string[]}): Promise<void> {
    const ps = this.personalHex();
    if (!ps) throw new Error('no personal workspace');
    const ws = await this.open(ps);
    const fields: wire.Fields = {
      ...(p.at ? {remind_at: p.at} : {}),
      ...(p.off ? {remind_off: p.off} : {}),
    };
    await this.write(
      ps,
      'workspace',
      ws.id,
      ws.existing('workspace', ws.id).exists ? 'update' : 'create',
      fields
    );
  }

  // What reminders you should get from this workspace in the next 60 days: what waits for a yes on its day; the day
  // before each entry that posts by itself; an EMI no rule pays, 3 days before and on the day (6a: in Home, earners).
  private wantedReminders(
    ws: Workspace,
    prefs: {at: string; off: string[]; exportRemind?: wire.Fields[]},
    now = Date.now()
  ): Array<{id: string; sendAt: number; data: ReminderData}> {
    const today = localDay(new Date(now));
    const horizon = localDay(new Date(now + QUEUE_DAYS * 86_400_000));
    const home = ws.state.kind === 'household';
    const out: Array<{id: string; sendAt: number; data: ReminderData}> = [];
    const add = (
      kind: string,
      entity: Bytes,
      due: string,
      day: string,
      when: string
    ) => {
      if (prefs.off.includes(kind) || due < today) return;
      const at = localTime(day, prefs.at);
      const id = uuid(
        sodium.crypto_generichash(
          16,
          wire.concat(
            ws.id,
            entity,
            new TextEncoder().encode(`${kind}:${due}:${when}`)
          ),
          null
        )
      );
      out.push({
        id,
        sendAt: Math.max(at, now),
        data: {kind, ref: wire.hex(entity), due, when},
      }); // past its time: at once (7b)
    };
    const creators = ws.creators('rule');
    for (const {id, fields: r} of ws.entities('rule')) {
      if (
        home &&
        (wire.hex(creators.get(wire.hex(id))?.author ?? new Uint8Array()) !==
          this.userHex ||
          !rules.isMember(ws.state, this.userHex))
      )
        continue; // 18a
      for (const d of this.ruleDates(ws, id, r, today, horizon)) {
        if (d.state === 'made' || d.state === 'skipped') continue;
        if (r.ask === true) add('waiting', id, d.due, d.day, 'day');
        else add('day_before', id, d.due, prevDay(d.day), 'before');
      }
    }
    if (!home || rules.isEarner(ws.state, this.userHex)) {
      const paidByRule = ws
        .entities('rule')
        .filter(r => r.fields.kind === 'emi'); // an ended rule still pays before its end (review A.26)
      for (const {id, fields: a} of ws.entities('account')) {
        if (
          !LOAN_TYPES.includes(readers.str(a.type)) ||
          a.closed === true ||
          !(Array.isArray(a.terms) && a.terms.length)
        )
          continue;
        const ctx = ws.context();
        for (const row of plan(readLoan(a))) {
          if (
            row.date < today ||
            row.date > horizon ||
            ctx.emiFor(id, row.date)
          )
            continue;
          if (
            paidByRule.some(
              r =>
                wire.equal(
                  readers.bytes(wire.fields(r.fields.entry).loan),
                  id
                ) &&
                row.date >= readers.str(r.fields.start) &&
                (!r.fields.ends || row.date < readers.str(r.fields.ends))
            )
          )
            continue;
          add('emi', id, row.date, addDays(row.date, -3), 'before');
          add('emi', id, row.date, row.date, 'day');
        }
      }
    }
    // The month's export (12a, 8a): on each month's first day at your time, to its earners (you, in your personal one),
    // unless it's off for this workspace or done; a snooze sends it at its time instead, until the next month comes.
    const mine = wire
      .fieldsList(prefs.exportRemind ?? [])
      .find(x => wire.equal(readers.bytes(x.workspace), ws.id));
    if (
      this.exportReminded(
        ws,
        mine?.off === true || prefs.off.includes('export')
      )
    ) {
      const day = monthDays(ws.record());
      const done = (start: string) => exportedSince(ws, start);
      const cur = monthStart(today, day);
      const until = readers.opt(readers.num)(mine?.until);
      if (
        until &&
        until > now &&
        localDay(new Date(until)) < nextStart(cur, day) &&
        !done(cur)
      ) {
        const id = uuid(
          sodium.crypto_generichash(
            16,
            wire.concat(
              ws.id,
              new TextEncoder().encode(`export:${cur}:${until}`)
            ),
            null
          )
        );
        out.push({
          id,
          sendAt: until,
          data: {
            kind: 'export',
            ref: wire.hex(ws.id),
            due: cur,
            when: `snooze:${until}`,
          },
        });
      }
      for (let s = nextStart(cur, day); s <= horizon; s = nextStart(s, day))
        if (!done(s)) add('export', ws.id, s, s, 'day');
    }
    // A card's statement, until paid, 3 days before and on its due day: in Home, to whoever may pay it (5b).
    if (!home || rules.may(ws.state, this.userHex, 'transfer', 'create')) {
      const live = ws.liveEntries();
      for (const {id, fields: a} of ws.entities('account')) {
        if (
          a.type !== 'card' ||
          a.statement_day === undefined ||
          a.closed === true
        )
          continue;
        const c = this.cardStatus(ws, id, a, live, today);
        if (!c.left || c.due > horizon) continue;
        add('card', id, c.due, addDays(c.due, -3), 'before');
        add('card', id, c.due, c.due, 'day');
      }
    }
    return out;
  }

  // On every sync: new or moved reminders sent, ones no longer due withdrawn; any whose time has come go into
  // Notifications too (8a). Failures here never hold up the sync.
  private async topUpReminders(ws: Workspace): Promise<void> {
    if (!this.online) return;
    const me = this.me();
    const cert = [...ws.state.devices.values()]
      .filter(d => d.userId === this.userHex && !d.revoked)
      .at(-1);
    if (!cert) return;
    const now = Date.now();
    const ps = this.personalHex();
    const exportRemind = wire.fieldsList(
      ps ? ((await this.open(ps)).record()?.export_remind ?? []) : [],
      'export_remind'
    );
    const wanted = this.wantedReminders(
      ws,
      {...(await this.reminderPrefs()), exportRemind},
      now
    );
    const had = new Map(
      this.db
        .selectObjects(
          'select id, send_at, data from reminders_sent where workspace_id = ?',
          [ws.id]
        )
        .map(r => [readers.str(r.id), r])
    );
    const fresh = wanted.filter(
      w =>
        had.get(w.id)?.send_at !== w.sendAt &&
        !(had.has(w.id) && readers.num(had.get(w.id)!.send_at) <= now)
    );
    const keep = new Set(wanted.map(w => w.id));
    const stale = [...had.values()]
      .filter(r => !keep.has(readers.str(r.id)) && readers.num(r.send_at) > now)
      .map(r => readers.str(r.id));
    try {
      if (stale.length) {
        await this.post('reminders/withdraw', {ids: stale});
        this.db.exec({
          sql: `delete from reminders_sent where id in (${stale.map(() => '?').join(',')})`,
          bind: stale,
        }); // only once withdrawn: a failure retries next sync (review A.22)
      }
      for (let i = 0; i < fresh.length; i += 100) {
        const batch = fresh.slice(i, i + 100);
        const reminders = batch.map(w => {
          const what = {
            workspace: ws.id,
            type: 'remind',
            action: `${w.data.kind}:${w.data.due}:${w.data.when}`,
            entity: wire.fromHex(w.data.ref),
          };
          const sealed = f.sealAlert(
            what,
            me.userId,
            me.userId,
            w.sendAt,
            me.identitySk,
            cert.notifyPk
          );
          return {
            id: w.id,
            workspace_id: uuid(ws.id),
            recipient: uuid(me.userId),
            sealed: wire.b64e(sealed),
            send_at: w.sendAt,
          };
        });
        await this.post('reminders', {reminders});
        this.db.exec('begin');
        for (const w of batch)
          this.db.exec({
            sql: 'insert or replace into reminders_sent (id, workspace_id, send_at, data) values (?, ?, ?, ?)',
            bind: [w.id, ws.id, w.sendAt, JSON.stringify(w.data)],
          });
        this.db.exec('commit');
      }
    } catch (e) {
      if (!(e instanceof ApiError) || e.endsSession) throw e;
    }
    for (const r of this.db.selectObjects(
      'select id, send_at, data from reminders_sent where workspace_id = ? and send_at <= ?',
      [ws.id, now]
    )) {
      this.notify(
        `reminder:${readers.str(r.id)}`,
        'reminder',
        ws.id,
        readers.num(r.send_at),
        readReminderData(JSON.parse(readers.str(r.data)))
      );
    }
    this.db.exec({
      sql: 'delete from reminders_sent where workspace_id = ? and send_at < ?',
      bind: [ws.id, now - 7 * 86_400_000],
    }); // long done
  }

  // A reminder's words, from this device's copy as it is now (3a): "Rent ₹42,000.00 posts tomorrow", "Electricity is
  // waiting for your yes", "Car loan's EMI of ₹15,000.00 is due in 3 days", or that it's already recorded.
  private reminderText(
    ws: Workspace,
    d: ReminderData,
    today = localDay()
  ): {text: string; path: string} {
    const rel = (day: string) => {
      const n = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000);
      return n === 0
        ? 'today'
        : n === 1
          ? 'tomorrow'
          : n > 1
            ? `in ${n} days`
            : `on ${day}`;
    };
    const id = wire.fromHex(d.ref);
    if (d.kind === 'card') {
      // "Credit card is due in 3 days: ₹23,450.00, minimum ₹1,200.00" (11a), or that it's paid
      const a = ws.entity('account', id);
      const name = readers.opt(readers.str)(a?.fields.name) ?? 'A card';
      if (!a || a.deleted || a.fields.statement_day === undefined)
        return {text: `${name}: no longer has a due date`, path: '/books'};
      // Kept until anything changes: Notifications asks again for each reminder row (review C.4.8).
      const k = `${ws.hex}|${d.ref}|${today}|${ws.version}`;
      if (this.cardKept?.k !== k)
        this.cardKept = {
          k,
          c: this.cardStatus(ws, id, a.fields, this.liveOnce(ws), today),
        };
      const c = this.cardKept.c;
      const money = (n: number) =>
        formatAmount(
          n,
          readers.str(a.fields.currency),
          readers.num(a.fields.minor)
        );
      if (c.due !== d.due)
        return {text: `${name} was due ${d.due}`, path: `/books/${d.ref}`}; // a later statement since
      if (!c.left) return {text: `${name}: paid`, path: `/books/${d.ref}`};
      return {
        text: `${name} is due ${rel(d.due)}: ${money(c.left)}${c.minimum ? `, minimum ${money(c.minimum)}` : ''}`,
        path: `/books/${d.ref}`,
      };
    }
    if (d.kind === 'export') {
      // "Export Home: January started. Last export 1 Dec" (12a), or that it's done
      const name = readers.opt(readers.str)(ws.record()?.name) ?? 'your data';
      const xs = ws
        .entities('export')
        .map(x => readers.str(x.fields.day))
        .toSorted();
      if (exportedSince(ws, d.due))
        return {
          text: `${name === 'your data' ? 'Your data' : name}: exported this month`,
          path: '/settings/backups',
        };
      const month = new Date(`${d.due}T12:00:00`).toLocaleDateString('en-GB', {
        month: 'long',
      });
      return {
        text: `Export ${name}: ${month} started${xs.length ? `. Last export ${new Date(`${xs.at(-1)}T12:00:00`).toLocaleDateString('en-GB', {day: 'numeric', month: 'short'})}` : ''}`,
        path: '/settings/export',
      };
    }
    if (d.kind === 'emi') {
      const a = ws.entity('account', id)?.fields;
      const name = readers.opt(readers.str)(a?.name) ?? 'A loan';
      if (!a || ws.context().emiFor(id, d.due))
        return {
          text: `${name}'s EMI due ${d.due}: already recorded`,
          path: `/books/${d.ref}`,
        };
      const row = plan(readLoan(a)).find(x => x.date === d.due);
      const amount = row
        ? ` of ${formatAmount(row.emi, readers.str(a.currency), readers.num(a.minor))}`
        : '';
      return {
        text: `${name}'s EMI${amount} is due ${rel(d.due)}`,
        path: `/books/${d.ref}`,
      };
    }
    const rec = ws.entity('rule', id);
    const s = rec ? this.ruleSummary(ws, id, rec.fields) : null;
    const name = s
      ? readers.str(s.note ?? s.head ?? s.account ?? 'A repeating entry')
      : 'A repeating entry';
    const path = d.kind === 'waiting' ? '/' : `/repeating/${d.ref}`;
    if (!rec || rec.deleted)
      return {text: `${name}: no longer repeats`, path: '/repeating'};
    const day = this.ruleDates(ws, id, rec.fields, d.due, d.due).find(
      x => x.due === d.due
    );
    if (!day) return {text: `${name}: no longer due ${d.due}`, path};
    if (day.state === 'made') return {text: `${name}: already recorded`, path};
    if (day.state === 'skipped')
      return {text: `${name}: skipped this time`, path};
    if (d.kind === 'waiting')
      return {text: `${name} is waiting for your yes`, path};
    const e = this.ruleEntry(rec.fields, d.due);
    const amount =
      typeof e.amount === 'number' && s?.currency
        ? ` ${formatAmount(e.amount, readers.str(s.currency), readers.num(s.minor))}`
        : '';
    return {text: `${name}${amount} posts ${rel(day.day)}`, path};
  }

  // The reminders this device has sent for a workspace, soonest first (for Settings and tests).
  async upcomingReminders(hex: string) {
    const ws = await this.open(hex);
    return this.db
      .selectObjects(
        'select id, send_at, data from reminders_sent where workspace_id = ? order by send_at',
        [ws.id]
      )
      .map(r => {
        const d = readReminderData(JSON.parse(readers.str(r.data)));
        return {
          id: readers.str(r.id, 'id'),
          sendAt: readers.num(r.send_at, 'send_at'),
          ...d,
          ...this.reminderText(ws, d),
        };
      });
  }

  // --- import (build.md, PR 7) --------------------------------------------------------------------------------------
  // The file is read by the screens on the device; here are what the check needs, and saving, resuming and undoing.

  // For Import and the check: the accounts it can go into, each with how its bank's files are read; entries already
  // recorded (for duplicates and pairs: signed by account, waiting if an imported spend or income nobody has changed);
  // the budget heads; each note's last head; and what this member may record.
  async importView(hex: string) {
    const ws = await this.open(hex);
    const columns = new Map(
      ws
        .entities('columns')
        .map(c => [
          wire.hex(readers.bytes(c.fields.account)),
          merged({id: wire.hex(c.id)}, idsOut(c.fields)),
        ])
    );
    const accounts = ws
      .entities('account')
      .filter(
        a =>
          !a.fields.closed && !LOAN_TYPES.includes(readers.str(a.fields.type))
      )
      .map(a => ({
        id: wire.hex(a.id),
        name: readers.str(a.fields.name, 'name'),
        type: readers.str(a.fields.type, 'type'),
        currency: readers.str(a.fields.currency, 'currency'),
        minor: readers.num(a.fields.minor, 'minor'),
        opened: readers.str(a.fields.opened, 'opened'),
        columns: columns.get(wire.hex(a.id)) ?? null,
      }));
    const own = new Set(accounts.map(a => a.id));
    const known: Array<{
      id: string;
      type: string;
      account: string;
      amount: number;
      date: string;
      waiting: boolean;
    }> = [];
    const noteHeads: Record<string, string> = {};
    for (const e of ws
      .liveEntries()
      .toSorted((a, b) =>
        readers.str(a.fields.date).localeCompare(readers.str(b.fields.date))
      )) {
      if (e.type === 'spend' && e.fields.head && e.fields.note)
        noteHeads[readers.str(e.fields.note).trim().toLowerCase()] = wire.hex(
          readers.bytes(e.fields.head)
        );
      const waiting =
        (e.type === 'spend' || e.type === 'income') &&
        e.fields.import !== undefined &&
        !ws.lastChangeAfter(e.type, e.id, 0);
      for (const [a, n] of effects(e.type, e.fields))
        if (own.has(wire.hex(a)))
          known.push({
            id: wire.hex(e.id),
            type: e.type,
            account: wire.hex(a),
            amount: n,
            date: readers.str(e.fields.date, 'date'),
            waiting,
          });
    }
    const heads = ws
      .entities('head')
      .filter(h => h.fields.kind !== HOME_KIND)
      .map(h => ({
        id: wire.hex(h.id),
        name: readers.str(h.fields.name, 'name'),
        currency: readers.str(h.fields.currency, 'currency'),
        kind: readers.str(h.fields.kind, 'kind'),
      }));
    const may = (t: string, a = 'create') =>
      rules.may(ws.state, this.userHex, t, a);
    return {
      accounts,
      known,
      heads,
      noteHeads,
      me: this.userHex,
      main: readers.opt(readers.str)(ws.record()?.currency) ?? null,
      monthDay: readers.opt(readers.num)(ws.record()?.month_day) ?? null,
      may: {
        import: may('import'),
        spend: may('spend'),
        refund: may('refund'),
        income: may('income'),
        transfer: may('transfer'),
        columns: may('columns'),
        joinSpend: may('spend', 'delete'),
        joinIncome: may('income', 'delete'),
        undo: may('import', 'update'),
      },
    };
  }

  // How an account's bank files are read (4a): made the first time, changed whole after.
  async saveColumns(
    hex: string,
    accountId: string,
    c: {
      amounts: string;
      names: Record<string, string>;
      date_format: string;
      decimal?: string;
    }
  ): Promise<void> {
    this.needOnline();
    const ws = await this.open(hex);
    const had = ws.context().columnsFor(wire.fromHex(accountId));
    const fields = {
      amounts: c.amounts,
      names: c.names,
      date_format: c.date_format,
      ...(c.decimal ? {decimal: c.decimal} : {}),
    }; // decimal kept (review A.1)
    if (had) await this.write(hex, 'columns', had, 'update', fields);
    else
      await this.write(hex, 'columns', f.newId(), 'create', {
        account: wire.fromHex(accountId),
        ...fields,
      });
  }

  // Save an import (2a): its record, then its entries, 500 at a time. joins: a row that's the other half of an entry
  // already recorded (11a): the transfer replaces it. Done: all sent; otherwise Resume carries on (12a).
  async saveImport(
    hex: string,
    importPlan: {
      accounts: string[];
      entries: Array<{type: string; fields: wire.Fields}>;
      joins: Array<{known: string; knownType: string; fields: wire.Fields}>;
    }
  ): Promise<{id: string; done: boolean}> {
    this.needOnline();
    const ws = await this.ws(hex);
    const id = f.newId();
    const rows = importPlan.entries.length + importPlan.joins.length;
    // Each transfer is checked before anything is saved: a refused one would leave a joined entry deleted with nothing in its
    // place (review A.3). Checked without its import, which isn't written yet; the rest of its checks are the same.
    for (const t of [
      ...importPlan.entries.filter(e => e.type === 'transfer'),
      ...importPlan.joins,
    ]) {
      const check = (x: wire.Fields) =>
        contentProblem(
          ws.hex,
          'transfer',
          wire.hex(f.newId()),
          'create',
          x,
          {exists: false, deleted: false, fields: undefined},
          RULES_VERSION,
          ws.context()
        );
      // An import's transfer needs no main-currency amount (version 24), so one that only lacks it passes.
      const problem =
        check(idsIn(t.fields)) && check({...idsIn(t.fields), amount_main: 1});
      if (problem)
        throw new Error(
          `The transfer on ${readers.str(t.fields.date)} can't be saved (${problem}): save its rows apart instead`
        );
    }
    this.toOutbox(ws, 'import', id, 'create', {
      accounts: importPlan.accounts.map(wire.fromHex),
      rows,
    });
    const changes: Array<[string, Bytes, string, wire.Fields]> = [
      ...importPlan.entries.map((e): [string, Bytes, string, wire.Fields] => [
        entryType(e.type),
        f.newId(),
        'create',
        {...idsIn(e.fields), import: id},
      ]),
      ...importPlan.joins.flatMap(
        (j): Array<[string, Bytes, string, wire.Fields]> => {
          const t = f.newId();
          // The known entry goes only once its transfer is in: `join` names it, and leaves before sending.
          return [
            ['transfer', t, 'create', {...idsIn(j.fields), import: id}],
            [
              entryType(j.knownType),
              wire.fromHex(j.known),
              'delete',
              {join: t},
            ],
          ];
        }
      ),
    ];
    this.enqueue(ws, id, changes);
    return {id: wire.hex(id), done: await this.drain(hex)};
  }

  private enqueue(
    ws: Workspace,
    importId: Bytes,
    changes: Array<[string, Bytes, string, wire.Fields]>
  ): void {
    this.db.exec('begin');
    try {
      // After any rows already waiting under this import (an undo while it's still saving), so none collides (review A.17).
      const from = Number(
        this.db.selectValue(
          'select coalesce(max(n) + 1, 0) from import_queue where workspace_id = ? and import_id = ?',
          [ws.id, importId]
        )
      );
      changes.forEach(([type, entity, action, fields], n) =>
        this.db.exec({
          sql: 'insert into import_queue (workspace_id, import_id, n, entity_type, entity_id, action, payload) values (?, ?, ?, ?, ?, ?, ?)',
          bind: [
            ws.id,
            importId,
            from + n,
            type,
            entity,
            action,
            wire.encode(fields),
          ],
        })
      );
      this.db.exec('commit');
    } catch (e) {
      this.db.exec('rollback');
      throw e;
    }
  }

  // Send what's queued, SEND_MAX at a time, each batch leaving the queue as it enters the outbox. A change no longer valid
  // (its budget head deleted meanwhile, say) is dropped. True once the queue is empty and the outbox sent. Also the page's
  // Resume (12a), for a stopped import or undo: tried even while marked offline, as a drop may have passed.
  async drain(hex: string): Promise<boolean> {
    const ws = await this.ws(hex);
    let stalled = 0;
    for (;;) {
      const batch = this.db.selectObjects(
        'select * from import_queue where workspace_id = ? order by import_id, n limit ?',
        [ws.id, SEND_MAX]
      );
      let waiting = 0;
      if (batch.length) {
        this.db.exec('begin');
        try {
          for (const r of batch) {
            const fields = wire.decode(readers.bytes(r.payload));
            const join = readers.opt(readers.bytes)(fields.join);
            delete fields.join;
            try {
              // A joined entry goes only once its transfer is in the log; one refused leaves it be (review A.16).
              const logged = join
                ? ws.db.selectValue(
                    "select deleted from entities where entity_type = 'transfer' and entity_id = ?",
                    [join]
                  )
                : 0;
              if (
                logged === undefined &&
                ws
                  .unsent()
                  .some(
                    u =>
                      u.entity_type === 'transfer' &&
                      wire.equal(u.entity_id, join!)
                  )
              ) {
                waiting += 1;
                continue;
              }
              if (logged === 0)
                this.toOutbox(
                  ws,
                  readers.str(r.entity_type),
                  readers.bytes(r.entity_id),
                  readers.str(r.action),
                  fields
                );
            } catch (e) {
              if (!(e instanceof Refused)) throw e;
            }
            this.db.exec({
              sql: 'delete from import_queue where workspace_id = ? and import_id = ? and n = ?',
              bind: [ws.id, readers.bytes(r.import_id), readers.num(r.n)],
            });
          }
          this.db.exec('commit');
        } catch (e) {
          this.db.exec('rollback');
          ws.forgetUnsent(); // the batch's rows left the outbox with it
          throw e;
        }
        this.emit({type: 'workspace', id: hex});
      }
      try {
        await this.sync(hex);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'offline') return false;
        throw e;
      }
      if (!batch.length)
        return !this.db.selectValue(
          'select 1 from outbox where workspace_id = ? limit 1',
          [ws.id]
        );
      stalled = waiting === batch.length ? stalled + 1 : 0;
      if (stalled > 1) return false; // its transfers didn't go: Resume tries again
    }
  }

  // Imports: each with its accounts' names, how many rows it saved, how many of its entries the log holds, how many are
  // still to send from this device, and how many undoing it deleted.
  async imports(hex: string) {
    const ws = await this.open(hex);
    const [saved, unsent] = [
      new Map<string, number>(),
      new Map<string, number>(),
    ];
    for (const e of ws.liveEntries()) {
      if (e.fields.import === undefined) continue;
      const k = wire.hex(readers.bytes(e.fields.import));
      const m = e.pending ? unsent : saved; // as entity() says, without a query each
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    const queued = new Map(
      this.db
        .selectObjects(
          'select import_id, count(*) as n from import_queue where workspace_id = ? group by import_id',
          [ws.id]
        )
        .map(r => [wire.hex(readers.bytes(r.import_id)), readers.num(r.n)])
    );
    return ws.entities('import').map(i => {
      const k = wire.hex(i.id);
      const made = ws.creator('import', i.id);
      return {
        id: k,
        accounts: readers
          .listOf(i.fields.accounts, readers.bytes)
          .map(a => this.accountName(ws, a)),
        rows: readers.num(i.fields.rows, 'rows'),
        saved: saved.get(k) ?? 0,
        queued: queued.get(k) ?? 0,
        unsent: unsent.get(k) ?? 0,
        undone: readers.opt(readers.num)(i.fields.undone, 'undone') ?? null,
        by: made ? wire.hex(made.author) : null,
        at: made?.at ?? null,
      };
    });
  }

  // What undoing an import would do (15a): its entries nobody has changed since go; those changed stay, and so does a
  // transfer it joined with an entry recorded before (one side outside its accounts), since that entry is gone.
  async undoView(hex: string, importId: string) {
    const ws = await this.open(hex);
    const imp = ws.entity('import', wire.fromHex(importId));
    if (!imp) throw new Error('no such import');
    const importAccounts = new Set(
      readers.listOf(imp.fields.accounts, readers.bytes).map(wire.hex)
    );
    const gone: string[] = [];
    const stay = [];
    for (const e of ws.liveEntries()) {
      if (
        e.fields.import === undefined ||
        wire.hex(readers.bytes(e.fields.import)) !== importId
      )
        continue;
      const changed = ws.lastChangeAfter(e.type, e.id, 0);
      const joined =
        e.type === 'transfer' &&
        effects(e.type, e.fields).some(
          ([a]) => !importAccounts.has(wire.hex(a))
        );
      if (changed || joined || ws.entity(e.type, e.id)?.pending) {
        const a = ws.entity('account', effects(e.type, e.fields)[0][0])?.fields;
        stay.push(
          merged(this.entryJson(ws, e.type, e.id), {
            currency: readers.opt(readers.str)(a?.currency, 'currency'),
            minor: readers.opt(readers.num)(a?.minor, 'minor'),
            why: joined && !changed ? 'joined' : 'changed',
            changedBy: changed ? wire.hex(changed.author) : null,
          })
        );
      } else gone.push(`${e.type}:${wire.hex(e.id)}`);
    }
    const names = await this.nameMap(
      hex,
      ws,
      new Set(stay.flatMap(r => (r.changedBy ? [r.changedBy] : [])))
    );
    return {
      gone,
      stay: stay.map(r =>
        merged(r, {
          changedByName: (r.changedBy && names[r.changedBy]?.name) ?? null,
        })
      ),
    };
  }

  // Undo an import (15a, earners): delete what nobody has changed since, 500 at a time, then say how many went.
  async undoImport(
    hex: string,
    importId: string
  ): Promise<{undone: number; done: boolean}> {
    this.needOnline();
    const ws = await this.ws(hex);
    if (!rules.may(ws.state, this.userHex, 'import', 'update'))
      throw new Refused("your role doesn't allow this", 'not_allowed');
    const {gone} = await this.undoView(hex, importId);
    const id = wire.fromHex(importId);
    this.enqueue(ws, id, [
      ...gone.map((k): [string, Bytes, string, wire.Fields] => [
        k.split(':')[0],
        wire.fromHex(k.split(':')[1]),
        'delete',
        {},
      ]),
      ['import', id, 'update', {undone: gone.length}],
    ]);
    return {undone: gone.length, done: await this.drain(hex)};
  }

  // Imported spends still without a budget head (14a), newest first, and recent heads to give them.
  // A spend on a closed head dated from its month on needs one too (3a, PR 2).
  async headless(hex: string, today = localDay()) {
    const ws = await this.open(hex);
    const day = monthDays(ws.record());
    const closed = new Map(
      [...this.allMonths(ws, today)]
        .filter(([, x]) => x.stop?.how === 'close' && !x.stop.open)
        .map(([h, x]) => [
          h,
          {
            at: readers.str(x.stop!.from),
            first: monthStart(readers.str(x.fields.from), day),
          },
        ])
    );
    const countsIn = this.countsIn(ws, await this.budget(hex, today), day);
    const late = (e: {fields: wire.Fields}) => {
      // a head that took over may itself have closed since (review A.11)
      const c = e.fields.head
        ? closed.get(
            countsIn(
              wire.hex(readers.bytes(e.fields.head)),
              readers.str(e.fields.date)
            )
          )
        : undefined;
      return !!c && flowMonth(readers.str(e.fields.date), c.first, day) >= c.at;
    };
    const rows = ws
      .entities('spend')
      .filter(e => e.fields.head === undefined || late(e))
      .map(e => {
        const a = ws.entity('account', readers.bytes(e.fields.account))?.fields;
        return merged(this.entryJson(ws, 'spend', e.id), {
          currency: readers.opt(readers.str)(a?.currency, 'currency'),
          minor: readers.opt(readers.num)(a?.minor, 'minor'),
        });
      })
      .toSorted(byDateDesc);
    const recent: string[] = [];
    for (const e of ws
      .entities('spend')
      .toSorted((a, b) =>
        readers.str(b.fields.date).localeCompare(readers.str(a.fields.date))
      )) {
      const h = readers.opt(readers.bytes)(e.fields.head);
      if (
        h &&
        !recent.includes(wire.hex(h)) &&
        ws.entity('head', h) &&
        !ws.entity('head', h)!.deleted
      )
        recent.push(wire.hex(h));
      if (recent.length === 6) break;
    }
    return {rows, recent};
  }

  // One budget head for several imported spends, sent together (review C.4.7). Spends work offline.
  async giveHead(hex: string, ids: string[], head: string): Promise<void> {
    for (const id of ids)
      await this.write(
        hex,
        'spend',
        wire.fromHex(id),
        'update',
        {head: wire.fromHex(head)},
        false
      );
    await this.sync(hex).catch(e => {
      if (!(e instanceof ApiError && e.code === 'offline')) throw e;
    });
  }

  // Groups, heads, moves, the month's day and Home's ratio need a connection. Ids come and go as hex.

  async addGroup(hex: string, name: string, colour: string): Promise<string> {
    this.needOnline();
    const id = f.newId();
    await this.write(hex, 'group', id, 'create', {name, colour});
    return wire.hex(id);
  }

  editGroup(
    hex: string,
    id: string,
    changes: {name?: string; colour?: string}
  ): Promise<void> {
    this.needOnline();
    return this.write(hex, 'group', wire.fromHex(id), 'update', changes);
  }

  deleteGroup(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'group', wire.fromHex(id), 'delete', {});
  }

  // h: name, group, currency, kind, then amount; every; or target and by; shares as [{member, part}] to override Home's ratio.
  async addHead(hex: string, h: wire.Fields): Promise<string> {
    this.needOnline();
    const id = f.newId();
    await this.write(hex, 'head', id, 'create', {
      ...headIn(h),
      minor: minorUnits(readers.str(h.currency)),
    });
    return wire.hex(id);
  }

  // A new kind clears what no longer applies: a field can't be removed, only set to none.
  editHead(hex: string, id: string, changes: wire.Fields): Promise<void> {
    this.needOnline();
    const none: wire.Fields = changes.kind !== undefined ? PLAN_NONE : {};
    return this.write(
      hex,
      'head',
      wire.fromHex(id),
      'update',
      headIn({...none, ...changes})
    );
  }

  deleteHead(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'head', wire.fromHex(id), 'delete', {});
  }

  // --- debts between members (build.md, Step 4, part 2) ---------------------------------------------------------

  // Paid for someone: d has paid_by (a member), parts [{member, amount}], currency, date and note. One debt per part,
  // sharing a batch (1a); the payer's own part is left out (7a). Needs a connection, as every new thing but spends does.
  async addDebt(
    hex: string,
    d: {
      paid_by: string;
      parts: Array<{member: string; amount: number}>;
      currency: string;
      date: string;
      note?: string;
    }
  ): Promise<string[]> {
    this.needOnline();
    const ws = await this.ws(hex);
    const parts = d.parts.filter(x => x.member !== d.paid_by && x.amount > 0);
    if (!parts.length)
      throw new Refused(
        'pick who it was for, other than whoever paid',
        'missing_field'
      );
    const batch = f.newId();
    const ids = parts.map(() => f.newId());
    const each = parts.map((x): wire.Fields => ({
      paid_by: wire.fromHex(d.paid_by),
      paid_for: wire.fromHex(x.member),
      amount: x.amount,
      currency: d.currency,
      minor: minorUnits(d.currency),
      date: d.date,
      ...(d.note ? {note: d.note} : {}),
      ...(parts.length > 1 ? {batch} : {}),
      recorded_by: this.account!.user_id,
    }));
    each.forEach((x, i) => this.toOutbox(ws, 'debt', ids[i], 'create', x));
    this.emit({type: 'workspace', id: hex});
    await this.sync(hex).catch(e => {
      if (!(e instanceof ApiError && e.code === 'offline')) throw e;
    });
    return ids.map(wire.hex);
  }

  // A debt's amount, date or note (5a); its people stay.
  editDebt(hex: string, id: string, changes: wire.Fields): Promise<void> {
    this.needOnline();
    return this.write(hex, 'debt', wire.fromHex(id), 'update', changes);
  }

  deleteDebt(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'debt', wire.fromHex(id), 'delete', {});
  }

  // Settle up: s has paid_by, paid_to, amount, currency, date, note, and from and to (account ids) for a transfer. The
  // transfer goes first, then the settling naming it (2a); if the settling is refused, the transfer is taken back.
  async settleUp(
    hex: string,
    s: {
      paid_by: string;
      paid_to: string;
      amount: number;
      currency: string;
      date: string;
      note?: string;
      from?: string;
      to?: string;
    }
  ): Promise<string> {
    this.needOnline();
    const id = f.newId();
    const fields: wire.Fields = {
      paid_by: wire.fromHex(s.paid_by),
      paid_to: wire.fromHex(s.paid_to),
      amount: s.amount,
      currency: s.currency,
      minor: minorUnits(s.currency),
      date: s.date,
      ...(s.note ? {note: s.note} : {}),
      recorded_by: this.account!.user_id,
    };
    if (s.from) {
      const t = await this.addEntry(hex, 'transfer', {
        from: s.from,
        to: readers.str(s.to, 'to'),
        amount: s.amount,
        date: s.date,
        ...(s.note ? {note: s.note} : {}),
      });
      try {
        await this.write(hex, 'settle', id, 'create', {
          ...fields,
          transfer: wire.fromHex(t),
        });
      } catch (e) {
        await this.deleteEntry(hex, 'transfer', t).catch(() => {});
        throw e;
      }
    } else await this.write(hex, 'settle', id, 'create', fields);
    return wire.hex(id);
  }

  deleteSettle(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'settle', wire.fromHex(id), 'delete', {});
  }

  // Between members (9a): each pair and currency netted, oldest first (3a), with each debt and settling, who's named,
  // and whether everyone's square. Names as members signed them, kept once they've left (7a).
  async debts(hex: string) {
    const ws = await this.open(hex);
    const made = new Map(['debt', 'settle'].map(t => [t, ws.creators(t)])); // one query per type, not per record (review C.4.14)
    const at = (type: string, id: Bytes) =>
      made.get(type)!.get(wire.hex(id))?.seq ?? Number.MAX_SAFE_INTEGER; // unsent: last
    const rec = (type: string) =>
      ws.entities(type).map(e =>
        merged(idsOut(e.fields), {
          id: wire.hex(e.id),
          seq: at(type, e.id),
          paid_by: wire.hex(readers.bytes(e.fields.paid_by, 'paid_by')),
          amount: readers.num(e.fields.amount, 'amount'),
          currency: readers.str(e.fields.currency, 'currency'),
          date: readers.str(e.fields.date, 'date'),
        })
      );
    const debts = rec('debt').map(x =>
      merged(x, {paid_for: readers.str(x.paid_for, 'paid_for')})
    );
    const settles = rec('settle').map(x =>
      merged(x, {paid_to: readers.str(x.paid_to, 'paid_to')})
    );
    const pairs = netDebts(debts, settles);
    const people = new Set(pairs.flatMap(p => [p.a, p.b]));
    for (const [id, m] of ws.state.members) if (m.active) people.add(id);
    const names = await this.nameMap(hex, ws, people);
    const members = [...ws.state.members]
      .filter(([, m]) => m.active)
      .map(([id]) => id);
    return {
      pairs: pairs.map(p => ({
        ...p,
        minor: minorUnits(p.currency),
        left: undefined,
        debts: p.debts.map(d => ({
          ...d,
          left: p.left.get(d.id) ?? 0,
          settled: !p.left.get(d.id),
        })),
        settles: p.settles,
      })),
      allSquare: allSquare(pairs),
      names,
      members,
      me: this.userHex,
    };
  }

  // --- history and restoring (build.md, Step 4, part 1) -----------------------------------------------------------

  // A record's changes, oldest first: who, when, and each field it changed, from and to. Names (accounts, budget heads,
  // groups, people) as they were at that change; amounts in their own currency. deleted: whether it's deleted now.
  async history(hex: string, type: string, id: string) {
    const ws = await this.open(hex);
    if (
      ![
        ...ENTRY_TYPES,
        'head',
        'group',
        'account',
        ...DEBT_TYPES,
        'rule',
      ].includes(type)
    )
      throw new Error('no history for that');
    const eid = wire.fromHex(id);
    const all = ws.applied(type, eid);
    const names = await this.nameMap(
      hex,
      ws,
      new Set(all.map(c => wire.hex(c.author)))
    );
    const main = readers.opt(readers.str)(ws.record()?.currency);
    const changes = [];
    let was: wire.Fields = {};
    for (const c of all) {
      const now = {...was, ...c.fields};
      const named = (k: string, v: wire.Value | undefined): string | null =>
        v === undefined
          ? null
          : this.historyValue(ws, type, k, v, now, c.seq, main);
      const fields =
        c.action === 'update' || c.action === 'restore'
          ? Object.keys(c.fields)
              .filter(
                k =>
                  !HISTORY_SKIP.includes(k) && !wire.same(was[k], c.fields[k])
              )
              .map(k => ({
                field: k,
                from: named(k, was[k]),
                to: named(k, c.fields[k]),
              }))
          : [];
      const summary =
        c.action === 'create'
          ? Object.keys(now)
              .filter(k => !HISTORY_SKIP.includes(k))
              .map(k => ({field: k, to: named(k, now[k])}))
          : [];
      const by = wire.hex(c.author);
      changes.push({
        seq: c.seq,
        action: c.action,
        by,
        byName: names[by]?.name ?? null,
        byIsUsername: names[by]?.username ?? false,
        at: c.at,
        fields: c.action === 'create' ? summary : fields,
      });
      was = now;
    }
    // What a restore brings back: its fields as last changed, named as they're called today (2b's note).
    const today = Object.keys(was)
      .filter(k => !HISTORY_SKIP.includes(k))
      .map(k => ({
        field: k,
        to: this.historyValue(
          ws,
          type,
          k,
          was[k],
          was,
          Number.MAX_SAFE_INTEGER,
          main
        ),
      }));
    return {deleted: !!ws.entity(type, eid)?.deleted, changes, now: today};
  }

  // One value in a history, in words: an ID as the name it had at seq, an amount in its currency, a date as it's stored.
  private historyValue(
    ws: Workspace,
    type: string,
    k: string,
    v: wire.Value,
    rec: wire.Fields,
    seq: number,
    main?: string
  ): string {
    const at = (t: string, x: wire.Value) =>
      x instanceof Uint8Array
        ? (readers.opt(readers.str)(ws.fieldsAt(t, x, seq).fields.name) ?? null)
        : null;
    if (v instanceof Uint8Array) {
      if (['account', 'from', 'to', 'loan'].includes(k) && type !== 'head')
        return at('account', v) ?? this.accountName(ws, v) ?? 'an account';
      if (k === 'head') return at('head', v) ?? 'a budget head';
      if (k === 'group') return at('group', v) ?? 'a group';
      if (k === 'whose' || DEBT_PEOPLE.includes(k))
        return (
          at('profile', v) ??
          readers.opt(readers.str)(ws.entity('profile', v)?.fields.name) ??
          'a member'
        );
      return '';
    }
    if (typeof v === 'number' && HISTORY_AMOUNTS.includes(k)) {
      const cur =
        k === 'amount_main'
          ? main
          : k === 'amount_head'
            ? readers.opt(readers.str)(
                ws.entity('head', readers.bytes(rec.head))?.fields.currency
              )
            : k === 'amount_to'
              ? this.accountCurrency(ws, readers.bytes(rec.to))
              : type === 'head' ||
                  type === 'account' ||
                  DEBT_TYPES.includes(type)
                ? readers.str(rec.currency)
                : this.accountCurrency(
                    ws,
                    readers.bytes(rec.account ?? rec.from ?? rec.loan)
                  );
      return cur ? formatAmount(v, cur, minorUnits(cur)) : String(v);
    }
    if (typeof v === 'boolean') return v ? 'yes' : 'no';
    if (typeof v === 'string' || typeof v === 'number') return String(v);
    return ''; // a list (shares, choices, terms): said as changed, without values
  }

  // A deleted record back as it was (version 15), checked as if it were new. A budget head whose group was deleted too
  // brings the group back first, and starts again empty from next month. Whoever may add it may restore it, online.
  async restore(
    hex: string,
    type: string,
    id: string,
    today = localDay()
  ): Promise<void> {
    this.needOnline();
    if (!RESTORABLE.includes(type))
      throw new Refused(
        "that change isn't valid (not_restorable)",
        'not_restorable'
      );
    const eid = wire.fromHex(id);
    if (type === 'head') {
      const ws = await this.open(hex);
      const group = readers.opt(readers.bytes)(
        ws.entity('head', eid)?.fields.group
      );
      if (group && ws.entity('group', group)?.deleted)
        await this.write(hex, 'group', group, 'restore', {});
      const day = monthDays(ws.record());
      await this.write(hex, type, eid, 'restore', {
        from: nextStart(monthStart(today, day), day),
      });
      return;
    }
    await this.write(hex, type, eid, 'restore', {});
  }

  // m: from and to (heads, or left out for "Not yet given to a budget head"), amount, date, note. Never changed: deleted and made again.
  async addMove(hex: string, m: wire.Fields): Promise<string> {
    this.needOnline();
    const id = f.newId();
    await this.write(hex, 'move', id, 'create', idsIn(m));
    return wire.hex(id);
  }

  deleteMove(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'move', wire.fromHex(id), 'delete', {});
  }

  // Money a long-term head already had in an account (6b): head, account, amount. Never changed: deleted and added again (12a).
  async addHeld(hex: string, x: wire.Fields): Promise<string> {
    this.needOnline();
    const id = f.newId();
    await this.write(hex, 'held', id, 'create', idsIn(x));
    return wire.hex(id);
  }

  deleteHeld(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'held', wire.fromHex(id), 'delete', {});
  }

  // A target's answer when it's reached or its month passed short: c is {month, choice, target?, by?}. It goes into next
  // month's draft (18b; 1a in the checklist), started for it if there's none, and counts from that month once it's made
  // live; the month it was asked gets nothing (1b, round 2). Works offline. Returns the draft's id.
  async answerTarget(
    hex: string,
    headId: string,
    c: wire.Fields,
    today = localDay()
  ): Promise<string> {
    const ws = await this.open(hex);
    const b = await this.budget(hex, today);
    const h = b.heads.find(x => x.id === headId);
    const w = h?.months.find(m => m.start === c.month && m.state === 'waiting');
    if (
      !h ||
      !w ||
      (this.draftAnswers(ws).get(headId)?.month ?? '') > readers.str(c.month)
    )
      throw new Error('someone had already answered that by then'); // here, or on another device first
    const {month: _m, ...answer} = c;
    const draft = await this.draftFor(
      hex,
      ws,
      today,
      clip(
        `${h.name} ${w.ask === 'short' ? 'fell short' : 'reached its target'}`,
        NAME_MAX
      )
    );
    await this.planHead(hex, draft, headId, {answer});
    return draft;
  }

  // Next month's draft, the newest not yet live, or a new one with this reason.
  private async draftFor(
    hex: string,
    ws: Workspace,
    today: string,
    reason: string
  ): Promise<string> {
    const day = monthDays(ws.record());
    const next = nextStart(monthStart(today, day), day);
    const have = ws
      .entities('draft')
      .filter(d => !d.fields.live && d.fields.month === next)
      .map(d => ({
        id: wire.hex(d.id),
        at: ws.creator('draft', d.id)?.at ?? Infinity,
      }))
      .toSorted((x, y) => x.at - y.at)
      .at(-1);
    return have?.id ?? this.startDraft(hex, next, reason, today);
  }

  // Set once, with a confirm on the screen. A personal workspace may have no record of its own yet.
  async setMonthDay(hex: string, day: number): Promise<void> {
    this.needOnline();
    const ws = await this.open(hex);
    await this.write(
      hex,
      'workspace',
      ws.id,
      ws.existing('workspace', ws.id).exists ? 'update' : 'create',
      {month_day: day}
    );
  }

  // --- the month's day (step 5, part 4; version 23) ----------------------------------------------------------------

  // A new day from a month that hasn't started (16a; 1a in PR 4): a day of the month, or the last working day. The month
  // before runs short or long to meet it. A change already planned from that month or later gives way to this one. A live
  // budget model whose month would no longer start on its day is refused: its month would move.
  async setDay(
    hex: string,
    from: string,
    set: {day?: number; rule?: 'last_working'},
    today = localDay()
  ): Promise<void> {
    this.needOnline();
    const ws = await this.open(hex);
    const w = ws.record() ?? {};
    if (w.month_day === undefined) throw new Error("Set the month's day first");
    const now = monthDays(w);
    if (namedStart(from, now) <= today)
      throw new Error('That month has already started. Pick a later one.');
    const days = [
      ...readers.listOf(w.days ?? [], readDaySet).filter(x => x.from < from),
      {from, ...(set.rule ? {rule: set.rule} : {day: set.day!})},
    ];
    const sched = monthDays({...w, days});
    const next: Schedule =
      typeof sched === 'number' ? {base: sched, days: [], early: []} : sched; // days were given: a schedule
    if (namedStart(from, next) <= today)
      throw new Error(
        'With that day, the month would already have started. Pick a later one.'
      );
    if (scheduleProblem(next))
      throw new Error(
        'The month before would have no days. Pick a later month.'
      );
    for (const m of this.modelsIn(ws)) {
      const ym = monthName(m.from, now);
      const word = new Date(
        +ym.slice(0, 4),
        +ym.slice(5, 7) - 1,
        1
      ).toLocaleDateString('en-GB', {month: 'long', year: 'numeric'});
      if (monthStart(m.from, next) !== m.from)
        throw new Error(
          `${m.reason} is live from ${word}: its month would move. Change the day from a month after it.`
        );
    }
    await this.write(hex, 'workspace', ws.id, 'update', {days});
  }

  // Starting next month early (16a): up to 7 days before it starts, for that month only. Its money is given then.
  async startEarly(hex: string, today = localDay()): Promise<void> {
    this.needOnline();
    const ws = await this.open(hex);
    const w = ws.record() ?? {};
    const day = monthDays(w);
    const next = monthName(nextStart(monthStart(today, day), day), day);
    const planned = plannedStart(next, day);
    if (Math.round((Date.parse(planned) - Date.parse(today)) / 864e5) > 7)
      throw new Error('Up to 7 days early only');
    const early = [
      ...readers.listOf(w.early ?? [], readEarly),
      {month: next, on: today},
    ];
    await this.write(hex, 'workspace', ws.id, 'update', {early});
  }

  // Undoing an early start (4b, PR 4): on the day it was started, if nothing's been spent since.
  async undoEarly(hex: string, today = localDay()): Promise<void> {
    this.needOnline();
    const ws = await this.open(hex);
    const w = ws.record() ?? {};
    const list = readers.listOf(w.early ?? [], readEarly);
    const e = list.find(x => x.on === today);
    if (!e) throw new Error('Only on the day it was started');
    if (
      ws
        .liveEntries()
        .some(x => x.type === 'spend' && readers.str(x.fields.date) >= today)
    )
      throw new Error("Something's been spent from it already");
    await this.write(hex, 'workspace', ws.id, 'update', {
      early: list.filter(x => x !== e),
    });
  }

  // The month's day as the Budget's menu shows it: the setting now and any change planned, whether next month can start
  // early (and when it would have), and an early start that can be undone today.
  private dayView(ws: Workspace, today: string) {
    const w = ws.record() ?? {};
    const day = monthDays(w);
    const start = monthStart(today, day);
    const name = monthName(start, day);
    const s = typeof day === 'number' ? null : day;
    const setting = (ym: string) =>
      s
        ? settingAt(ym, s) === 'last_working'
          ? {rule: 'last_working'}
          : {day: settingAt(ym, s)}
        : {day};
    const next = monthName(nextStart(start, day), day);
    const planned = plannedStart(next, day);
    const away = Math.round((Date.parse(planned) - Date.parse(today)) / 864e5);
    const undo = s?.early.find(x => x.on === today && x.month === name);
    return {
      now: setting(name),
      planned: (s?.days ?? [])
        .filter(x => x.from > name)
        .map(x => ({...x, name: x.from})),
      early: away >= 1 && away <= 7 && !undo ? {name: next, planned} : null,
      undo: undo
        ? {
            name: undo.month,
            spent: ws
              .liveEntries()
              .some(
                x => x.type === 'spend' && readers.str(x.fields.date) >= today
              ),
          }
        : null,
    };
  }

  // Stickers (PR 8; version 13): the user's switch, on their personal workspace's record, so it reaches all their devices (1a).
  async stickersOn(): Promise<boolean> {
    const ps = this.personalHex();
    return !ps || (await this.open(ps)).record()?.stickers !== false;
  }

  async setStickers(on: boolean): Promise<void> {
    const ps = this.personalHex();
    if (!ps) throw new Error('no personal workspace');
    const ws = await this.open(ps);
    await this.write(
      ps,
      'workspace',
      ws.id,
      ws.existing('workspace', ws.id).exists ? 'update' : 'create',
      {stickers: on}
    ); // none until a main currency
  }

  // Each screen's stickers, worked out from what's recorded (2a): none when switched off. Each shows until its month ends.
  async stickers(
    hex: string,
    today = localDay()
  ): Promise<{
    on: boolean;
    heads: Record<string, Sticker>;
    loans: Record<string, string>;
    fresh?: boolean;
    firstEntry?: string | null;
    onTrack?: boolean;
    backedUp?: boolean;
  }> {
    if (!(await this.stickersOn())) return {on: false, heads: {}, loans: {}};
    const ws = await this.open(hex);
    const b = await this.budget(hex, today);
    const start =
      readers.opt(readers.str)(b.month?.start) ?? monthStart(today, 1);
    const heads: Record<string, Sticker> = {};
    for (const h of b.heads) {
      const sh = stickerHead(h);
      const s = cameInUnder(sh, today) ?? milestone(sh, today);
      if (s) heads[h.id] = s;
    }
    // A workspace's first spend, the earliest still recorded; unsent, it's the newest (8a, 8b).
    const live = ws.liveEntries();
    const made = ws.creators('spend');
    const spends = live
      .filter(e => e.type === 'spend')
      .map(e => ({e, c: made.get(wire.hex(e.id))}))
      .toSorted((x, y) => (x.c?.seq ?? Infinity) - (y.c?.seq ?? Infinity));
    const first = spends[0];
    const firstOn = first
      ? first.c
        ? localDay(new Date(first.c.at))
        : today
      : null;
    const loans: Record<string, string> = {};
    const loanIds = new Set(
      ws
        .entities('account')
        .filter(a => LOAN_TYPES.includes(readers.str(a.fields.type)))
        .map(a => wire.hex(a.id))
    );
    const byLoan = new Map<string, Array<{date: string; n: number}>>(); // one pass over the entries, not one per loan (review C.3.4)
    for (const e of live) {
      for (const [x, n] of effects(e.type, e.fields)) {
        const k = wire.hex(x);
        if (loanIds.has(k))
          byLoan.set(k, [
            ...(byLoan.get(k) ?? []),
            {date: readers.str(e.fields.date), n},
          ]);
      }
    }
    for (const {id, fields: a} of ws.entities('account')) {
      if (!loanIds.has(wire.hex(id))) continue;
      const sign = owes(readers.str(a.type), a.owed === true) ? -1 : 1;
      const changes = (byLoan.get(wire.hex(id)) ?? []).map(c => ({
        date: c.date,
        n: sign * c.n,
      }));
      const on = paidOffOn(sign * readers.num(a.opening), changes);
      if (on && on >= start && on <= today) loans[wire.hex(id)] = on;
    }
    return {
      on: true,
      heads,
      loans,
      fresh: b.month?.n === 1,
      firstEntry: first && firstOn! >= start ? wire.hex(first.e.id) : null,
      onTrack: onTrack(
        b.heads.map(stickerHead),
        today,
        b.month ?? dayOf(today, 1)
      ),
      // An export of the whole workspace this month, after its reminder on the month's first day (design.md; 10b).
      backedUp: exportedSince(ws, start, today),
    };
  }

  // Expected income, set once (build.md, Income): an amount in the main currency each month, from a month's first day.
  async setExpected(hex: string, from: string, amount: number): Promise<void> {
    this.needOnline();
    const ws = await this.open(hex);
    await this.write(hex, 'workspace', ws.id, 'update', {
      expected: [{from, amount}],
    });
  }

  // Which account holds each ended month's leftover: answers as [{month, account}]. Works offline, like a target's answer;
  // of two answers for one month, the first to arrive counts.
  async answerLeftovers(
    hex: string,
    answers: Array<{month: string; account: string}>,
    today = localDay()
  ): Promise<void> {
    const waiting = new Set(
      ((await this.budget(hex, today)).income?.waiting ?? []).map(m => m.start)
    );
    if (answers.some(a => !waiting.has(a.month)))
      throw new Error('someone had already answered that by then');
    for (const a of answers)
      await this.write(hex, 'leftover', f.newId(), 'create', {
        month: a.month,
        account: wire.fromHex(a.account),
      });
  }

  // Home's ratio from a day (today, on the screen): shares as [{member, part}] over every member, parts adding up to 10,000.
  async setRatio(
    hex: string,
    from: string,
    shares: wire.Fields[]
  ): Promise<void> {
    this.needOnline();
    const ws = await this.open(hex);
    const ratio = wire.fieldsList(ws.record()?.ratio ?? []);
    await this.write(hex, 'workspace', ws.id, 'update', {
      ratio: [...ratio, {from, shares: sharesIn(shares)}],
    });
  }

  // After someone joins or leaves (answers 6c, 11): Home's ratio from the next month, if it's asked, then each budget head
  // with its own shares, into next month's draft (18b), started for it if there's none. heads: [{id, shares}], shares as
  // setRatio's. Returns the draft's id.
  async setShares(
    hex: string,
    shares: wire.Fields[] | null,
    heads: Array<{id: string; shares: wire.Fields[]}>,
    reason = 'Members changed',
    today = localDay()
  ): Promise<string> {
    const ws = await this.open(hex);
    const draft = await this.draftFor(hex, ws, today, clip(reason, NAME_MAX));
    if (shares) await this.editDraft(hex, draft, {ratio: shares}, today);
    for (const h of heads)
      await this.planHead(hex, draft, h.id, {shares: h.shares});
    return draft;
  }

  // --- budget models and drafts (step 5, part 1; version 20) ------------------------------------------------------

  // Each from its month's first day as it is now: a month started early takes its model with it (16a, PR 4).
  private modelsIn(ws: Workspace): Model[] {
    const day = monthDays(ws.record());
    const list = modelsOf(
      ws.entities('model').map(e => ({id: wire.hex(e.id), fields: e.fields}))
    );
    return typeof day === 'number'
      ? list
      : list.map(m => ({...m, from: monthStart(m.from, day)}));
  }

  // The workspace's record, and its budget heads, as the models leave them (models.ts).
  private wsFields(ws: Workspace, models = this.modelsIn(ws)): wire.Fields {
    return workspaceWithModels(ws.record() ?? {}, models);
  }

  private modelHeads(
    ws: Workspace,
    models = this.modelsIn(ws)
  ): Array<{id: Bytes; fields: wire.Fields; conflict: boolean}> {
    return ws.entities('head').map(e => ({
      ...e,
      fields: headWithModels(e.fields, wire.hex(e.id), models),
    }));
  }

  // A draft's budget heads it plans, by head id.
  private draftHeads(ws: Workspace, draft: string): Map<string, wire.Fields> {
    const out = new Map<string, wire.Fields>();
    for (const e of ws.entities('draft_head'))
      if (wire.hex(readers.bytes(e.fields.draft)) === draft)
        out.set(wire.hex(readers.bytes(e.fields.head)), e.fields);
    return out;
  }

  // The model a draft's month reads now, when it isn't the one the draft was planned from: it has fallen behind (13a).
  private behind(models: Model[], d: wire.Fields): Model | null {
    if (d.live) return null;
    const m = modelAt(models, readers.str(d.month));
    return m && m.id !== (d.base ? wire.hex(readers.bytes(d.base)) : null)
      ? m
      : null;
  }

  // Each budget head's target answer given in a draft, by head: the draft, its month and reason (1a in the checklist).
  private draftAnswers(
    ws: Workspace
  ): Map<string, {draft: string; month: string; reason: string}> {
    const out = new Map<
      string,
      {draft: string; month: string; reason: string}
    >();
    for (const e of ws.entities('draft_head')) {
      const answer = e.fields.answer;
      if (!(wire.isFields(answer) && answer.choice)) continue;
      const d = ws.entity('draft', readers.bytes(e.fields.draft));
      if (!d || d.deleted) continue;
      out.set(wire.hex(readers.bytes(e.fields.head)), {
        draft: wire.hex(readers.bytes(e.fields.draft)),
        month: readers.str(d.fields.month),
        reason: readers.str(d.fields.reason),
      });
    }
    return out;
  }

  // Drafts: those not live first, by month, then those made live, newest first (3a).
  async drafts(hex: string, today = localDay()) {
    const ws = await this.open(hex);
    const models = this.modelsIn(ws);
    const day = monthDays(ws.record());
    const rows = ws.entities('draft').map(({id, fields: d}) => {
      const made = ws.creator('draft', id);
      const live = d.live
        ? models.find(m => m.id === wire.hex(readers.bytes(d.live)))
        : undefined;
      const liveMade = live ? ws.creator('model', wire.fromHex(live.id)) : null;
      return {
        id: wire.hex(id),
        month: readers.str(d.month, 'month'),
        name: monthName(readers.str(d.month), day),
        reason: readers.str(d.reason, 'reason'),
        by: made ? wire.hex(made.author) : this.userHex,
        at: made?.at ?? null,
        changes: live
          ? live.changed.length
          : this.draftChanges(ws, wire.hex(id), d, models).length,
        live: live
          ? {
              by: liveMade ? wire.hex(liveMade.author) : this.userHex,
              at: liveMade?.at ?? null,
            }
          : null,
        behind: !!this.behind(models, d),
      };
    });
    rows.sort(
      (a, b) =>
        +!!a.live - +!!b.live ||
        (a.live
          ? (b.live!.at ?? Infinity) - (a.live.at ?? Infinity)
          : a.month.localeCompare(b.month) ||
            (a.at ?? Infinity) - (b.at ?? Infinity))
    );
    const next = nextStart(monthStart(today, day), day);
    const names = await this.nameMap(
      hex,
      ws,
      new Set(
        rows.flatMap(r => [r.by, r.live?.by].filter((x): x is string => !!x))
      )
    );
    return {drafts: rows, next, nextName: monthName(next, day), names};
  }

  // What a draft changes from what's live for its month: heads by id, then "expected" and "ratio". The draft's page
  // counts with the same rules (review A.2).
  private draftChanges(
    ws: Workspace,
    id: string,
    d: wire.Fields,
    models: Model[]
  ): string[] {
    const month = readers.str(d.month);
    const day = monthDays(ws.record());
    const out: string[] = [];
    for (const [h, p] of this.draftHeads(ws, id)) {
      const head = ws.entity('head', wire.fromHex(h));
      if (
        !head ||
        head.deleted ||
        monthStart(readers.str(head.fields.from), day) > month
      )
        continue;
      const live = planAt(head.fields, h, models, month);
      if (headChanged(live, {...live, ...planOnly(p)}, p, null)) out.push(h);
    }
    const w = this.wsFields(ws, models);
    const now = draftTotals(w, month, day, null);
    const drafted = {
      expected: d.expected || now.expected,
      ratio: Array.isArray(d.ratio) && d.ratio.length ? d.ratio : now.ratio,
    };
    if (!!drafted.expected && drafted.expected !== now.expected)
      out.push('expected');
    if (!wire.same(drafted.ratio, now.ratio)) out.push('ratio');
    return out;
  }

  // A draft as its screen shows it (round 2): every budget head by group, what's live for its month beside what the draft
  // plans, and the check: what heads get each month, against expected income. against: another draft to compare with (12a).
  // A draft made live compares with the budget as it was before it.
  async draft(
    hex: string,
    id: string,
    against: string | null = null,
    today = localDay()
  ) {
    const ws = await this.open(hex);
    const all = this.modelsIn(ws);
    const d = ws.entity('draft', wire.fromHex(id));
    if (!d || d.deleted) throw new Error("That draft isn't here any more");
    const liveModel = d.fields.live
      ? all.find(m => m.id === wire.hex(readers.bytes(d.fields.live)))
      : undefined;
    const models = liveModel ? all.slice(0, all.indexOf(liveModel)) : all;
    const w = this.wsFields(ws, models);
    const day = monthDays(w);
    const month = readers.str(d.fields.month);
    const main = readers.opt(readers.str)(w.currency) ?? null;
    const b = await this.budget(hex, today);
    const mine = this.draftHeads(ws, id);
    const other = against ? ws.entity('draft', wire.fromHex(against)) : null;
    const theirs = other ? this.draftHeads(ws, against!) : null;
    const saved = new Map(
      b.heads.map(h => [
        h.id,
        h.month
          ? (h.refill ? h.month.left : h.month.put) -
            (h.refill ? 0 : h.month.given)
          : 0,
      ])
    );
    const perMonth = (h: wire.Fields, p: wire.Fields, hid: string): number => {
      if (h.kind === 'target')
        return p.target
          ? targetMonth(
              readers.num(p.target),
              (readers.opt(readers.str)(p.by) || '').slice(0, 7),
              saved.get(hid) ?? 0,
              month,
              day
            )
          : 0;
      return (
        fixedMonth(
          readers.str(h.kind),
          readers.opt(readers.num)(p.amount) ?? 0,
          (readers.opt(readers.num)(p.every) ||
            readers.opt(readers.num)(h.every)) ??
            1
        ) ?? 0
      );
    };
    const asMain = (h: wire.Fields, p: wire.Fields, n: number) =>
      h.currency === main ? n : headInMain({...h, ...p}, n);
    const total = {live: 0, draft: 0};
    let changes = 0;
    const plansOut = (p: wire.Fields) =>
      p.shares ? merged(p, {shares: sharesOut(wire.fieldsList(p.shares))}) : p;
    const groups = ws
      .entities('group')
      .map(({id: gid, fields: g}) => {
        const heads = ws
          .entities('head')
          .filter(
            e =>
              wire.equal(readers.bytes(e.fields.group), gid) &&
              e.fields.kind !== HOME_KIND
          )
          .map(({id: eid, fields: h}) => {
            const hid = wire.hex(eid);
            const bh = b.heads.find(x => x.id === hid);
            const st = bh?.stop;
            const liveStop = liveModel?.heads[hid]?.stop;
            if (
              st &&
              !st.open &&
              (st.from < month ||
                (st.from === month &&
                  !(wire.isFields(liveStop) && liveStop.how)))
            )
              return null; // stopped already
            if (monthStart(readers.str(h.from), day) > month) return null; // added for a later month
            const live = planAt(h, hid, models, month);
            const was = theirs
              ? {...live, ...planOnly(theirs.get(hid) ?? {})}
              : live;
            const headDraft = liveModel
              ? {...live, ...planOnly(liveModel.heads[hid] ?? {})}
              : {...live, ...planOnly(mine.get(hid) ?? {})};
            const own = liveModel
              ? (liveModel.heads[hid] ?? {})
              : (mine.get(hid) ?? {});
            const answer =
              wire.isFields(own.answer) && own.answer.choice
                ? own.answer
                : null;
            const stop = stopOf(own); // version 21
            const wasStop = stopOf(theirs?.get(hid) ?? {});
            const changed = headChanged(was, headDraft, own, wasStop);
            if (changed) changes++;
            const pay = (p: wire.Fields, s: wire.Fields | null) =>
              s || p.paused ? 0 : perMonth(h, p, hid);
            const [a, n] = [pay(was, wasStop), pay(headDraft, stop)];
            total.live += asMain(h, was, a);
            total.draft += asMain(h, headDraft, n);
            return {
              id: hid,
              name: readers.str(h.name, 'name'),
              kind: readers.str(h.kind, 'kind'),
              currency: readers.str(h.currency, 'currency'),
              minor: readers.num(h.minor, 'minor'),
              refill: h.refill === true,
              own: Array.isArray(h.shares) && h.shares.length > 0,
              live: plansOut(was),
              draft: plansOut(headDraft),
              perMonth: {live: a, draft: n},
              changed,
              note: readers.opt(readers.str)(own.note) || null,
              answer,
              stop: stop
                ? {
                    how: stop.how,
                    into: wire.fieldsList(stop.into ?? []).map(x => ({
                      head: wire.hex(readers.bytes(x.head)),
                      part: readers.num(x.part, 'part'),
                      name:
                        readers.opt(readers.str)(
                          ws.entity('head', readers.bytes(x.head))?.fields.name
                        ) ?? null,
                    })),
                  }
                : null,
              added:
                monthStart(readers.str(h.from), day) === month &&
                readers.str(h.from) > today,
              balance: bh?.balance ?? 0,
              pausedFrom: this.pausedFrom(models, hid, month, day),
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);
        return {
          id: wire.hex(gid),
          name: readers.str(g.name, 'name'),
          colour: readers.opt(readers.str)(g.colour, 'colour'),
          heads,
        };
      })
      .filter(g => g.heads.length);
    // Your share of each household, as given this month: the same in both (Home heads aren't planned here).
    for (const h of b.heads)
      if (h.kind === HOME_KIND && h.currency === main)
        [total.live, total.draft] = [
          total.live + (h.month?.given ?? 0),
          total.draft + (h.month?.given ?? 0),
        ];
    const was = draftTotals(w, month, day, other?.fields ?? null);
    const drafted = liveModel
      ? {
          expected: liveModel.expected || was.expected,
          ratio: liveModel.ratio?.length ? liveModel.ratio : was.ratio,
        }
      : {
          expected: d.fields.expected || was.expected,
          ratio:
            Array.isArray(d.fields.ratio) && d.fields.ratio.length
              ? d.fields.ratio
              : was.ratio,
        };
    const expectedChanged =
      !!drafted.expected && drafted.expected !== was.expected;
    const ratioChanged = !wire.same(drafted.ratio, was.ratio);
    changes += +expectedChanged + +ratioChanged;
    const behind = this.behind(all, d.fields);
    const made = ws.creator('draft', wire.fromHex(id));
    const liveMade = liveModel
      ? ws.creator('model', wire.fromHex(liveModel.id))
      : null;
    const later = all
      .filter(m => m.from > month && m !== liveModel)
      .map(m => ({
        from: m.from,
        name: monthName(m.from, day),
        reason: m.reason,
      }));
    const household = ws.state.kind === 'household';
    const names = await this.nameMap(
      hex,
      ws,
      new Set([
        made ? wire.hex(made.author) : this.userHex,
        ...(liveMade ? [wire.hex(liveMade.author)] : []),
        ...[...ws.state.members].filter(([, m]) => m.active).map(([u]) => u),
      ])
    );
    return {
      id,
      month,
      name: monthName(month, day),
      prev: monthName(monthStart(prevDay(month), day), day),
      reason: readers.str(d.fields.reason, 'reason'),
      by: made ? wire.hex(made.author) : this.userHex,
      live: liveModel
        ? {
            by: liveMade ? wire.hex(liveMade.author) : this.userHex,
            at: liveMade?.at ?? null,
          }
        : null,
      started: monthStart(today, day) >= month,
      // Its day no longer starts a month, since the day changed (6b, PR 4): it moves before it's made live.
      moved:
        !liveModel && monthStart(month, day) !== month
          ? {
              name: monthName(month, day),
              to: namedStart(monthName(month, day), day),
            }
          : null,
      behind: behind
        ? {
            id: behind.id,
            reason: behind.reason,
            name: monthName(behind.from, day),
          }
        : null,
      later,
      against: other
        ? {
            id: against,
            reason: readers.str(other.fields.reason, 'reason'),
            name: monthName(readers.str(other.fields.month), day),
          }
        : null,
      currency: main,
      minor: main ? minorUnits(main) : 2,
      groups,
      changes,
      household,
      names,
      members: [...ws.state.members]
        .filter(([, m]) => m.active)
        .map(([u]) => u),
      check: {
        heads: total,
        expected: household
          ? null
          : {
              live: was.expected ?? null,
              draft: drafted.expected ?? null,
              changed: expectedChanged,
            },
        ratio: household
          ? {
              live: was.ratio ? sharesOut(wire.fieldsList(was.ratio)) : null,
              draft: drafted.ratio
                ? sharesOut(wire.fieldsList(drafted.ratio))
                : null,
              changed: ratioChanged,
            }
          : null,
      },
    };
  }

  // A new draft for a month that hasn't started (13a), as a copy of what's live then: it holds only what it changes.
  async startDraft(
    hex: string,
    month: string,
    reason: string,
    today = localDay()
  ): Promise<string> {
    const ws = await this.open(hex);
    const models = this.modelsIn(ws);
    const day = monthDays(ws.record());
    if (month <= monthStart(today, day))
      throw new Error('That month has already started. Plan a later month.');
    const id = f.newId();
    const base = modelAt(models, month);
    await this.write(hex, 'draft', id, 'create', {
      month,
      reason,
      ...(base ? {base: wire.fromHex(base.id)} : {}),
    });
    return wire.hex(id);
  }

  // A draft's reason or month; expected income (0: as live) or Home's ratio ([]: as live), as [{member, part}].
  async editDraft(
    hex: string,
    id: string,
    x: {
      reason?: string;
      month?: string;
      expected?: number;
      ratio?: wire.Fields[];
    },
    today = localDay()
  ): Promise<void> {
    const ws = await this.open(hex);
    const d = ws.entity('draft', wire.fromHex(id))?.fields;
    if (!d || d.live) throw new Error("That draft can't be changed now");
    const day = monthDays(ws.record());
    const sent: wire.Fields = {};
    if (x.reason !== undefined) sent.reason = x.reason;
    if (x.month !== undefined) {
      if (x.month <= monthStart(today, day))
        throw new Error('That month has already started. Pick a later month.');
      sent.month = x.month;
    }
    if (x.expected !== undefined) sent.expected = x.expected;
    if (x.ratio !== undefined) sent.ratio = sharesIn(x.ratio);
    if (Object.keys(sent).length)
      await this.write(hex, 'draft', wire.fromHex(id), 'update', sent);
  }

  // What a draft plans for a budget head: {amount?, every?, target?, by?, shares?, amount_main?, note?, answer?}, each
  // replacing what's there. As live again: the live values, with no note and no answer.
  async planHead(
    hex: string,
    draft: string,
    head: string,
    headPlan: wire.Fields
  ): Promise<void> {
    const ws = await this.open(hex);
    const d = ws.entity('draft', wire.fromHex(draft))?.fields;
    if (!d || d.live) throw new Error("That draft can't be changed now");
    const id = f.draftHeadId(wire.fromHex(draft), wire.fromHex(head));
    const stop =
      headPlan.stop === undefined ? undefined : wire.fields(headPlan.stop);
    const sent: wire.Fields = {
      ...headPlan,
      ...(headPlan.shares
        ? {shares: sharesIn(wire.fieldsList(headPlan.shares))}
        : {}),
      ...(stop?.into
        ? {
            stop: {
              how: stop.how,
              into: wire.fieldsList(stop.into).map(x => ({
                head: wire.fromHex(readers.str(x.head)),
                part: x.part,
              })),
            },
          }
        : {}),
    };
    const was = ws.existing('draft_head', id);
    if (was.exists && !was.deleted)
      await this.write(hex, 'draft_head', id, 'update', sent);
    else
      await this.write(hex, 'draft_head', id, 'create', {
        draft: wire.fromHex(draft),
        head: wire.fromHex(head),
        ...sent,
      });
  }

  // Splitting in a draft (6a; 2a in PR 2): the new heads are added now, in its group and currency, each with its amount a
  // month from the draft's month (17a); the head's stop gives each its part of what's left (of SHARES; one: all to it).
  async splitHead(
    hex: string,
    draft: string,
    head: string,
    parts: Array<{name: string; amount: number; part: number}>
  ): Promise<string[]> {
    const ws = await this.open(hex);
    const d = ws.entity('draft', wire.fromHex(draft))?.fields;
    const h = ws.entity('head', wire.fromHex(head))?.fields;
    if (!d || d.live || !h) throw new Error("That draft can't be changed now");
    if (!parts.length || parts.reduce((t, x) => t + x.part, 0) !== SHARES)
      throw new Error('The parts need to add up to 100%');
    const base =
      (readers.opt(readers.num)(h.amount) ||
        readers.opt(readers.num)(h.target)) ??
      0; // a target once monthly keeps amount 0 (review A.7)
    const rate =
      h.amount_main !== undefined && base
        ? readers.num(h.amount_main) / base
        : null;
    const ids: string[] = [];
    for (const x of parts) {
      ids.push(
        await this.addHead(hex, {
          name: x.name,
          group: wire.hex(readers.bytes(h.group)),
          currency: h.currency,
          kind: 'monthly',
          amount: x.amount,
          from: d.month,
          ...(rate !== null ? {amount_main: Math.round(x.amount * rate)} : {}),
          ...(Array.isArray(h.shares) && h.shares.length
            ? {shares: sharesOut(wire.fieldsList(h.shares))}
            : {}),
        })
      );
    }
    await this.planHead(hex, draft, head, {
      stop: {
        how: 'split',
        into: ids
          .map((id, i) => ({head: id, part: parts[i].part}))
          .filter(x => x.part > 0),
      },
    }); // all to one: the rest get none
    return ids;
  }

  // The month a head's current pause began, as the models before `month` have it; null if it isn't paused then.
  private pausedFrom(
    models: Model[],
    hid: string,
    month: string,
    day: Day
  ): string | null {
    let from: string | null = null;
    for (const m of models) {
      if (m.from > month || !m.heads[hid]) continue;
      from = m.heads[hid].paused ? (from ?? m.from) : null;
    }
    return from ? monthName(from, day) : null;
  }

  // A head back to what's live in a draft.
  async unplanHead(hex: string, draft: string, head: string): Promise<void> {
    const ws = await this.open(hex);
    const d = ws.entity('draft', wire.fromHex(draft))?.fields;
    const h = ws.entity('head', wire.fromHex(head))?.fields;
    const was = ws.entity(
      'draft_head',
      f.draftHeadId(wire.fromHex(draft), wire.fromHex(head))
    )?.fields;
    if (!d || !h || !was) return;
    const live = planAt(h, head, this.modelsIn(ws), readers.str(d.month));
    const back: wire.Fields = {
      note: '',
      ...(was.answer ? {answer: {}} : {}),
      ...(was.stop ? {stop: {}} : {}),
    };
    for (const k of PLAN_KEYS)
      if (was[k] !== undefined) back[k] = live[k] ?? PLAN_EMPTY[k];
    if (back.shares) back.shares = sharesOut(wire.fieldsList(back.shares));
    await this.planHead(hex, draft, head, back);
  }

  // After another draft was made live for its month (13a): planned from that one now, its own changes kept.
  async bringUpToDate(hex: string, id: string): Promise<void> {
    const ws = await this.open(hex);
    const d = ws.entity('draft', wire.fromHex(id))?.fields;
    const m = d && this.behind(this.modelsIn(ws), d);
    if (m)
      await this.write(hex, 'draft', wire.fromHex(id), 'update', {
        base: wire.fromHex(m.id),
      });
  }

  // A draft not yet live, and its budget heads (3a).
  async deleteDraft(hex: string, id: string): Promise<void> {
    const ws = await this.open(hex);
    const d = ws.entity('draft', wire.fromHex(id))?.fields;
    if (!d || d.live) throw new Error('A draft made live stays');
    for (const e of ws.entities('draft_head'))
      if (wire.hex(readers.bytes(e.fields.draft)) === id)
        await this.write(hex, 'draft_head', e.id, 'delete', {}, false);
    await this.write(hex, 'draft', wire.fromHex(id), 'delete', {});
  }

  // Making a draft live (2b, 13a): an earner online, for a month that hasn't started, planned from what's live now. Saves
  // the whole budget from its month as a model; the months before keep theirs.
  async makeLive(hex: string, id: string, today = localDay()): Promise<void> {
    this.needOnline();
    const v = await this.draft(hex, id, null, today);
    if (v.live) throw new Error("It's live already");
    if (v.behind)
      throw new Error(
        `${v.behind.reason} was made live after this draft was started. Bring it up to date first.`
      );
    if (v.started)
      throw new Error(
        'Its month has already started. Move this draft to a later month.'
      );
    if (v.moved)
      throw new Error(
        "The month's day has changed since this draft was started. Move it first."
      );
    const ws = await this.open(hex);
    const fields = this.modelFields(v, this.draftHeads(ws, id), true);
    if (!readers.listOf(fields.changed, readers.str).length)
      throw new Error("This draft doesn't change anything yet");
    const base = modelAt(this.modelsIn(ws), v.month);
    const model = f.newId();
    await this.write(
      hex,
      'model',
      model,
      'create',
      {
        ...fields,
        draft: wire.fromHex(id),
        ...(base ? {base: wire.fromHex(base.id)} : {}),
      },
      false
    );
    await this.write(hex, 'draft', wire.fromHex(id), 'update', {live: model});
  }

  // The model a draft's view (draft()) makes: from, reason, heads, changed, and expected income and Home's ratio if it
  // changes them. strict: refuse what can't be made live.
  private modelFields(
    v: Awaited<ReturnType<Engine['draft']>>,
    mine: Map<string, wire.Fields>,
    strict: boolean
  ): wire.Fields {
    const heads: wire.Fields = {};
    const changed: string[] = [];
    for (const g of v.groups) {
      for (const h of g.heads) {
        const p: wire.Fields = {};
        for (const k of PLAN_KEYS)
          if (h.draft[k] !== undefined)
            p[k] =
              k === 'shares'
                ? sharesIn(wire.fieldsList(h.draft.shares))
                : h.draft[k];
        if (h.changed) {
          changed.push(h.id);
          const note = readers.opt(readers.str)(mine.get(h.id)?.note);
          if (note) p.note = note;
          if (h.answer) p.answer = h.answer;
          if (h.stop)
            p.stop = {
              how: h.stop.how,
              ...(h.stop.how === 'close'
                ? {}
                : {
                    into: h.stop.into.map(x => ({
                      head: wire.fromHex(x.head),
                      part: x.part,
                    })),
                  }),
            };
        }
        heads[h.id] = p;
        if (!strict) continue;
        // Closing needs it at zero now (8b; 5, PR 2); a head another stop gives to must go on.
        if (h.stop?.how === 'close' && h.balance !== 0)
          throw new Error(
            `${h.name} has ${formatAmount(Math.abs(h.balance), h.currency, h.minor)} ${h.balance < 0 ? 'over' : 'left'}. Move money first, then close it.`
          );
        for (const x of h.stop?.into ?? []) {
          const to = v.groups
            .flatMap(gg => gg.heads)
            .find(y => y.id === x.head);
          if (!to || to.stop)
            throw new Error(
              `${x.name ?? 'A head'} that ${h.name} goes into is stopping too. Pick another.`
            );
        }
      }
    }
    const c = v.check;
    if (c.expected?.changed) changed.push('expected');
    if (c.ratio?.changed) changed.push('ratio');
    return {
      from: v.month,
      reason: v.reason,
      heads,
      changed,
      ...(c.expected?.draft ? {expected: c.expected.draft} : {}),
      ...(c.ratio?.draft ? {ratio: sharesIn(c.ratio.draft)} : {}),
    };
  }

  // --- analytics (step 6, part 1) -------------------------------------------------------------------------------------

  // The wide view, over and under, and trends, for a range of budget months (round 2: 2b, 7a): each head's months as the
  // Budget works them out, by group, in its own currency and in the main one (7a; 5a, PR 1). A head shows only for the
  // months it existed (6a, PR 1). Nothing is stored.
  // Kept per range until anything changes, as budget() is: the pivot and exports ask for it again (review C.4.3).
  async analytics(
    hex: string,
    range: string | null = null,
    today = localDay()
  ): ReturnType<Engine['workAnalytics']> {
    await this.open(hex);
    const key = `${today}|${range}|${[...this.workspaces].map(([h, w]) => `${h}:${w.version}:${w.appliedSeq}`).join(',')}`;
    const kept = this.analyticsKept.get(hex);
    if (kept?.key === key) return kept.value;
    const value = this.workAnalytics(hex, range, today);
    this.analyticsKept.set(hex, {key, value});
    value.catch(() => this.analyticsKept.delete(hex));
    return value;
  }

  private async workAnalytics(
    hex: string,
    range: string | null,
    today: string
  ) {
    const ws = await this.open(hex);
    const b = await this.budget(hex, today);
    const models = this.modelsIn(ws);
    const w = this.wsFields(ws, models);
    const day = monthDays(w);
    const main = readers.opt(readers.str)(w.currency) ?? null;
    const now = monthName(monthStart(today, day), day);
    const r = resolveRange(range, now);
    const months = monthsIn(r.from, r.to);
    const spentMain = this.spentInMain(ws, b, main, day);
    const heads = b.heads
      .map(h => {
        const byName = new Map(h.months.map(m => [m.name, m]));
        if (!months.some(n => byName.has(n))) return null;
        const fields = headWithModels(
          ws.entity('head', wire.fromHex(h.id))!.fields,
          h.id,
          models
        );
        const home = h.kind === HOME_KIND;
        const cells = months.map((n): Cell | null => {
          const m = byName.get(n);
          if (!m) return null;
          const monthPlan = wire
            .fieldsList(fields.plans ?? [])
            .findLast(x => readers.str(x.from) <= m.start);
          const planned =
            home || h.kind === 'target'
              ? null
              : (fixedMonth(
                  h.kind,
                  readers.opt(readers.num)(monthPlan?.amount) ??
                    readers.num(fields.amount),
                  readers.opt(readers.num)(monthPlan?.every) ||
                    readers.opt(readers.num)(fields.every)
                ) ?? null);
          return {
            given: m.given,
            got: got(m),
            spent: m.spent - m.refunded + (m.handed ?? 0),
            left: m.left,
            carried: m.carried,
            paused: !!m.paused,
            waiting: m.state === 'waiting',
            planned,
          };
        });
        const rate = (n: number): number | null =>
          h.currency === main
            ? n
            : fields.amount_main
              ? headInMain(fields, n)
              : null;
        const mainCells = months.map((n, i): MainCell | null => {
          const m = byName.get(n);
          const c = cells[i];
          if (!m || !c) return null;
          if (h.currency === main)
            return {got: c.got, spent: c.spent, missing: 0};
          if (home) {
            // its share says what it is in the main currency (answer 19b); what you handed over goes at that rate
            const g = m.givenMain ?? null;
            const handed = m.handed
              ? g !== null && m.given
                ? Math.round((m.handed * g) / m.given)
                : null
              : 0;
            const x = spentMain.get(`${h.id}|${n}`) ?? {n: 0, missing: 0};
            return {
              got: g,
              spent: x.n + (handed ?? 0),
              missing: x.missing + (handed === null ? 1 : 0),
            };
          }
          const x = spentMain.get(`${h.id}|${n}`) ?? {n: 0, missing: 0};
          return {got: rate(c.got), spent: x.n, missing: x.missing};
        });
        return {
          id: h.id,
          name: h.name,
          group: h.group,
          kind: h.kind,
          currency: h.currency,
          minor: h.minor,
          colour: h.colour ?? null,
          closed:
            h.stop && !h.stop.open
              ? {name: h.stop.name, how: h.stop.how}
              : null,
          cells,
          main: mainCells,
          rate:
            h.currency === main
              ? 1
              : fields.amount_main
                ? headInMain(fields, 1_000_000) / 1_000_000
                : null, // for what's left, in a pivot
        };
      })
      .filter(h => h !== null);
    const shown = new Set(heads.map(h => h.id));
    // Months before any head had one aren't shown: the range starts at the first that has something.
    const lead = Math.max(
      0,
      months.findIndex((month, i) => heads.some(h => h.cells[i]))
    );
    for (const h of heads)
      [h.cells, h.main] = [h.cells.slice(lead), h.main.slice(lead)];
    const kept = heads.length ? months.slice(lead) : months;
    return {
      now,
      range: r.key,
      from: kept[0],
      to: r.to,
      months: kept,
      main,
      mainMinor: main ? minorUnits(main) : 2,
      groups: b.groups
        .map(g => ({
          id: g.id,
          name: g.name,
          colour: g.colour ?? null,
          heads: g.heads.filter(h => shown.has(h.id)).map(h => h.id),
        }))
        .filter(g => g.heads.length),
      heads,
      currencies: [
        ...new Set(heads.map(h => readers.str(h.currency))),
      ].toSorted((a, c) =>
        a === main ? -1 : c === main ? 1 : a.localeCompare(c)
      ),
    };
  }

  // Each head's spends less refunds by month in the main currency, from each entry's own main-currency amount (7a); an
  // entry without one is counted as missing. Entries after a head stopped count in the head that took over (3a, PR 2).
  // Which head an entry on a head counts in on a date: the head, or, from a stop's month on, the head that took over,
  // following a chain of stops (A into B, then B into C). The one place it's worked out (review A.5, A.11).
  private countsIn(
    ws: Workspace,
    b: Budget,
    day: Day
  ): (hid: string, date: string) => string {
    const first = (hid: string) =>
      monthStart(
        readers.str(ws.entity('head', wire.fromHex(hid))?.fields.from),
        day
      );
    const takers = new Map(
      b.heads.flatMap(h =>
        h.stop && !h.stop.open && h.stop.into?.length
          ? [
              [
                readers.str(h.id),
                {
                  to: readers.str(h.stop.into[0].head),
                  at: readers.str(h.stop.from),
                  first: first(h.id),
                },
              ] as const,
            ]
          : []
      )
    );
    return (hid, date) => {
      for (let hops = 0; hops < 50; hops++) {
        // a cycle can't be made, but don't trust that
        const t = takers.get(hid);
        if (!t || flowMonth(date, t.first, day) < t.at) return hid;
        hid = t.to;
      }
      return hid;
    };
  }

  private spentInMain(
    ws: Workspace,
    b: Budget,
    main: string | null,
    day: Day
  ): Map<string, {n: number; missing: number}> {
    const out = new Map<string, {n: number; missing: number}>();
    const heads = new Map(b.heads.map(h => [readers.str(h.id), h]));
    const countsIn = this.countsIn(ws, b, day);
    const fromOf = this.headFrom(ws);
    if (!b.heads.some(h => h.currency !== main)) return out; // all in the main currency: nothing to work out
    for (const e of ws.liveEntries()) {
      if (!['spend', 'refund', 'emi'].includes(e.type)) continue;
      for (const [hb, n] of headEffects(e.type, e.fields)) {
        const h0 = wire.hex(hb);
        if (!heads.has(h0)) continue;
        const hid = countsIn(h0, readers.str(e.fields.date));
        const h = heads.get(hid);
        if (!h || h.currency === main) continue; // before any lookup (review C.4.3)
        const at = flowMonth(
          readers.str(e.fields.date),
          monthStart(fromOf(h0), day),
          day
        );
        const acct = e.fields.account
          ? this.accountCurrency(ws, readers.bytes(e.fields.account))
          : undefined;
        const v =
          e.type !== 'emi' && acct
            ? inMain(
                acct,
                main,
                readers.num(e.fields.amount),
                e.fields.amount_main
              )
            : 0;
        const k = `${hid}|${monthName(at, day)}`;
        const x = out.get(k) ?? {n: 0, missing: 0};
        if (v) x.n += Math.sign(-n) * v;
        else x.missing += 1;
        out.set(k, x);
      }
    }
    return out;
  }

  // A head's month, from a cell of the wide view (17a): its figures and the entries counted in it.
  async headMonth(
    hex: string,
    headId: string,
    name: string,
    today = localDay()
  ) {
    const ws = await this.open(hex);
    const b = await this.budget(hex, today);
    const h = b.heads.find(x => x.id === headId);
    const m = h?.months.find(x => x.name === name);
    if (!h || !m) throw new Error("That month isn't there any more");
    const day = monthDays(ws.record());
    const first = monthStart(
      readers.str(ws.entity('head', wire.fromHex(headId))!.fields.from),
      day
    );
    const entries = await this.headRows(
      hex,
      headId,
      today,
      (type, x) =>
        type !== 'move' &&
        monthName(flowMonth(readers.str(x.date), first, day), day) === name
    );
    return {
      head: {
        id: h.id,
        name: h.name,
        kind: h.kind,
        currency: h.currency,
        minor: h.minor,
      },
      name,
      start: m.start,
      given: m.given,
      movedIn: m.movedIn,
      movedOut: m.movedOut,
      carried: m.carried,
      spent: m.spent,
      refunded: m.refunded,
      handed: m.handed ?? 0,
      got: got(m),
      left: m.left,
      paused: !!m.paused,
      entries,
    };
  }

  // --- tags, pivots and saved views (step 6, part 2; version 24) -------------------------------------------------------

  // Every tag in use, with how many live entries carry it, most used first (9b).
  async tags(hex: string) {
    const ws = await this.open(hex);
    const out = new Map<string, number>();
    for (const e of ws.liveEntries())
      for (const t of readers.listOf(e.fields.tags ?? [], readers.str))
        out.set(t, (out.get(t) ?? 0) + 1);
    return [...out]
      .map(([tag, count]) => ({tag, count}))
      .toSorted((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  // A tag's page: its entries, newest first, and how many of them you may change (9b: renaming changes only those).
  async tagEntries(hex: string, tag: string) {
    const ws = await this.open(hex);
    const list = ws
      .liveEntries()
      .filter(e =>
        readers.listOf(e.fields.tags ?? [], readers.str).includes(tag)
      );
    const entries = list
      .map(e =>
        merged(this.entryJson(ws, e.type, e.id), {
          currency: this.accountCurrency(
            ws,
            readers.bytes(e.fields.account ?? e.fields.from)
          ),
        })
      )
      .toSorted(byDateDesc);
    return {tag, entries, mine: list.filter(e => this.mayRetag(ws, e)).length};
  }

  // You may change an entry's tags when your role may change its kind and its accounts are open.
  private mayRetag(
    ws: Workspace,
    e: {type: string; fields: wire.Fields}
  ): boolean {
    if (!rules.may(ws.state, this.userHex, e.type, 'update')) return false;
    const ctx = ws.context();
    return effects(e.type, e.fields).every(([a]) => {
      const m = ctx.member(a);
      return m
        ? !memberAccountClosed(m.fields, ctx.isMember(m.owner))
        : ws.entity('account', a)?.fields.closed !== true;
    });
  }

  // Renames a tag on every entry you may change, or removes it (to: null); one already there merges with it. The rest
  // keep it (9b). Sent together, as a budget head given to imported spends is.
  async retag(
    hex: string,
    from: string,
    to: string | null
  ): Promise<{changed: number; left: number}> {
    this.needOnline();
    const ws = await this.ws(hex);
    let [changed, left] = [0, 0];
    for (const e of ws.liveEntries()) {
      const tags = readers.listOf(e.fields.tags ?? [], readers.str);
      if (!tags.includes(from)) continue;
      if (!this.mayRetag(ws, e)) {
        left += 1;
        continue;
      }
      const next = [
        ...new Set(
          tags.map(t => (t === from ? to : t)).filter((t): t is string => !!t)
        ),
      ];
      try {
        await this.write(hex, e.type, e.id, 'update', {tags: next}, false);
        changed += 1;
      } catch (err) {
        if (!(err instanceof Refused)) throw err;
        left += 1;
      }
    }
    await this.sync(hex).catch(e => {
      if (!(e instanceof ApiError && e.code === 'offline')) throw e;
    });
    return {changed, left};
  }

  // Version 24 (15b): a spend or refund from an account not in the main currency, on a head that is, says what it is in
  // the main currency: its head amount. Not from an account in the main currency: none.
  private withMain(
    ws: Workspace,
    type: string,
    fields: wire.Fields,
    was: wire.Fields | null = null
  ): wire.Fields {
    if (type !== 'spend' && type !== 'refund') return fields;
    const x = {...was, ...fields};
    const main = ws.record()?.currency;
    if (
      !x.head ||
      !x.account ||
      !main ||
      !(
        was === null ||
        ['account', 'head', 'amount_head'].some(k => k in fields)
      )
    )
      return fields;
    const acct = this.accountCurrency(ws, readers.bytes(x.account));
    if (acct === main)
      return was?.amount_main ? {...fields, amount_main: 0} : fields;
    return ws.entity('head', readers.bytes(x.head))?.fields.currency === main &&
      x.amount_head
      ? {...fields, amount_main: x.amount_head}
      : fields;
  }

  // A pivot (6a): rows, columns and a figure over a range of budget months, filtered as the Log is, by currency or in the
  // main one (7a). Spent, how many, came in and moved count entries; got, left and over or under are a head's months as
  // the Budget works them out, so only rows by group or head have them (7b), and only group and head filters apply.
  async pivot(
    hex: string,
    q: Record<string, string | undefined>,
    today = localDay()
  ) {
    const ws = await this.open(hex);
    const [rowsBy, colsBy, fig] = [
      pick(ROWS, q.rows),
      pick(COLS, q.cols),
      pick(FIGURES, q.fig),
    ];
    const w = this.wsFields(ws, this.modelsIn(ws));
    const day = monthDays(w);
    const main = readers.opt(readers.str)(w.currency) ?? null;
    const inMainCur = q.in === 'main' && !!main && fig !== 'count';
    const r = resolveRange(
      q.range ?? null,
      monthName(monthStart(today, day), day)
    );
    const months = monthsIn(r.from, r.to);
    const cols = [...new Set(months.map(m => colOf(m, colsBy)))];
    const b = await this.budget(hex, today);
    const heads = new Map(b.heads.map(h => [readers.str(h.id), h]));
    const groupOf = (h: string | undefined) =>
      h ? (readers.opt(readers.str)(heads.get(h)?.group) ?? '') : '';
    const countsIn = this.countsIn(ws, b, day);
    const creators = new Map(
      ['spend', 'refund', 'emi', 'income', 'transfer'].map(t => [
        t,
        ws.creators(t),
      ])
    );
    const ctx = ws.context();
    const owners = new Map<string, string>(); // each account's owner, looked up once (review C.4.3)
    const facts: Fact[] = [];
    const seen = new Set<string>(); // the currencies counted, before any are added up in the main one
    let missing = 0;
    if (BUDGET_FIGURES.includes(fig)) {
      const a = await this.analytics(hex, r.key, today);
      if (rowsBy === 'group' || rowsBy === 'head') {
        for (const h of a.heads) {
          if ((q.head && h.id !== q.head) || (q.group && h.group !== q.group))
            continue;
          readers.listOf(a.months, readers.str).forEach((m, i) => {
            const c = h.cells[i];
            if (!c) return;
            let n: number | null =
              fig === 'got' ? c.got : fig === 'left' ? c.left : c.got - c.spent;
            seen.add(h.currency);
            if (inMainCur) {
              const x = h.main[i]!;
              n =
                h.currency === main
                  ? n
                  : fig === 'got'
                    ? x.got
                    : fig === 'over'
                      ? x.got === null
                        ? null
                        : x.got - x.spent
                      : h.rate
                        ? Math.round(c.left * h.rate)
                        : null;
              if (n === null) {
                missing += 1;
                return;
              }
              missing += fig === 'over' ? x.missing : 0;
            }
            facts.push({
              rows: [rowsBy === 'group' ? h.group : h.id],
              col: colOf(m, colsBy),
              currency: inMainCur ? main : h.currency,
              n,
              src: h.id,
              month: m,
            });
          });
        }
      }
    } else {
      const kinds =
        fig === 'spent'
          ? ['spend', 'refund', 'emi']
          : fig === 'in'
            ? ['income']
            : fig === 'moved'
              ? ['transfer']
              : ['spend', 'refund', 'emi', 'income', 'transfer'];
      const inRange = new Set(months);
      for (const e of ws.liveEntries()) {
        if (!kinds.includes(e.type) || (e.type === 'emi' && !emiPaid(e.fields)))
          continue;
        const x = e.fields;
        // As Budget counts it: an early-dated entry in its head's first month, a stopped head's in the head that took over (review A.5).
        const headFrom = x.head
          ? readers.opt(readers.str)(
              ws.entity('head', readers.bytes(x.head))?.fields.from
            )
          : undefined;
        const month = monthName(
          headFrom
            ? flowMonth(readers.str(x.date), monthStart(headFrom, day), day)
            : monthStart(readers.str(x.date), day),
          day
        );
        if (!inRange.has(month)) continue;
        const head = x.head
          ? countsIn(wire.hex(readers.bytes(x.head)), readers.str(x.date))
          : undefined;
        const accounts = (
          e.type === 'transfer' ? [x.from, x.to] : [x.account]
        ).map(y => wire.hex(readers.bytes(y)));
        if (
          (q.head && head !== q.head) ||
          (q.group && groupOf(head) !== q.group) ||
          (q.account && !accounts.includes(q.account)) ||
          (q.tag && !tagsOf(x).includes(q.tag))
        )
          continue;
        const owner = (a: string) =>
          owners.get(a) ??
          (owners.set(
            a,
            (m => (m ? wire.hex(m.owner) : 'home'))(ctx.member(wire.fromHex(a)))
          ),
          owners.get(a)!);
        const rows =
          rowsBy === 'group'
            ? [groupOf(head)]
            : rowsBy === 'head'
              ? [head ?? '']
              : rowsBy === 'account'
                ? accounts
                : rowsBy === 'recorded'
                  ? [
                      wire.hex(
                        creators.get(e.type)?.get(wire.hex(e.id))?.author ??
                          new Uint8Array()
                      ),
                    ]
                  : rowsBy === 'whose'
                    ? e.type === 'income'
                      ? [wire.hex(readers.bytes(x.whose))]
                      : accounts.map(owner)
                    : tagsOf(x).length
                      ? tagsOf(x)
                      : [''];
        const fromCur =
          this.accountCurrency(ws, wire.fromHex(accounts[0])) ?? '';
        let [n, currency, inMainN]: [number, string, number | null] = [
          1,
          '',
          null,
        ];
        if (fig === 'count') {
          [n, currency] = [1, ''];
        } else if (e.type === 'income') {
          [n, currency, inMainN] = [
            readers.num(x.amount),
            fromCur,
            inMain(fromCur, main, readers.num(x.amount), x.amount_main) || null,
          ];
        } else if (e.type === 'transfer') {
          const toCur =
            this.accountCurrency(ws, wire.fromHex(accounts[1])) ?? '';
          [n, currency] = [readers.num(x.amount), fromCur];
          inMainN = entryInMain('transfer', x, fromCur, main, toCur) || null;
        } else {
          const hc = head
            ? (readers.opt(readers.str)(heads.get(head)?.currency) ?? fromCur)
            : fromCur;
          const sign = e.type === 'refund' ? -1 : 1;
          const own =
            readers.opt(readers.num)(x.amount_head) || readers.num(x.amount);
          [n, currency] = [sign * (head ? own : readers.num(x.amount)), hc];
          const m = entryInMain(
            e.type,
            x,
            fromCur,
            main,
            head ? hc : undefined
          );
          inMainN = m ? sign * m : null;
        }
        if (currency) seen.add(currency);
        if (inMainCur) {
          if (inMainN === null) {
            missing += 1;
            continue;
          }
          [n, currency] = [inMainN, main];
        }
        facts.push({rows, col: colOf(month, colsBy), currency, n});
      }
    }
    const tables = pivotTables(facts, cols, fig === 'left');
    const name = (k: string): string => {
      if (rowsBy === 'group')
        return k
          ? (b.groups.find(g => g.id === k)?.name ?? 'A group')
          : 'No budget head';
      if (rowsBy === 'head')
        return k
          ? (heads.get(k)?.name ??
              readers.opt(readers.str)(
                ws.entity('head', wire.fromHex(k))?.fields.name
              ) ??
              'A budget head')
          : 'No budget head';
      if (rowsBy === 'account')
        return this.accountName(ws, wire.fromHex(k)) ?? 'An account';
      if (rowsBy === 'tag') return k ? `#${k}` : 'No tag';
      if (k === 'home') return readers.opt(readers.str)(w.name) ?? 'Home';
      return k === this.userHex
        ? 'You'
        : (readers.opt(readers.str)(
            ws.entity('profile', wire.fromHex(k))?.fields.name
          ) ?? 'A member');
    };
    const order =
      rowsBy === 'group'
        ? b.groups.map(g => readers.str(g.id))
        : rowsBy === 'head'
          ? [...heads.keys()]
          : [];
    const rank = (k: string) =>
      k === '' ? 1e9 : order.includes(k) ? order.indexOf(k) : -1;
    for (const t of tables) {
      t.rows.sort(
        (x, y) =>
          rank(x.key) - rank(y.key) ||
          (order.length
            ? 0
            : Math.abs(y.total ?? 0) - Math.abs(x.total ?? 0)) ||
          x.key.localeCompare(y.key)
      );
    }
    const shown = tables.map(t => ({
      currency: t.currency,
      foot: t.foot,
      minor: t.currency ? minorUnits(t.currency) : 0,
      rows: t.rows.map(x =>
        merged(x, {
          label: name(x.key),
          colour:
            rowsBy === 'group'
              ? (readers.opt(readers.str)(
                  b.groups.find(g => g.id === x.key)?.colour
                ) ?? null)
              : null,
        })
      ),
    }));
    shown.sort((x, y) =>
      x.currency === main
        ? -1
        : y.currency === main
          ? 1
          : x.currency.localeCompare(y.currency)
    );
    const accounts = new Set<string>();
    for (const e of ws.liveEntries())
      for (const [a] of effects(e.type, e.fields)) accounts.add(wire.hex(a));
    return {
      rows: rowsBy,
      cols: colsBy,
      fig,
      in: inMainCur ? 'main' : '',
      range: r.key,
      from: r.from,
      to: r.to,
      cols_: cols,
      main,
      mainMinor: main ? minorUnits(main) : 2,
      missing,
      tables: shown,
      currencies: [...seen].toSorted(),
      blank:
        BUDGET_FIGURES.includes(fig) && rowsBy !== 'group' && rowsBy !== 'head',
      options: {
        groups: b.groups.map(g => ({id: g.id, name: g.name})),
        heads: b.heads.map(h => ({
          id: h.id,
          name: h.name,
          group: h.group,
        })),
        accounts: [...accounts]
          .map(a => ({
            id: a,
            name: this.accountName(ws, wire.fromHex(a)) ?? 'An account',
          }))
          .toSorted((x, y) => x.name.localeCompare(y.name)),
        tags: (await this.tags(hex)).map(t => t.tag),
      },
    };
  }

  // The saved views you can see (8, 18b): yours, and those shared with everyone, your role or you. may: you may change
  // or delete it (its maker, or any earner a shared one); copy: you may keep views of your own.
  async views(hex: string) {
    const ws = await this.open(hex);
    const me = this.userHex;
    const role = ws.state.members.get(me)?.role;
    const mayKeep = rules.may(ws.state, me, 'view', 'create');
    const earner = rules.isEarner(ws.state, me);
    const sql = rules.may(ws.state, me, 'console', 'create');
    return ws
      .entities('view')
      .map(v => {
        const x = v.fields;
        const by = wire.hex(readers.bytes(x.made_by));
        const mine = by === me;
        const sees =
          mine ||
          x.who === 'all' ||
          (x.who === 'roles' &&
            readers.listOf(x.roles ?? [], readers.str).includes(role ?? '')) ||
          (x.who === 'members' &&
            readers
              .listOf(x.members ?? [], readers.bytes)
              .some(m => wire.hex(m) === me));
        if (!sees) return null;
        return {
          id: wire.hex(v.id),
          name: readers.str(x.name, 'name'),
          path: readers.str(x.path, 'path'),
          query: readers.str(x.query, 'query'),
          who: readers.str(x.who, 'who'),
          roles: readers.listOf(x.roles ?? [], readers.str),
          members: readers.listOf(x.members ?? [], readers.bytes).map(wire.hex),
          by,
          byName: mine
            ? 'You'
            : (readers.opt(readers.str)(
                ws.entity('profile', readers.bytes(x.made_by))?.fields.name
              ) ?? 'A member'),
          mine,
          may:
            rules.may(ws.state, me, 'view', 'update') &&
            (mine || earner) &&
            (x.path !== SQL_PATH || sql),
          copy: mayKeep && !mine && (x.path !== SQL_PATH || sql),
          vars: readers.listOf(x.vars ?? [], readViewVar),
          roleNames: readers
            .listOf(x.roles ?? [], readers.str)
            .map(r => this.roleName(ws, r)), // a custom role by its name (review C.1.22)
        };
      })
      .filter(v => v !== null)
      .toSorted(
        (a, b) =>
          Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name)
      );
  }

  // Saves a view, new (id null) or changed. Who sees it: "me", "all", "roles" (role ids) or "members" (user ids, hex).
  async saveView(
    hex: string,
    id: string | null,
    v: {
      name: string;
      path: string;
      query: string;
      who: string;
      roles?: string[];
      members?: string[];
      vars?: ViewVar[];
    }
  ): Promise<string> {
    this.needOnline();
    const ws = await this.ws(hex);
    const vid = id ? wire.fromHex(id) : f.newId();
    const was = id ? ws.entity('view', vid)?.fields : undefined;
    const fields: wire.Fields = {
      name: v.name.trim(),
      path: v.path,
      query: v.query,
      who: v.who,
    };
    const roles = v.who === 'roles' ? (v.roles ?? []) : [];
    const members =
      v.who === 'members'
        ? (v.members ?? [])
            .map(wire.fromHex)
            .filter(m => rules.isMember(ws.state, wire.hex(m)))
        : []; // who left drops out (review A.27)
    if (v.who === 'members' && !members.length) fields.who = 'me'; // all of them left: only the maker sees it
    if (roles.length || was?.roles) fields.roles = roles; // a field stays once set
    if (members.length || was?.members) fields.members = members;
    if (v.path === SQL_PATH && (v.vars?.length || was?.vars))
      fields.vars = (v.vars ?? []).map((x): wire.Fields =>
        x.default
          ? {name: x.name, type: x.type, default: x.default}
          : {name: x.name, type: x.type}
      );
    if (!id) fields.made_by = wire.fromHex(this.userHex);
    await this.write(hex, 'view', vid, id ? 'update' : 'create', fields);
    return wire.hex(vid);
  }

  deleteView(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'view', wire.fromHex(id), 'delete', {});
  }

  // --- the SQL console (step 6, part 4; version 26) -------------------------------------------------------------------
  // A read-only copy of what you can see, as the database export's tables (14a, 1a, 9b), handed to the console's own
  // worker as bytes; it lives only in memory there (8a). Anyone who sees a saved query gets one to run it on (19a).

  async consoleCopy(
    hex: string,
    today = localDay()
  ): Promise<{
    bytes: Uint8Array;
    made: number;
    tables: ConsoleTable[];
    snippets: Snippet[];
    console: boolean;
  }> {
    const ws = await this.open(hex);
    const {tables} = await this.exportTables(hex, today);
    return {
      bytes: this.tablesFile(tables),
      made: Date.now(),
      tables: tables.map(t => {
        const spec = specOf(t.name)!;
        return {
          name: t.name,
          about: spec.about,
          columns: spec.columns.map(c => ({
            name: c.name,
            type: c.type,
            about: c.about,
            samples: samples(t, c.name),
          })),
        };
      }),
      snippets: this.snippetsOf(ws),
      console: rules.may(ws.state, this.userHex, 'console', 'create'),
    };
  }

  // The snippets alone, after one's saved: not the whole copy again (review C.4.9).
  async snippets(hex: string): Promise<Snippet[]> {
    return this.snippetsOf(await this.open(hex));
  }

  private snippetsOf(ws: Workspace): Snippet[] {
    return ws
      .entities('snippet')
      .map(x => ({
        id: wire.hex(x.id),
        name: readers.str(x.fields.name, 'name'),
        sql: readers.str(x.fields.sql, 'sql'),
        by: wire.hex(readers.bytes(x.fields.made_by)),
      }))
      .toSorted((a, b) => a.name.localeCompare(b.name));
  }

  // A snippet, new (id null) or changed (12): for whoever has the console.
  async saveSnippet(
    hex: string,
    id: string | null,
    name: string,
    sql: string
  ): Promise<string> {
    this.needOnline();
    const ws = await this.ws(hex);
    const n = name.trim();
    if (
      ws
        .entities('snippet')
        .some(x => x.fields.name === n && wire.hex(x.id) !== id)
    )
      throw new Refused(
        "There's a snippet with that name already.",
        'name_taken'
      );
    const sid = id ? wire.fromHex(id) : f.newId();
    await this.write(
      hex,
      'snippet',
      sid,
      id ? 'update' : 'create',
      id ? {name: n, sql} : {name: n, sql, made_by: wire.fromHex(this.userHex)}
    );
    return wire.hex(sid);
  }

  deleteSnippet(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'snippet', wire.fromHex(id), 'delete', {});
  }

  // --- exports (step 6, part 3; version 25) ---------------------------------------------------------------------------
  // Made on this device from what you can see (10a, 11a); nothing goes to the server but the record that one was made.

  // The plain tables a CSV export, a database copy and the console hold (1a, 3a): names, not IDs (an id column last),
  // amounts in minor units with their currency (part 4, 1a); CSV turns them into decimals.
  private async exportTables(
    hex: string,
    today: string
  ): Promise<{tables: Table[]; template: Table}> {
    const ws = await this.open(hex);
    const ctx = ws.context();
    const members = await this.members(hex);
    const nameOf = (u: string | null) =>
      u
        ? (readers.opt(readers.str)(members.find(m => m.userId === u)?.name) ??
          readers.opt(readers.str)(
            ws.entity('profile', wire.fromHex(u))?.fields.name
          ) ??
          'A member')
        : '';
    const acct = (id: Bytes | undefined) => {
      if (!id) return null;
      const a = ws.entity('account', id)?.fields ?? ctx.member(id)?.fields;
      return a
        ? {
            name: readers.str(a.name),
            currency: readers.str(a.currency),
            minor: readers.num(a.minor),
          }
        : {name: '', currency: '', minor: 2};
    };
    const b = await this.budget(hex, today);
    const groupName = new Map(
      b.groups.map(g => [readers.str(g.id), readers.str(g.name)])
    );
    const heads = new Map(b.heads.map(h => [readers.str(h.id), h]));
    type Row = Record<string, ExportCell>; // keyed by the schema's columns (review C.3.1)
    const accounts: Row[] = (await this.accounts(hex)).map(a => ({
      name: a.name,
      type: a.type,
      currency: a.currency,
      minor: a.minor,
      opening: a.opening,
      opened: a.opened,
      closed: a.closed ? 1 : 0,
      balance: a.balance,
      whose: 'Home',
      id: a.id,
    }));
    for (const a of await this.memberAccounts(hex))
      accounts.push({
        name: a.name,
        type: 'member',
        currency: a.currency,
        minor: minorUnits(readers.str(a.currency)),
        opened: a.opened,
        closed: a.closed ? 1 : 0,
        whose: a.ownerName ?? 'A member',
        id: a.id,
      });
    const creators = new Map(ENTRY_TYPES.map(t => [t, ws.creators(t)]));
    const entries: Row[] = [];
    const tags: Row[] = [];
    const template: ExportCell[][] = [];
    const main = readers.opt(readers.str)(ws.record()?.currency); // the budget has no main of its own
    const live = ws
      .liveEntries()
      .toSorted((x, y) =>
        readers.str(x.fields.date).localeCompare(readers.str(y.fields.date))
      );
    for (const e of live) {
      const x = e.fields;
      const id = wire.hex(e.id);
      const one = acct(readers.bytes(x.account ?? x.from));
      const other =
        e.type === 'transfer'
          ? acct(readers.bytes(x.to))
          : e.type === 'emi'
            ? acct(readers.bytes(x.loan))
            : null;
      const head = x.head
        ? heads.get(wire.hex(readers.bytes(x.head)))
        : undefined;
      const otherAmount =
        e.type === 'transfer'
          ? readers.opt(readers.num)(x.amount_to) || readers.num(x.amount)
          : e.type === 'emi'
            ? readers.num(x.principal)
            : null;
      entries.push({
        kind: e.type,
        date: readers.str(x.date),
        account: one?.name ?? '',
        amount: readers.num(x.amount),
        currency: one?.currency ?? '',
        minor: one?.minor ?? 2,
        other_account: other?.name ?? null,
        other_amount: other && otherAmount !== null ? otherAmount : null,
        other_currency: other?.currency ?? null,
        head: readers.opt(readers.str)(head?.name) ?? null,
        head_amount: head && x.amount_head ? readers.num(x.amount_head) : null,
        head_currency: readers.opt(readers.str)(head?.currency) ?? null,
        main_amount: x.amount_main ? readers.num(x.amount_main) : null,
        main_currency: x.amount_main ? (main ?? null) : null,
        income_kind: readers.opt(readers.str)(x.kind) ?? null,
        note: readers.opt(readers.str)(x.note) ?? '',
        tags: readers.listOf(x.tags ?? [], readers.str).join(';'),
        recorded_by: nameOf(
          creators.get(e.type)?.get(id)
            ? wire.hex(creators.get(e.type)!.get(id)!.author)
            : null
        ),
        id,
      });
      for (const t of readers.listOf(x.tags ?? [], readers.str))
        tags.push({entry_id: id, tag: t});
      // Import's own template (3b): signed as the account saw it, a transfer as its two rows.
      const row = (a: typeof one, n: number) =>
        template.push([
          readers.str(x.date),
          decimal(n, a?.minor ?? 2),
          readers.opt(readers.str)(x.note) ?? '',
          e.type,
          readers.opt(readers.str)(head?.name) ?? '',
          a?.name ?? '',
          readers.listOf(x.tags ?? [], readers.str).join(';'),
        ]);
      if (e.type === 'spend') row(one, -readers.num(x.amount));
      else if (e.type === 'refund' || e.type === 'income')
        row(one, readers.num(x.amount));
      else if (e.type === 'transfer') {
        row(one, -readers.num(x.amount));
        row(other, otherAmount!);
      }
    }
    const groups: Row[] = b.groups.map(g => ({
      name: g.name,
      id: g.id,
    }));
    const headRows: Row[] = b.heads.map(h => ({
      group: groupName.get(h.group) ?? '',
      name: h.name,
      kind: h.kind,
      currency: h.currency,
      minor: h.minor,
      stopped: h.stopped ? 1 : 0,
      id: h.id,
    }));
    const day = monthDays(ws.record());
    const now = monthName(monthStart(today, day), day);
    const a = await this.analytics(
      hex,
      `${addMonths(now, -119)}..${now}`,
      today
    ); // ten years, the most a range holds
    const months: Row[] = [];
    for (const h of a.heads) {
      readers.listOf(a.months, readers.str).forEach((m, i) => {
        const c = h.cells[i] as {
          got: number;
          spent: number;
          left: number;
        } | null;
        if (c)
          months.push({
            month: m,
            group: groupName.get(h.group) ?? '',
            head: h.name,
            currency: h.currency,
            minor: h.minor,
            got: c.got,
            spent: c.spent,
            left: c.left,
            head_id: h.id,
          });
      });
    }
    const people: Row[] = members.map(m => ({
      name: m.name ?? '',
      role: m.roleName ?? m.role,
      id: m.userId,
    }));
    const seen = new Set((await this.views(hex)).map(v => readers.str(v.id)));
    const changes = ws
      .history()
      .filter(c => c.entity_type !== 'view' || seen.has(wire.hex(c.entity_id)))
      .map((c): Row => ({
        at: new Date(c.client_time).toISOString(),
        who: nameOf(wire.hex(c.author)),
        kind: c.entity_type,
        action: c.action,
        record_id: wire.hex(c.entity_id),
      }));
    const used = new Set<string>();
    const take = (table: string, rows: Row[]) => {
      // every currency column: currency, or ending _currency
      const at = specOf(table)!
        .columns.map(c => c.name)
        .filter(c => c === 'currency' || c.endsWith('_currency'));
      for (const r of rows)
        for (const k of at)
          if (typeof r[k] === 'string' && r[k]) used.add(readers.str(r[k]));
    };
    take('entries', entries);
    take('accounts', accounts);
    take('heads', headRows);
    if (main) used.add(main);
    const currencies = [...used]
      .toSorted()
      .map((c): Row => ({currency: c, minor: minorUnits(c)}));
    return {
      tables: [
        tableOf('entries', entries),
        tableOf('accounts', accounts),
        tableOf('heads', headRows),
        tableOf('months', months),
        tableOf('groups', groups),
        tableOf('entry_tags', tags),
        tableOf('members', people),
        tableOf('currencies', currencies),
        tableOf('changes', changes), // 9b
      ],
      template: {
        name: 'import',
        columns: ['date', 'amount', 'note', 'kind', 'head', 'account', 'tags'],
        rows: template,
      },
    };
  }

  // Every record as you can see it, and its history (4b): others' views not shown to you are left out of both.
  private async exportJson(hex: string, today: string) {
    const ws = await this.open(hex);
    const seen = new Set((await this.views(hex)).map(v => readers.str(v.id)));
    const hidden = (type: string, id: Bytes) =>
      type === 'view' && !seen.has(wire.hex(id));
    const names = new Map(
      (await this.members(hex)).map(m => [
        readers.str(m.userId),
        readers.nullable(readers.str)(m.name),
      ])
    );
    const records: Record<string, Array<Record<string, Plain>>> = {};
    for (const [type, list] of ws.records()) {
      for (const e of list)
        if (!hidden(type, e.id))
          (records[type] ??= []).push({
            id: wire.hex(e.id),
            ...fieldsJson(e.fields),
          });
    }
    const history = ws
      .history()
      .filter(c => !hidden(c.entity_type, c.entity_id))
      .map(c => ({
        seq: c.seq,
        at: new Date(c.client_time).toISOString(),
        by: wire.hex(c.author),
        by_name: names.get(wire.hex(c.author)) ?? null,
        type: c.entity_type,
        id: wire.hex(c.entity_id),
        action: c.action,
        fields: c.payload ? fieldsJson(wire.decode(c.payload)) : {},
      }));
    const w = ws.record();
    return {
      ironbank: 1,
      rules: RULES_VERSION,
      made: today,
      workspace: {
        id: hex,
        name: readers.opt(readers.str)(w?.name) ?? 'Personal',
        kind: ws.state.kind,
      },
      records,
      history,
    };
  }

  // A whole-workspace export (CSV in a zip, JSON or a database copy), recorded in the workspace (5a) and in your own list
  // (5c) where you may; it's made either way.
  async exportData(
    hex: string,
    kind: 'csv' | 'json' | 'db',
    today = localDay()
  ): Promise<{name: string; type: string; bytes: Uint8Array}> {
    const ws = await this.open(hex);
    const name = readers.opt(readers.str)(ws.record()?.name) ?? 'Personal';
    let out: {name: string; type: string; bytes: Uint8Array};
    if (kind === 'json') {
      out = {
        name: fileName(name, today, 'json'),
        type: 'application/json',
        bytes: new TextEncoder().encode(
          JSON.stringify(await this.exportJson(hex, today), null, 1)
        ),
      };
    } else {
      const {tables, template} = await this.exportTables(hex, today);
      if (kind === 'csv') {
        const enc = new TextEncoder();
        const files = [
          ...tables
            .filter(t =>
              ['entries', 'accounts', 'heads', 'months'].includes(t.name)
            )
            .map(t => asDecimals(t, minorUnits)),
          template,
        ].map(t => ({name: `${t.name}.csv`, data: enc.encode(csv(t))}));
        out = {
          name: fileName(name, today, 'zip'),
          type: 'application/zip',
          bytes: zip(files, today),
        };
      } else {
        out = {
          name: fileName(name, today, 'sqlite'),
          type: 'application/vnd.sqlite3',
          bytes: this.tablesFile(tables),
        };
      }
    }
    await this.recordExport(ws, kind, today).catch(() => {}); // a refused record never loses the file
    return out;
  }

  // A database file of the plain tables, made in memory (1a; part 4's console copy too).
  private tablesFile(tables: Table[]): Uint8Array {
    return this.storage.fileOf(db => {
      db.exec('begin'); // one transaction, and one statement per table, not per row (review C.4.9)
      for (const t of tables) {
        db.exec(createSql(t));
        const st = db.prepare(
          `insert into "${t.name}" values (${t.columns.map(() => '?').join(',')})`
        );
        try {
          for (const r of t.rows) st.bind(r).stepReset();
        } finally {
          st.finalize();
        }
      }
      db.exec('commit');
    });
  }

  private async recordExport(
    ws: Workspace,
    kind: string,
    today: string
  ): Promise<void> {
    const hex = wire.hex(ws.id);
    if (rules.may(ws.state, this.userHex, 'export', 'create'))
      await this.write(hex, 'export', f.newId(), 'create', {
        kind,
        day: today,
        made_by: wire.fromHex(this.userHex),
      });
    const ps = this.personalHex();
    if (!ps) return;
    const p = await this.open(ps);
    // Only each workspace's latest is read, so it replaces the one before: the list stays small (review C.4.13).
    const mine = wire
      .fieldsList(p.record()?.my_exports ?? [])
      .filter(x => !wire.equal(readers.bytes(x.workspace), ws.id))
      .slice(1 - MY_EXPORTS_MAX);
    await this.write(
      ps,
      'workspace',
      p.id,
      p.existing('workspace', p.id).exists ? 'update' : 'create',
      {my_exports: [...mine, {workspace: ws.id, kind, day: today}]}
    );
  }

  // What a view shows, as CSV (9a): the screens give the table; this names the file. No record: a view isn't a backup (6a).
  viewExport(
    name: string,
    t: Pick<Table, 'columns' | 'rows'>,
    today = localDay()
  ): {name: string; type: string; bytes: Uint8Array} {
    return {
      name: fileName(name, today, 'csv'),
      type: 'text/csv',
      bytes: new TextEncoder().encode(csv(t)),
    };
  }

  // For Backups and the reminder: the last export of this workspace and who made it, yours, your snooze or "off", the
  // reminder's switch, and automated exports' settings, the workspace's and yours (11, both).
  async exportStatus(hex: string, today = localDay()) {
    const ws = await this.open(hex);
    const xs = ws
      .entities('export')
      .map(x => x.fields)
      .toSorted((a, c) => readers.str(a.day).localeCompare(readers.str(c.day)));
    const last = xs.at(-1);
    const ps = this.personalHex();
    const p = ps ? (await this.open(ps)).record() : undefined;
    const mineFor = (list: wire.Value | undefined) =>
      wire
        .fieldsList(list ?? [])
        .filter(x => wire.equal(readers.bytes(x.workspace), ws.id));
    const remind = mineFor(p?.export_remind)[0];
    const myAuto = mineFor(p?.my_auto_export)[0];
    const autoField = ws.record()?.auto_export;
    const auto = autoField === undefined ? undefined : wire.fields(autoField);
    const home = ws.state.kind === 'household';
    const start = monthStart(today, monthDays(ws.record()));
    const first =
      readers.opt(readers.nullable(readers.num))(
        ws.db.selectValue('select min(client_time) from changes')
      ) ?? Date.now();
    return {
      last: last
        ? {
            day: readers.str(last.day, 'day'),
            kind: readers.str(last.kind, 'kind'),
            by: wire.hex(readers.bytes(last.made_by)),
            byName:
              wire.hex(readers.bytes(last.made_by)) === this.userHex
                ? 'you'
                : (readers.opt(readers.str)(
                    ws.entity('profile', readers.bytes(last.made_by))?.fields
                      .name
                  ) ?? 'a member'),
          }
        : null,
      mine:
        readers.opt(readers.str)(mineFor(p?.my_exports).at(-1)?.day) ?? null,
      reminded: !home || rules.isEarner(ws.state, this.userHex),
      off: remind?.off === true,
      until: readers.opt(readers.num)(remind?.until) ?? null,
      allOff: readers
        .listOf(p?.remind_off ?? [], readers.str)
        .includes('export'),
      auto: auto
        ? {every: readers.str(auto.every), to: readers.str(auto.to)}
        : {every: 'off', to: 'download'},
      myAuto: myAuto
        ? {every: readers.str(myAuto.every), to: readers.str(myAuto.to)}
        : {every: 'off', to: 'download'},
      mayAuto: rules.may(ws.state, this.userHex, 'workspace', 'update'),
      backedUp: (await this.stickersOn()) && exportedSince(ws, start, today), // the sticker, without working out the rest (review C.1.22)
      // This month's reminder came: it's sent for this workspace, which was there on the month's first day, and it isn't
      // done or snoozed past now. The reminder's own test, so the two agree (review C.2.7).
      due:
        this.exportReminded(
          ws,
          remind?.off === true ||
            readers.listOf(p?.remind_off ?? [], readers.str).includes('export')
        ) &&
        !exportedSince(ws, start) &&
        localDay(new Date(first)) <= start &&
        (readers.opt(readers.num)(remind?.until) ?? 0) <= Date.now(),
    };
  }

  // Whether the month's export reminder is sent to you for this workspace: there's something to back up, you're an earner
  // there (or it's yours), and it isn't off (12a, 8a). Backups' "due" and the reminders both ask this (review C.2.7).
  private exportReminded(ws: Workspace, off: boolean): boolean {
    if (
      off ||
      (ws.state.kind === 'household' && !rules.isEarner(ws.state, this.userHex))
    )
      return false;
    return ws.entities('account').length > 0 || ws.entities('head').length > 0;
  }

  // Snooze this workspace's reminder until a time (ms), turn it off ("off"), or back on (null): yours, on every device (7a).
  async setExportRemind(hex: string, v: number | 'off' | null): Promise<void> {
    this.needOnline();
    const ps = this.personalHex();
    if (!ps) throw new Error('no personal workspace');
    const p = await this.open(ps);
    const id = wire.fromHex(hex);
    const rest = wire
      .fieldsList(p.record()?.export_remind ?? [])
      .filter(x => !wire.equal(readers.bytes(x.workspace), id));
    const next =
      v === null
        ? rest
        : [
            ...rest,
            v === 'off'
              ? {workspace: id, off: true}
              : {workspace: id, until: v},
          ];
    await this.write(
      ps,
      'workspace',
      p.id,
      p.existing('workspace', p.id).exists ? 'update' : 'create',
      {export_remind: next}
    );
  }

  // Automated exports' settings, kept for a later version (13b): the workspace's (earners), or your own for it.
  async setAutoExport(
    hex: string,
    v: {every: string; to: string},
    mine: boolean
  ): Promise<void> {
    this.needOnline();
    if (!mine) {
      const ws = await this.open(hex);
      await this.write(hex, 'workspace', ws.id, 'update', {
        auto_export: {every: v.every, to: v.to},
      });
      return;
    }
    const ps = this.personalHex();
    if (!ps) throw new Error('no personal workspace');
    const p = await this.open(ps);
    const id = wire.fromHex(hex);
    const rest = wire
      .fieldsList(p.record()?.my_auto_export ?? [])
      .filter(x => !wire.equal(readers.bytes(x.workspace), id));
    await this.write(
      ps,
      'workspace',
      p.id,
      p.existing('workspace', p.id).exists ? 'update' : 'create',
      {my_auto_export: [...rest, {workspace: id, every: v.every, to: v.to}]}
    );
  }

  // --- the projection and what-if (step 5, part 3; version 22) -------------------------------------------------------

  // Twelve months ahead (14a): from a draft's month, live beside the draft; or from this month, live alone (1a, PR 3).
  // Monthly heads spend what they get; long-term heads save it. Each month: expected income, what heads get, what's left;
  // each head's balance at its end; each target's month it's reached, looked for up to ten years ahead.
  async projection(
    hex: string,
    draft: string | null = null,
    today = localDay()
  ) {
    const ws = await this.open(hex);
    const all = this.modelsIn(ws);
    const w0 = this.wsFields(ws, all);
    const day = monthDays(w0);
    const now = monthStart(today, day);
    let [from, live, planned, v]: [
      string,
      Model[],
      Model[] | null,
      Awaited<ReturnType<Engine['draft']>> | null,
    ] = [now, all, null, null];
    if (draft) {
      v = await this.draft(hex, draft, null, today);
      from = v.month;
      const d = ws.entity('draft', wire.fromHex(draft))!.fields;
      const made = d.live
        ? all.find(m => m.id === wire.hex(readers.bytes(d.live)))
        : undefined;
      if (made) [live, planned] = [all.slice(0, all.indexOf(made)), all];
      else {
        const fields = this.modelFields(v, this.draftHeads(ws, draft), false);
        const base = modelAt(all, from);
        planned = modelsOf([
          ...ws
            .entities('model')
            .map(e => ({id: wire.hex(e.id), fields: e.fields})),
          {
            id: 'draft',
            fields: {
              ...fields,
              draft: wire.fromHex(draft),
              ...(base ? {base: wire.fromHex(base.id)} : {}),
            },
          },
        ]);
      }
    }
    const starts = [from];
    while (starts.length < 120) starts.push(nextStart(starts.at(-1)!, day));
    const shown = starts.slice(0, 12);
    const b = await this.budget(hex, today);
    const main = readers.opt(readers.str)(w0.currency) ?? null;
    const household = ws.state.kind === 'household';
    const home = b.heads
      .filter(h => h.kind === HOME_KIND && h.currency === main)
      .reduce((t, h) => t + (h.month?.given ?? 0), 0);
    const own = new Map(
      ws
        .entities('head')
        .filter(e => e.fields.kind !== HOME_KIND)
        .map(e => [wire.hex(e.id), e.fields])
    );
    const side = (models: Model[]) => {
      const months = this.allMonths(ws, today, true, models, starts.at(-1));
      const w = this.wsFields(ws, models);
      const rows = shown.map(s => {
        let given = home;
        for (const [hid, h] of own) {
          const m = months.get(hid)?.months.find(x => x.start === s);
          if (m)
            given +=
              h.currency === main
                ? m.given
                : (m.givenMain ?? headInMain(h, m.given));
        }
        const expected = household
          ? null
          : (readers.opt(readers.num)(
              wire
                .fieldsList(w.expected ?? [])
                .findLast(x => readers.str(x.from) <= s)?.amount
            ) ?? null);
        return {
          given,
          expected,
          left: expected === null ? null : expected - given,
        };
      });
      const balances = new Map(
        [...own.keys()].map(hid => [
          hid,
          shown.map(
            s => months.get(hid)?.months.find(x => x.start === s)?.left ?? null
          ),
        ])
      );
      const targets = new Map(
        [...own]
          .filter(([, h]) => h.kind === 'target')
          .map(([hid]) => {
            const list = (months.get(hid)?.months ?? []).filter(
              m => m.start >= now
            );
            const hit = list.find(
              m => (m.target ?? 0) > 0 && m.put >= m.target!
            );
            const short = list.find(m => m.ask === 'short');
            const stopped = months.get(hid)?.stop;
            return [
              hid,
              stopped && !stopped.open
                ? {stopped: monthName(stopped.from, day)}
                : hit
                  ? {reached: hit.name, target: hit.target}
                  : short
                    ? {short: short.name, need: short.need}
                    : {later: true},
            ];
          })
      );
      return {rows, balances, targets};
    };
    const a = side(live);
    const z = planned ? side(planned) : null;
    const heads = [...own]
      .filter(
        ([hid]) =>
          a.balances.get(hid)!.some(x => x !== null) ||
          z?.balances.get(hid)!.some(x => x !== null)
      )
      .map(([hid, h]) => ({
        id: hid,
        name: readers.str(h.name, 'name'),
        kind: readers.str(h.kind, 'kind'),
        currency: readers.str(h.currency, 'currency'),
        minor: readers.num(h.minor, 'minor'),
        group: wire.hex(readers.bytes(h.group)),
        live: a.balances.get(hid),
        draft: z?.balances.get(hid) ?? null,
      }));
    return {
      from,
      name: monthName(from, day),
      currency: main,
      minor: main ? minorUnits(main) : 2,
      household,
      draft: v ? {id: draft, reason: v.reason, live: !!v.live} : null,
      months: shown.map((s, i) => ({
        start: s,
        name: monthName(s, day),
        live: a.rows[i],
        draft: z?.rows[i] ?? null,
      })),
      heads,
      groups: ws
        .entities('group')
        .map(g => ({id: wire.hex(g.id), name: readers.str(g.fields.name)})),
      targets: heads
        .filter(h => h.kind === 'target')
        .map(h => ({
          id: h.id,
          name: h.name,
          currency: h.currency,
          minor: h.minor,
          live: a.targets.get(h.id),
          draft: z?.targets.get(h.id) ?? null,
        })),
    };
  }

  // What-if (15a): the scenarios, and "Now" (5a, PR 3): expected income this month, and each head's and group's money this
  // month in the main currency (8a). Each place's amount worked out against its scenario's income; what's left.
  async scenarios(hex: string, today = localDay()) {
    const ws = await this.open(hex);
    const b = await this.budget(hex, today);
    const w = this.wsFields(ws);
    const main = readers.opt(readers.str)(w.currency) ?? null;
    const now = this.nowPlaces(ws, b, main);
    const name = (k: string, id: string) =>
      readers.opt(readers.str)(ws.entity(k, wire.fromHex(id))?.fields.name) ??
      null;
    const list = ws.entities('scenario').map(({id, fields: s}) => {
      const places = placeAmounts(
        readers.num(s.income),
        wire.fieldsList(s.places).map(placeOut)
      );
      const total = places.reduce((t, p) => t + p.n, 0);
      return {
        id: wire.hex(id),
        name: readers.str(s.name, 'name'),
        income: readers.num(s.income, 'income'),
        places: places.map(p => ({...p, name: name(p.kind, p.id)})),
        total,
        left: readers.num(s.income) - total,
      };
    });
    const created = ws.creators('scenario');
    list.sort(
      (x, y) =>
        (created.get(x.id)?.seq ?? Infinity) -
        (created.get(y.id)?.seq ?? Infinity)
    );
    return {
      currency: main,
      minor: main ? minorUnits(main) : 2,
      household: ws.state.kind === 'household',
      now,
      scenarios: list,
      heads: b.heads
        .filter(h => h.kind !== HOME_KIND && !h.stopped)
        .map(h => ({id: h.id, name: h.name, group: h.group})),
      groups: b.groups
        .filter(g => g.heads.some(h => h.kind !== HOME_KIND && !h.stopped))
        .map(g => ({id: g.id, name: g.name})),
      accounts: ws
        .entities('account')
        .filter(x => !LOAN_TYPES.includes(readers.str(x.fields.type)))
        .map(x => ({id: wire.hex(x.id), name: readers.str(x.fields.name)})),
    };
  }

  // This month as it is: expected income, and each head's and group's money in the main currency.
  private nowPlaces(
    ws: Workspace,
    b: Budget,
    main: string | null
  ): {
    income: number;
    head: Record<string, number>;
    group: Record<string, number>;
  } {
    const w = this.wsFields(ws);
    const start = b.month?.start ?? '';
    const income =
      readers.opt(readers.num)(
        wire
          .fieldsList(w.expected ?? [])
          .findLast(x => readers.str(x.from) <= start)?.amount
      ) ?? 0;
    const head: Record<string, number> = {};
    const group: Record<string, number> = {};
    for (const h of b.heads) {
      if (h.kind === HOME_KIND || h.stopped || !h.month) continue;
      const n =
        h.currency === main
          ? h.month.given
          : (h.month.givenMain ?? headInMain(h, h.month.given));
      head[h.id] = n;
      const g = readers.str(h.group, 'group');
      group[g] = (group[g] ?? 0) + n;
    }
    return {income, head, group};
  }

  // A new scenario (5a, PR 3): a copy of now, a place for each group. Three at most (15a).
  async newScenario(hex: string, today = localDay()): Promise<string> {
    const ws = await this.open(hex);
    const list = ws.entities('scenario');
    if (list.length >= 3) throw new Error('Three at most: delete one first');
    const b = await this.budget(hex, today);
    const now = this.nowPlaces(
      ws,
      b,
      readers.opt(readers.str)(this.wsFields(ws).currency) ?? null
    );
    const id = f.newId();
    const names = new Set(list.map(s => s.fields.name));
    let n = list.length + 1;
    while (names.has(`Scenario ${n}`)) n++;
    await this.write(hex, 'scenario', id, 'create', {
      name: `Scenario ${n}`,
      income: now.income,
      places: Object.entries(now.group).map(([g, amount]) => ({
        group: wire.fromHex(g),
        amount,
      })),
    });
    return wire.hex(id);
  }

  // places: [{kind: "head" | "group" | "account", id, amount? | part? | rest?}].
  async saveScenario(
    hex: string,
    id: string,
    x: {name: string; income: number; places: Place[]}
  ): Promise<void> {
    await this.write(hex, 'scenario', wire.fromHex(id), 'update', {
      name: x.name,
      income: x.income,
      places: x.places.map(placeIn),
    });
  }

  async deleteScenario(hex: string, id: string): Promise<void> {
    await this.write(hex, 'scenario', wire.fromHex(id), 'delete', {});
  }

  // "Make a draft from this" (15a; 7a, PR 3): next month's draft, named as the scenario. A group's amount divides among its
  // heads as they get now; an account isn't a budget head, nor is a target's saving an amount, so neither is carried:
  // returned in skipped, for the screen to say. Expected income goes in as the draft's.
  async draftFromScenario(
    hex: string,
    id: string,
    today = localDay()
  ): Promise<{draft: string; skipped: string[]}> {
    const ws = await this.open(hex);
    const s = ws.entity('scenario', wire.fromHex(id))?.fields;
    if (!s) throw new Error("That scenario isn't here any more");
    const b = await this.budget(hex, today);
    if (!b.month) throw new Error("Set the month's day first");
    const main = readers.opt(readers.str)(this.wsFields(ws).currency) ?? null;
    const now = this.nowPlaces(ws, b, main);
    const places = placeAmounts(
      readers.num(s.income),
      wire.fieldsList(s.places).map(placeOut)
    );
    const heads = b.heads.filter(h => h.kind !== HOME_KIND && !h.stopped);
    const want = new Map<string, number>();
    const skipped: string[] = [];
    for (const p of places) if (p.kind === 'head') want.set(p.id, p.n);
    for (const p of places) {
      if (p.kind === 'account')
        skipped.push(
          readers.opt(readers.str)(
            ws.entity('account', wire.fromHex(p.id))?.fields.name
          ) ?? 'An account'
        );
      if (p.kind !== 'group') continue;
      const list = heads.filter(h => h.group === p.id && !want.has(h.id));
      const weight = (h: {id: string}) => now.head[h.id] ?? 0;
      const sum = list.reduce((t, h) => t + weight(h), 0);
      const cut = split(
        p.n,
        list.map(h => ({member: readers.str(h.id), part: sum ? weight(h) : 1}))
      ); // review A.6
      for (const h of list) want.set(h.id, cut.get(h.id) ?? 0);
    }
    const month = readers.str(b.month.nextStart);
    const draft = await this.startDraft(
      hex,
      month,
      clip(readers.str(s.name), NAME_MAX),
      today
    );
    for (const [hid, n] of want) {
      const h = heads.find(x => x.id === hid);
      if (!h) continue;
      if (h.kind === 'target') {
        skipped.push(h.name);
        continue;
      }
      const num = readers.opt(readers.num);
      const [amt, amtMain, every] = [
        num(h.amount, 'amount'),
        num(h.amount_main, 'amount_main'),
        num(h.every, 'every'),
      ];
      const inOwn =
        h.currency === main
          ? n
          : Math.round((n * (amt || 1)) / (amtMain || amt || 1));
      const amount =
        h.kind === 'yearly'
          ? inOwn * 12
          : h.kind === 'years'
            ? inOwn * 12 * (every || 2)
            : inOwn;
      const live = planAt(
        ws.entity('head', wire.fromHex(hid))!.fields,
        hid,
        this.modelsIn(ws),
        month
      );
      if (amount === live.amount) continue;
      await this.planHead(hex, draft, hid, {
        amount,
        ...(h.currency === main
          ? {}
          : {
              amount_main:
                h.kind === 'monthly'
                  ? n
                  : h.kind === 'yearly'
                    ? n * 12
                    : n * 12 * (every || 2),
            }),
      });
    }
    if (
      ws.state.kind !== 'household' &&
      readers.num(s.income) !== now.income &&
      readers.num(s.income) > 0
    )
      await this.editDraft(
        hex,
        draft,
        {expected: readers.num(s.income)},
        today
      );
    return {draft, skipped};
  }

  // Budget: groups with their heads, oldest first, each head with its months (months.ts) and what it has, in its own units.
  // Books' sum per currency: what the accounts hold (each loan from the day it was added: 1a), the heads, and what's left.
  // Targets waiting for an answer, oldest month first, then in the Budget's order.
  // Kept until any open workspace's records or outbox move, so the screen, its question and its stickers share one (review
  // C.4.2). Callers in the page get copies, by message.
  private budgets = new Map<
    string,
    {key: string; value: ReturnType<Engine['workBudget']>}
  >();
  private flowsKept = new WeakMap<
    Workspace,
    {v: number; flows: Map<string, Flow[]>}
  >();
  private accountsKept = new Map<
    string,
    {ws: Workspace; key: string; value: ReturnType<Engine['workAccounts']>}
  >();
  private analyticsKept = new Map<
    string,
    {key: string; value: ReturnType<Engine['workAnalytics']>}
  >(); // the last range asked for, per workspace
  async budget(hex: string, today = localDay()) {
    await this.open(hex);
    const key = `${today}|${[...this.workspaces].map(([h, w]) => `${h}:${w.version}:${w.appliedSeq}`).join(',')}`;
    const kept = this.budgets.get(hex);
    if (kept?.key === key) return kept.value;
    const value = this.workBudget(hex, today);
    this.budgets.set(hex, {key, value});
    value.catch(() => this.budgets.delete(hex));
    return value;
  }

  // Every budget head's months, the models applied (version 21): a head that stopped ends before its month; what it had
  // then carries into the heads that took over, by their parts (1a, 2a in PR 2), and its later entries count in the first
  // of them (3a); a closed one's are left for a head to be picked. A close that isn't at zero once its month has started
  // doesn't happen (5): the head goes on.
  private allMonths(
    ws: Workspace,
    today: string,
    ahead = false,
    models = this.modelsIn(ws),
    until?: string
  ): Map<
    string,
    {fields: wire.Fields; months: Month[]; stop: HeadStop | null}
  > {
    const day = monthDays(ws.record());
    const now = monthStart(today, day);
    const flows = this.headFlows(ws);
    const heads = new Map(
      ws
        .entities('head')
        .map(e => [
          wire.hex(e.id),
          headWithModels(e.fields, wire.hex(e.id), models),
        ])
    );
    const extra = new Map<string, Flow[]>(); // carried in, and entries counted here for a head that stopped
    const add = (hid: string, flow: Flow) =>
      extra.set(hid, [...(extra.get(hid) ?? []), flow]);
    const out = new Map<
      string,
      {fields: wire.Fields; months: Month[]; stop: HeadStop | null}
    >();
    const run = (hid: string, h: wire.Fields, stopAt?: string) =>
      headMonths(
        readHeadDef(h, stopAt || undefined),
        [...(flows.get(hid) ?? []), ...(extra.get(hid) ?? [])],
        day,
        today,
        ahead,
        until
      );
    const stopped = [...heads]
      .filter(([, h]) => h.stop)
      .toSorted(([, a], [, b]) =>
        readers
          .str(wire.fields(a.stop).from)
          .localeCompare(readers.str(wire.fields(b.stop).from))
      );
    for (const [hid, h] of stopped) {
      const s = wire.fields(h.stop, 'stop');
      const at = readers.str(s.from);
      const how = readers.str(s.how, 'how');
      const months = run(hid, h, at);
      const left = months.at(-1)?.left ?? 0;
      if (how === 'close' && left !== 0 && at <= now) {
        // not at zero on its month's first day: it stays open
        out.set(hid, {
          fields: h,
          months: run(hid, h),
          stop: {from: at, how: 'close', open: true, left},
        });
        continue;
      }
      const stopInto = wire.fieldsList(s.into ?? []).map(x => ({
        head: wire.hex(readers.bytes(x.head)),
        part: readers.num(x.part),
      }));
      const cut = split(
        left,
        stopInto.map((x, i) => ({member: String(i), part: x.part}))
      ); // largest remainder: never a −1 (review A.6)
      const shares = stopInto.map((x, i) => ({
        ...x,
        n: cut.get(String(i)) ?? 0,
      }));
      for (const x of shares)
        if (x.n) add(x.head, {date: at, type: 'carry', n: x.n});
      const first = monthStart(readers.str(h.from), day);
      const later = [
        ...(flows.get(hid) ?? []),
        ...(extra.get(hid) ?? []).filter(flow => flow.type !== 'carry'),
      ]; // what it took in goes on too: chains (review A.11)
      for (const flow of later)
        if (stopInto.length && flowMonth(flow.date, first, day) >= at)
          add(stopInto[0].head, flow);
      out.set(hid, {
        fields: h,
        months,
        stop: {from: at, how, into: shares, left, started: at <= now},
      });
    }
    for (const [hid, h] of heads)
      if (!out.has(hid))
        out.set(hid, {fields: h, months: run(hid, h), stop: null});
    return out;
  }

  private async workBudget(hex: string, today: string) {
    const ws = await this.open(hex);
    const live = ws.liveEntries();
    const models = this.modelsIn(ws);
    const w = this.wsFields(ws, models);
    const day = monthDays(w);
    const flows = this.headFlows(ws);
    const thisMonth = monthStart(today, day);
    const answered = this.draftAnswers(ws);
    const all = this.allMonths(ws, today, false, models);
    const nameOf = (h: string) =>
      readers.opt(readers.str)(
        ws.entity('head', wire.fromHex(h))?.fields.name
      ) ?? null;
    const heads = ws.entities('head').map(({id, fields: own}) => {
      const hid = wire.hex(id);
      const {fields, months, stop} = all.get(hid)!;
      const now = months.findLast(m => m.start <= today) ?? months[0] ?? null;
      // Where a head that stopped went, and what came in from those that stopped into this one (version 21).
      const came = [...all].flatMap(([src, x]) => {
        const y = x.stop?.into?.find(z => z.head === hid);
        return x.stop && y
          ? [
              {
                head: src,
                name: nameOf(src),
                from: x.stop.from,
                fromName: monthName(x.stop.from, day),
                started: x.stop.started,
                n: y.n,
              },
            ]
          : [];
      });
      // As this month's model plans it, and the latest model from this month on that changes it ("From January", 10a).
      const {plans: _p, stop: _s, ...rest} = fields;
      const at =
        own.kind === HOME_KIND
          ? {}
          : planOnly(
              modelAt(
                models.filter(m => m.heads[hid]),
                thisMonth
              )?.heads[hid] ?? {}
            );
      const next = models.findLast(
        m => m.from >= thisMonth && m.changed.includes(hid)
      );
      const a = answered.get(hid);
      const out = headOut({
        ...rest,
        ...at,
        ...(at.shares ? {shares: own.shares} : {}),
      });
      const extra: HeadExtra = {}; // set below: a Home head's view and a long-term head's holding
      const view = merged(merged({id: hid}, out), {
        name: readers.str(out.name, 'name'),
        kind: readers.str(out.kind, 'kind'),
        currency: readers.str(out.currency, 'currency'),
        minor: readers.num(out.minor, 'minor'),
        group: readers.str(out.group, 'group'),
        household: readers.opt(readers.str)(out.household, 'household'),
        months,
        month: now,
        balance: months.at(-1)?.left ?? 0,
        used: flows.has(hid),
        stop: stop
          ? {
              ...stop,
              name: monthName(stop.from, day),
              into: (stop.into ?? []).map(x => ({
                ...x,
                name: nameOf(x.head),
              })),
            }
          : null,
        stopped: !!stop && !stop.open && stop.from <= thisMonth,
        came,
        planned: next
          ? merged(
              merged(
                {
                  from: next.from,
                  name: monthName(next.from, day),
                  reason: next.reason,
                  note: readers.opt(readers.str)(next.heads[hid].note) ?? null,
                },
                idsOut(planOnly(next.heads[hid]))
              ),
              next.heads[hid].shares
                ? {shares: sharesOut(wire.fieldsList(next.heads[hid].shares))}
                : {}
            )
          : null,
        answeredIn:
          a && a.month > thisMonth
            ? {draft: a.draft, reason: a.reason, name: monthName(a.month, day)}
            : null,
      });
      return Object.assign(view, extra);
    });
    for (const h of heads)
      if (h.kind === HOME_KIND && h.household)
        Object.assign(
          h,
          await this.homeHeadView(ws, {id: h.id, household: h.household}, today)
        );
    const household =
      ws.state.kind === 'household' ? this.homeCheck(ws, today) : null;
    const sums: Record<
      string,
      {inAccounts: number; heads: number; notYetGiven: number; loans: boolean}
    > = {};
    const sum = (c: string) =>
      (sums[c] ??= {inAccounts: 0, heads: 0, notYetGiven: 0, loans: false});
    const moved = new Map<string, number>();
    for (const e of live) {
      for (const [a, n] of effects(e.type, e.fields)) {
        if (
          e.type === 'emi' &&
          emiPaid(e.fields) &&
          wire.equal(a, readers.bytes(e.fields.loan))
        )
          continue; // gone, as its head counts it
        moved.set(wire.hex(a), (moved.get(wire.hex(a)) ?? 0) + n);
      }
    }
    for (const {id, fields: a} of ws.entities('account')) {
      const loan = LOAN_TYPES.includes(readers.str(a.type));
      sum(readers.str(a.currency)).inAccounts +=
        (loan ? 0 : readers.num(a.opening)) + (moved.get(wire.hex(id)) ?? 0);
      if (loan) sum(readers.str(a.currency)).loans = true;
    }
    for (const h of heads) if (!h.stopped) sum(h.currency).heads += h.balance; // a stopped head's money went on (1a, PR 2)
    for (const x of Object.values(sums)) x.notYetGiven = x.inAccounts - x.heads;
    const groups = ws.entities('group').map(({id, fields}) =>
      merged(merged({id: wire.hex(id)}, fields), {
        name: readers.str(fields.name, 'name'),
        heads: heads.filter(h => h.group === wire.hex(id)),
      })
    );
    const order = groups.flatMap(g => g.heads);
    // A target answered in a draft for a later month isn't asked again (1a); the month it was asked gets nothing (1b).
    const waiting = order
      .flatMap((h, i) =>
        h.months
          .filter(m => m.ask && !((answered.get(h.id)?.month ?? '') > m.start))
          .map(m => ({head: h.id, i, ...m}))
      )
      .toSorted((a, b) => a.start.localeCompare(b.start) || a.i - b.i);
    // The heads of your own latest spends and refunds, newest first; unsent ones (no creator yet) are yours and newest.
    const creators = {
      spend: ws.creators('spend'),
      refund: ws.creators('refund'),
    };
    const made = live
      .filter(e => (e.type === 'spend' || e.type === 'refund') && e.fields.head)
      .map(e => ({
        head: wire.hex(readers.bytes(e.fields.head)),
        c: (e.type === 'spend' ? creators.spend : creators.refund).get(
          wire.hex(e.id)
        ),
      }));
    const recent = [
      ...new Set(
        made
          .filter(({c}) => !c || wire.hex(c.author) === this.userHex)
          .toSorted((a, b) => (b.c?.seq ?? Infinity) - (a.c?.seq ?? Infinity))
          .map(x => x.head)
      ),
    ];
    const start = monthStart(today, day);
    this.longTerm(ws, heads, w.month_day === undefined ? null : start);
    const toMove = order.flatMap(h =>
      h.holding && h.holding.toMove > 0
        ? [
            {
              head: h.id,
              name: h.name,
              currency: h.currency,
              minor: h.minor,
              ...h.holding,
            },
          ]
        : []
    );
    return {
      groups,
      heads,
      sums,
      recent,
      waiting,
      monthDay: w.month_day === undefined ? null : day,
      toMove,
      days: w.month_day === undefined ? null : this.dayView(ws, today),
      notMatching: order.flatMap(h =>
        h.holding && h.holding.gap !== 0
          ? [
              {
                head: h.id,
                name: h.name,
                currency: h.currency,
                minor: h.minor,
                ...h.holding,
              },
            ]
          : []
      ),
      income: this.income(
        ws,
        heads.map((h): IncomeHead => ({
          currency: h.currency,
          kind: h.kind,
          amount: readers.opt(readers.num)(h.amount, 'amount'),
          target: readers.opt(readers.num)(h.target, 'target'),
          amount_main: readers.opt(readers.num)(h.amount_main, 'amount_main'),
          months: h.months,
        })),
        day,
        today,
        household?.forIncome
      ), // your Home head's share counts as given (8a)
      home: household ? {month: household.month, ask: household.ask} : null,
      month: w.month_day
        ? {
            start,
            name: monthName(start, day),
            next: monthName(nextStart(start, day), day),
            nextStart: nextStart(start, day),
            ...dayOf(today, day),
          }
        : null,
      // Budget models from this month on, for "From January: Salary hike" (10a), and drafts not yet live (11b).
      planned: models
        .filter(m => m.from >= start)
        .map(m => ({
          from: m.from,
          name: monthName(m.from, day),
          reason: m.reason,
          changes: m.changed.length,
        })),
      drafts: ws
        .entities('draft')
        .filter(d => !d.fields.live)
        .map(d => ({
          id: wire.hex(d.id),
          month: readers.str(d.fields.month, 'month'),
          reason: readers.str(d.fields.reason, 'reason'),
        })),
      ratio: wire.fieldsList(w.ratio ?? []).map(r => ({
        from: readers.str(r.from, 'from'),
        shares: sharesOut(wire.fieldsList(r.shares)),
      })),
    };
  }

  // Where each long-term head's money sits (build.md, Long-term money; version 10): its accounts and what each holds, its gap,
  // this month's amount to move, and the accounts Record transfer fills in (19a, 6a, 7b). Set on each head as `holding`.
  private longTerm(
    ws: Workspace,
    heads: Array<{
      id: string;
      kind: string;
      stopped: boolean;
      balance: number;
      month: Month | null;
      holding?: Holding;
    }>,
    start: string | null
  ): void {
    const account = (id: Bytes) => ws.entity('account', id)?.fields;
    const head = (id: Bytes) => ws.entity('head', id)?.fields;
    const totals = ws.holdings();
    const last = new Map<
      string,
      {date: string; from: string; to: string | null}
    >();
    const moved = new Map<string, number>();
    for (const {fields: t} of ws.entities('transfer')) {
      if (t.head === undefined) continue;
      const h = wire.hex(readers.bytes(t.head));
      const effs = heldEffects('transfer', t, account, head);
      const to = effs.find(
        ([a, , n]) => n > 0 && wire.equal(a, readers.bytes(t.to))
      );
      if (readers.str(t.date) >= (last.get(h)?.date ?? ''))
        last.set(h, {
          date: readers.str(t.date),
          from: wire.hex(readers.bytes(t.from)),
          to: to ? wire.hex(to[0]) : null,
        });
    }
    for (const x of totals.applied ?? [])
      if (start && x.type === 'transfer' && x.date >= start)
        moved.set(x.head, (moved.get(x.head) ?? 0) + x.n);
    for (const h of heads) {
      if (!LONG_KINDS.includes(h.kind) || h.stopped) continue;
      const rows = [...totals]
        .filter(([k, n]) => n !== 0 && k.endsWith(h.id))
        .map(([k, n]) => ({account: k.slice(0, 32), n}));
      const named = (id: string) =>
        readers.str(account(wire.fromHex(id))?.name);
      const x = headHeld(
        h.balance,
        start ? h.month : null,
        rows,
        moved.get(h.id) ?? 0
      );
      const to = into(rows, last.get(h.id)?.to ?? null);
      h.holding = {
        ...x,
        into: to,
        intoName: to ? named(to) : null,
        from: last.get(h.id)?.from ?? null,
        rows: rows.map(r => ({
          ...r,
          name: named(r.account),
          closed: account(wire.fromHex(r.account))?.closed === true,
        })),
        starts: ws
          .entities('held')
          .filter(e => wire.hex(readers.bytes(e.fields.head)) === h.id)
          .map(e => ({
            id: wire.hex(e.id),
            account: wire.hex(readers.bytes(e.fields.account)),
            name: named(wire.hex(readers.bytes(e.fields.account))),
            amount: readers.num(e.fields.amount, 'amount'),
          })),
        accounts: ws
          .entities('account')
          .filter(
            a =>
              a.fields.closed !== true &&
              canHold(a.fields, head(wire.fromHex(h.id)))
          )
          .map(a => ({
            id: wire.hex(a.id),
            name: readers.str(a.fields.name, 'name'),
          })),
      };
    }
  }

  // Your own books' income check (build.md, Income), once expected income is set: this month's figures, and each ended month
  // whose leftover (what came in less what budget heads got) is above zero and has no account yet, oldest first.
  // A household's (answer 7c): expected income is what members are expected to hand over, and what came in counts what
  // they handed over as well as its income.
  private income(
    ws: Workspace,
    heads: IncomeHead[],
    day: Day,
    today: string,
    home?: HomeIncome
  ) {
    const w = this.wsFields(ws);
    const expected =
      home?.expected ??
      wire.fieldsList(w.expected ?? [], 'expected').map(x => ({
        from: readers.str(x.from, 'from'),
        amount: readers.num(x.amount, 'amount'),
      }));
    const main = readers.opt(readers.str)(w.currency);
    if (!expected.length || !main) return null;
    const asMain = (currency: unknown, x: wire.Fields) =>
      inMain(currency, main, readers.num(x.amount), x.amount_main);
    const moves = ws
      .entities('move')
      .filter(({fields: m}) => !m.from !== !m.to)
      .map(({fields: m}) => ({
        date: readers.str(m.date),
        n:
          (m.to ? 1 : -1) *
          asMain(
            ws.entity('head', readers.bytes(m.to ?? m.from))?.fields.currency,
            m
          ),
      }));
    const came = ws
      .liveEntries()
      .filter(e => e.type === 'income')
      .map(e => ({
        date: readers.str(e.fields.date),
        n: asMain(
          ws.entity('account', readers.bytes(e.fields.account))?.fields
            .currency,
          e.fields
        ),
      }))
      .concat(
        ws
          .entities('emi')
          .filter(e => !emiPaid(e.fields))
          .map(e => ({
            date: readers.str(e.fields.date),
            n: this.emiIncome(ws, e.fields, main),
          }))
      )
      .concat(home?.came ?? []);
    const months = incomeMonths(expected, main, heads, moves, came, day, today);
    const answered = new Set(
      ws.entities('leftover').map(l => readers.str(l.fields.month))
    );
    const now = monthStart(today, day);
    const waiting = months
      .filter(
        m => m.start < now && m.cameIn > m.given && !answered.has(m.start)
      )
      .map(m => ({start: m.start, name: m.name, amount: m.cameIn - m.given}));
    return months.length
      ? {currency: main, from: expected[0].from, month: months.at(-1)!, waiting}
      : null; // none: set from a month ahead of this clock
  }

  // Your Home head (build.md, Your Home head): its household, your part when every one of its heads follows its ratio,
  // this month's share by head, and whether you've left it.
  private async homeHeadView(
    ws: Workspace,
    h: {id: string; household: string},
    today: string
  ): Promise<HomeView> {
    const share = ws
      .entities('share')
      .filter(
        x =>
          wire.hex(readers.bytes(x.fields.head)) === h.id &&
          readers.str(x.fields.month) <= today
      )
      .toSorted((a, b) =>
        readers.str(a.fields.month).localeCompare(readers.str(b.fields.month))
      )
      .at(-1)?.fields;
    // left: when you left or were removed, as the server tells you alone (answer 24); null while you're a member.
    const gone = (this.lastMe?.left ?? []).find(
      x => wire.hex(f.uuidBytes(x.id)) === h.household
    );
    const out: HomeView = {
      share: share
        ? {
            month: readers.str(share.month, 'month'),
            amount: readers.num(share.amount, 'amount'),
            heads: wire.fieldsList(share.heads, 'heads').map(x => ({
              name: readers.str(x.name, 'name'),
              amount: readers.num(x.amount, 'amount'),
            })),
          }
        : null,
      part: null,
      left: gone ? {at: gone.at, removed: gone.removed} : null,
    };
    if (gone || this.workspaceStatus(h.household) !== 'ok') return out;
    const home = await this.open(h.household);
    const w = this.wsFields(home);
    const own = home
      .entities('head')
      .some(x => Array.isArray(x.fields.shares) && x.fields.shares.length);
    const ratio = wire.fieldsList(w.ratio ?? []);
    const end = nextStart(monthStart(today, monthDays(w)), monthDays(w));
    const now = ratio.findLast(r => readers.str(r.from) < end) ?? ratio[0];
    // No ratio: the first member has it all, as partsFor() writes the shares (review C.2.11), not you.
    if (!own)
      out.part = now
        ? (readers.opt(readers.num)(
            wire
              .fieldsList(now.shares)
              .find(x => wire.hex(readers.bytes(x.member)) === this.userHex)
              ?.part
          ) ?? 0)
        : firstMember(home) === this.userHex
          ? SHARES
          : 0;
    return out;
  }

  // An EMI received's interest, in the main currency (7a).
  private emiIncome(ws: Workspace, e: wire.Fields, main: string): number {
    return inMain(
      this.accountCurrency(ws, readers.bytes(e.account)),
      main,
      emiInterest(e),
      e.amount_main
    );
  }

  // What members handed a household (build.md, Home's income check), in its main currency, signed as given: transfers from
  // an account a member lets it use, its spends and refunds paid from one, and its income marked as theirs. kind: what it was.
  private handedOver(
    ws: Workspace,
    main: string | null
  ): Array<{date: string; member: string; n: number; kind: string}> {
    const ctx = ws.context();
    const currencies = new Map<string, string | null>(); // each account's, looked up once
    const currencyOf = (a: Bytes) => {
      const k = wire.hex(a);
      if (!currencies.has(k)) currencies.set(k, this.accountCurrency(ws, a));
      return currencies.get(k)!;
    };
    const heads = new Map(
      ws.entities('head').map(h => [wire.hex(h.id), h.fields])
    );
    const out: Array<{date: string; member: string; n: number; kind: string}> =
      [];
    for (const e of ws.liveEntries()) {
      const date = readers.str(e.fields.date);
      if (e.type === 'transfer') {
        const [[a, na], [b, nb]] = effects('transfer', e.fields);
        for (const [mine, theirs, nTheirs] of [
          [a, b, nb],
          [b, a, na],
        ] as Array<[Bytes, Bytes, number]>) {
          const m = ctx.member(mine);
          if (!m || ctx.member(theirs)) continue;
          const [from, to] = [
            currencyOf(readers.bytes(e.fields.from)),
            currencyOf(readers.bytes(e.fields.to)),
          ];
          const n =
            Math.sign(nTheirs) *
            entryInMain('transfer', e.fields, from, main, to); // review A.10
          if (n)
            out.push({date, member: wire.hex(m.owner), n, kind: 'transfer'});
        }
      } else if (e.type === 'spend' || e.type === 'refund') {
        const m = ctx.member(readers.bytes(e.fields.account));
        if (!m) continue;
        const head = e.fields.head
          ? (heads.get(wire.hex(readers.bytes(e.fields.head))) ??
            ws.entity('head', readers.bytes(e.fields.head))?.fields)
          : undefined; // a deleted one too
        const n = entryInMain(
          e.type,
          e.fields,
          currencyOf(readers.bytes(e.fields.account)),
          main,
          readers.opt(readers.str)(head?.currency)
        ); // review A.10
        if (n)
          out.push({
            date,
            member: wire.hex(m.owner),
            n: e.type === 'spend' ? n : -n,
            kind: e.type,
          });
      } else if (e.type === 'income' && e.fields.whose) {
        const n = inMain(
          currencyOf(readers.bytes(e.fields.account)),
          main,
          readers.num(e.fields.amount),
          e.fields.amount_main
        );
        if (n)
          out.push({
            date,
            member: wire.hex(readers.bytes(e.fields.whose)),
            n,
            kind: 'income',
          });
      } else if (e.type === 'emi' && e.fields.whose && main) {
        // an EMI received: its interest, as income
        const n = this.emiIncome(ws, e.fields, main);
        if (n)
          out.push({
            date,
            member: wire.hex(readers.bytes(e.fields.whose)),
            n,
            kind: 'income',
          });
      }
    }
    return out;
  }

  // A household's check (answers 7b, 7c, 7d and 12): each member's share this month, what they've handed over, what's carried
  // and what's to go; the figures its own income check uses; and the ratio question when members have changed.
  private homeCheck(ws: Workspace, today: string) {
    const {shares, day, main, members} = this.homeShares(ws, today);
    const handed = this.handedOver(ws, main);
    const h = handing(shares, handed, members, day, today);
    const name = (u: string) =>
      readers.opt(readers.str)(
        ws.entity('profile', wire.fromHex(u))?.fields.name
      ) ?? null;
    const expected = new Map<string, number>();
    for (const m of shares)
      for (const s of m.byMember.values())
        expected.set(m.start, (expected.get(m.start) ?? 0) + s.main);
    return {
      month: {
        start: h.start,
        name: h.name,
        members: h.byMember.map(x => ({
          ...x,
          name: name(x.member),
          left: !members.includes(x.member),
          me: x.member === this.userHex,
        })),
      },
      ask: this.ratioAsk(ws, today, members),
      forIncome: {
        expected: [...expected]
          .toSorted(([a], [b]) => a.localeCompare(b))
          .map(([from, amount]) => ({from, amount})),
        came: handed
          .filter(x => x.kind !== 'income')
          .map(x => ({date: x.date, n: x.n})), // income is counted already
      } satisfies HomeIncome,
    };
  }

  // When someone has joined or left since the ratio that applies now, earners are asked for the next month's (answers 6a,
  // 6b, 6c, 11): Home's ratio, and each budget head with its own shares that no longer covers every member.
  private ratioAsk(ws: Workspace, today: string, members: string[]) {
    const models = this.modelsIn(ws);
    const w = this.wsFields(ws, models);
    const heads = this.modelHeads(ws, models).filter(
      x => x.fields.kind !== HOME_KIND
    );
    if (!heads.length) return null;
    const day = monthDays(w);
    const same = (list: string[]) =>
      list.length === members.length && list.every(m => members.includes(m));
    const ratio = wire.fieldsList(w.ratio ?? []);
    const now = ratio.length
      ? sharesOut(wire.fieldsList(ratio.at(-1)!.shares))
      : [{member: firstMember(ws), part: SHARES}];
    const inRatio = now.map(x => readers.str(x.member));
    const own = heads
      .filter(x => Array.isArray(x.fields.shares) && x.fields.shares.length)
      .map(({id, fields: x}) => {
        const latest =
          wire.fieldsList(x.reshared ?? []).at(-1)?.shares ?? x.shares;
        return {
          id: wire.hex(id),
          name: readers.str(x.name, 'name'),
          shares: sharesOut(wire.fieldsList(latest)),
        };
      })
      .filter(x => !same(x.shares.map(y => y.member)));
    // Already answered in a draft not yet live (18b): not asked again.
    const pending = ws.entities('draft').filter(d => !d.fields.live);
    const covers = (shares: wire.Value | undefined) =>
      Array.isArray(shares) &&
      shares.length > 0 &&
      same(sharesOut(wire.fieldsList(shares)).map(y => y.member));
    const ratioDone =
      same(inRatio) || pending.some(d => covers(d.fields.ratio));
    const left = own.filter(
      x =>
        !pending.some(d =>
          covers(
            ws.entity('draft_head', f.draftHeadId(d.id, wire.fromHex(x.id)))
              ?.fields.shares
          )
        )
    );
    if (ratioDone && !left.length) return null;
    return {
      from: nextStart(monthStart(today, day), day),
      until: now,
      heads: left,
      joined: ratioDone ? [] : members.filter(m => !inRatio.includes(m)),
      left: ratioDone ? [] : inRatio.filter(m => !members.includes(m)),
    };
  }

  // What each live spend, refund and move adds to its heads, on its date, by head.
  // Kept until anything changes: a household's budget asked for it three times (review C.4.14). Read, never changed.
  private headFlows(ws: Workspace): Map<string, Flow[]> {
    const kept = this.flowsKept.get(ws);
    if (kept?.v === ws.version) return kept.flows;
    const flows = this.workFlows(ws);
    this.flowsKept.set(ws, {v: ws.version, flows});
    return flows;
  }

  private workFlows(ws: Workspace): Map<string, Flow[]> {
    const flows = new Map<string, Flow[]>();
    for (const e of [
      ...ws.liveEntries(),
      ...ws.entities('move').map(m => ({type: 'move', ...m})),
    ]) {
      for (const [h, n] of headEffects(e.type, e.fields)) {
        const k = wire.hex(h);
        if (!flows.has(k)) flows.set(k, []);
        flows.get(k)!.push({date: readers.str(e.fields.date), type: e.type, n});
      }
    }
    for (const {fields: x} of ws.entities('share')) {
      // a Home head's month money (version 9)
      const k = wire.hex(readers.bytes(x.head));
      if (!flows.has(k)) flows.set(k, []);
      flows.get(k)!.push({
        date: readers.str(x.month),
        type: 'share',
        n: readers.num(x.amount),
        ...(x.amount_main === undefined
          ? {}
          : {main: readers.num(x.amount_main)}),
      });
    }
    return flows;
  }

  // An account's entries, newest first by their own date, with what each added to it.
  async accountEntries(hex: string, accountId: string) {
    const ws = await this.open(hex);
    const account = wire.fromHex(accountId);
    const rows = ws
      .liveEntries()
      .flatMap(e =>
        effects(e.type, e.fields)
          .filter(([a]) => wire.equal(a, account))
          .map(([, n]) => merged(this.entryJson(ws, e.type, e.id), {moved: n}))
      )
      .toSorted(byDateDesc)
      .map(r => {
        // Its last edit, so an entry changed since the account balanced can say who changed it, and when.
        const c = ws.lastChangeAfter(r.type, wire.fromHex(r.id), 0); // a live entry's last is an update: a delete would end it
        const changed: {
          changedSeq?: number;
          changedBy?: string;
          changedAt?: number;
        } = c
          ? {changedSeq: c.seq, changedBy: wire.hex(c.author), changedAt: c.at}
          : {};
        return merged(r, changed);
      });
    const names = await this.nameMap(
      hex,
      ws,
      new Set(
        rows.flatMap(r => [r.by, r.changedBy]).filter((x): x is string => !!x)
      )
    );
    return rows.map(r =>
      merged(r, {
        byName: (r.by && names[r.by]?.name) ?? null,
        byIsUsername: !!(r.by && names[r.by]?.username),
        changedByName: (r.changedBy && names[r.changedBy]?.name) ?? null,
        changedByIsUsername: !!(r.changedBy && names[r.changedBy]?.username),
      })
    );
  }

  // A budget head's spends, refunds and moves, newest first by their own date, with what each added to it.
  // Those dated after a head stopped count in the first head that took over, and say where they were (3a, PR 2).
  headEntries(
    hex: string,
    headId: string,
    today = localDay()
  ): ReturnType<Engine['headRows']> {
    return this.headRows(hex, headId, today);
  }

  // keep: which entries to make rows of, judged on their fields first, so a month's rows don't cost the head's (review C.4.4).
  private async headRows(
    hex: string,
    headId: string,
    today: string,
    keep: (type: string, x: wire.Fields) => boolean = () => true
  ) {
    const ws = await this.open(hex);
    const countsIn = this.countsIn(
      ws,
      await this.budget(hex, today),
      monthDays(ws.record())
    );
    const rows = [
      ...ws.liveEntries(),
      ...ws.entities('move').map(m => ({type: 'move', ...m})),
    ]
      .filter(e => keep(e.type, e.fields))
      .flatMap(e =>
        headEffects(e.type, e.fields)
          .filter(
            ([h]) =>
              countsIn(wire.hex(h), readers.str(e.fields.date)) === headId
          )
          .map(([h, n]) => {
            const was: {wasHead?: string | null} =
              wire.hex(h) !== headId
                ? {
                    wasHead:
                      readers.opt(readers.str)(
                        ws.entity('head', h)?.fields.name
                      ) ?? null,
                  }
                : {};
            return merged(
              merged(this.entryJson(ws, e.type, e.id), {moved: n}),
              was
            );
          })
      )
      .toSorted(byDateDesc);
    const names = await this.nameMap(
      hex,
      ws,
      new Set(rows.flatMap(r => (r.by ? [r.by] : [])))
    );
    return rows.map(r =>
      merged(r, {
        byName: (r.by && names[r.by]?.name) ?? null,
        byIsUsername: !!(r.by && names[r.by]?.username),
      })
    );
  }

  // An entry as the screens read it: ids as hex, with who added it and when. A deleted one keeps its last fields.
  private entryJson(ws: Workspace, type: string, id: Bytes) {
    const e = ws.entity(type, id);
    const made = ws.creator(type, id);
    const name = (k: string) =>
      e?.fields[k]
        ? this.accountName(ws, readers.bytes(e.fields[k]))
        : undefined;
    const head = (k: string) =>
      e?.fields[k]
        ? (readers.opt(readers.str)(
            ws.entity('head', readers.bytes(e.fields[k]))?.fields.name
          ) ?? null)
        : undefined;
    return merged(merged({type, id: wire.hex(id)}, idsOut(e?.fields ?? {})), {
      deleted: !!e?.deleted,
      by: made ? wire.hex(made.author) : null,
      at: made?.at ?? null,
      seq: made?.seq ?? 0,
      fromName: type === 'move' ? head('from') : name('from'),
      toName: type === 'move' ? head('to') : name('to'),
      accountName: name('account'),
      headName: head('head'),
      loanName: name('loan'),
      unsent: !!e?.pending,
    });
  }

  // The Log (build.md, Step 2): each accepted change, and members joining, leaving and changing role, newest first.
  // A change's row carries the entity as it left it, and what the fields it set were before. The screens word, filter
  // and search the rows. ponytail: every row at once; page here if logs grow past a few thousand rows.
  async log(hex: string, today = localDay()) {
    const ws = await this.open(hex);
    const day = monthDays(ws.record());
    const now = new Map<string, wire.Fields>(); // entity key -> its fields so far
    const made = new Map<string, {by: string; at: number}>(); // entity key -> who added it, and when
    const gone = new Set<string>();
    const rows: LogRow[] = [];
    const sentRows = ws.db
      .selectObjects(
        "select seq, author, entity_type, entity_id, action, payload, client_time from changes where verdict = 'accept' order by seq"
      )
      .map(r => ({
        seq: readers.num(r.seq, 'seq'),
        author: readers.bytes(r.author, 'author'),
        entity_type: readers.str(r.entity_type, 'entity_type'),
        entity_id: readers.bytes(r.entity_id, 'entity_id'),
        action: readers.str(r.action, 'action'),
        payload: readers.nullable(readers.bytes)(r.payload, 'payload'),
        client_time: readers.num(r.client_time, 'client_time'),
        unsent: false,
      }));
    // This device's unsent changes follow, as if sent, with "Not sent yet" in place of who made them (build.md, Offline).
    const author = this.me().userId; // once, not per row (review C.4.10)
    const unsentRows = ws.unsent().map((p, i) => ({
      seq: ws.appliedSeq + i + 1,
      author,
      entity_type: p.entity_type,
      entity_id: p.entity_id,
      action: p.action,
      payload: p.payload,
      client_time: p.client_time,
      unsent: true,
    }));
    const flows = new Map<string, Map<string, Flow[]>>(); // head -> entry key -> what the entry adds to it, for the "went over" rows (build.md, Months)
    // Each head's months below zero after the last change that touched it, reused as the next one's "before" (review C.4.1).
    const lastUnder = new Map<string, Map<string, number>>();
    const madeLive: Array<{id: string; fields: wire.Fields}> = []; // models so far, as each month read them then
    let models: Model[] = [];
    // Each head's flows summed by month and kind, kept up to date entry by entry: headMonths adds them up the same way,
    // so a change costs a pass over months, not over every entry (review C.4.2).
    const ledger = new Map<string, Map<string, Flow>>();
    const monthOf = new Map<string, string>();
    const post = (h: string, list: Flow[], sign: 1 | -1) => {
      let l = ledger.get(h);
      if (!l) ledger.set(h, (l = new Map()));
      for (const flow of list) {
        let m = monthOf.get(flow.date);
        if (m === undefined)
          monthOf.set(flow.date, (m = monthStart(flow.date, day)));
        const k = `${m}|${flow.type}|${flow.type === 'move' && flow.n < 0 ? '-' : '+'}`; // a move's sign says in or out
        const x = l.get(k);
        if (x) x.n += sign * flow.n;
        else l.set(k, {date: m, type: flow.type, n: sign * flow.n});
      }
    };
    const under = (h: string) => {
      // the months a head ends below zero, each month's money counted, those ahead too
      const def = now.get(`head:${h}`);
      if (!def?.from) return new Map<string, number>();
      const ms = headMonths(
        readHeadDef(headWithModels(def, h, models)),
        [...(ledger.get(h)?.values() ?? [])],
        day,
        today,
        true
      );
      return new Map(ms.filter(m => m.left < 0).map(m => [m.start, -m.left]));
    };
    for (const c of [...sentRows, ...unsentRows]) {
      const type = c.entity_type;
      const key = `${type}:${wire.hex(c.entity_id)}`;
      if (c.action === 'create' && now.has(key)) continue; // a create for one that exists is accepted but ignored
      const sent = c.payload ? wire.decode(c.payload) : {};
      const before = now.get(key) ?? {};
      if (type === 'profile') {
        // Display names change in Members. A shared account gets rows when it's shared, stopped or renamed.
        now.set(key, {...before, ...sent});
        for (const x of wire.fieldsList(sent.accounts ?? [])) {
          const b = wire
            .fieldsList(before.accounts ?? [])
            .find(y => wire.equal(readers.bytes(y.id), readers.bytes(x.id)));
          const action =
            !b || (b.stopped && !x.stopped)
              ? 'share'
              : !b.stopped && x.stopped
                ? 'stop'
                : b.name !== x.name
                  ? 'rename'
                  : null;
          if (action)
            rows.push({
              seq: c.seq,
              at: c.client_time,
              by: wire.hex(c.author),
              type: 'shared',
              id: wire.hex(readers.bytes(x.id)),
              action,
              fields: idsOut({name: x.name}),
              was: b ? idsOut({name: b.name}) : {},
              changed: [],
            });
        }
        continue;
      }
      const was =
        c.action === 'update'
          ? Object.fromEntries(
              Object.keys(sent)
                .filter(k => k in before)
                .map(k => [k, before[k]])
            )
          : {};
      const after = {...before, ...sent};
      now.set(key, after);
      if (c.action === 'create' && !made.has(key))
        made.set(key, {by: wire.hex(c.author), at: c.client_time});
      if (
        type === 'draft' ||
        type === 'draft_head' ||
        type === 'scenario' ||
        type === 'view'
      )
        continue; // earners' planning, not the Log's (4a; 15a); saved views
      if (type === 'model') {
        madeLive.push({id: wire.hex(c.entity_id), fields: after});
        models = modelsOf(madeLive);
        for (const h of Object.keys(wire.fields(after.heads)))
          lastUnder.delete(h);
      }
      const shown =
        type === 'leftover'
          ? {...after, name: monthName(readers.str(after.month), day)}
          : type === 'model'
            ? {
                ...after,
                name: monthName(readers.str(after.from), day),
                changes: wire.list(after.changed).length,
                heads: {},
              }
            : after;
      const folded = c.action === 'create' && after.import !== undefined; // one row for an import, not one per entry (2a)
      if (!folded)
        rows.push({
          seq: c.seq,
          at: c.client_time,
          by: wire.hex(c.author),
          type,
          id: wire.hex(c.entity_id),
          action: c.action,
          fields: idsOut(shown),
          was: idsOut(was),
          changed: Object.keys(sent),
          key,
          unsent: c.unsent,
        });
      // A change that leaves a month of a budget head below zero, that wasn't before, gets a row nobody made just above it,
      // with the first such month's amount: its own month, or a later one its carry-over reaches.
      if (type === 'head') lastUnder.delete(wire.hex(c.entity_id)); // its amount or kind may have changed
      const touched = new Set(
        [
          ...(c.action === 'create' ? [] : headEffects(type, before)),
          ...(c.action === 'delete' ? [] : headEffects(type, after)),
        ].map(([h]) => wire.hex(h))
      );
      for (const h of touched) {
        const prior = lastUnder.get(h) ?? under(h);
        const mine = flows.get(h) ?? new Map<string, Flow[]>();
        const add =
          c.action === 'delete'
            ? []
            : headEffects(type, after).filter(([x]) => wire.hex(x) === h);
        const list = add.map(([, n]) => ({
          date: readers.str(after.date),
          type,
          n,
        }));
        post(h, mine.get(key) ?? [], -1);
        post(h, list, 1);
        mine.set(key, list);
        flows.set(h, mine);
        const next = under(h);
        lastUnder.set(h, next);
        const first = [...next].find(([m]) => !prior.has(m));
        if (first)
          rows.push({
            seq: c.seq + 0.5,
            at: c.client_time,
            by: null,
            type: 'over',
            id: h,
            action: 'over',
            fields: {head: h, amount: first[1]},
            changed: [],
            unsent: c.unsent,
          });
      }
      if (c.action === 'delete') gone.add(key);
      if (c.action === 'restore') gone.delete(key);
    }
    // A draft made live whose close didn't happen, not at zero on its month's first day (5, PR 2), says so.
    const all = rows.some(r => r.type === 'model')
      ? this.allMonths(ws, today)
      : null;
    for (const r of rows) {
      if (r.type !== 'model' || !all) continue;
      const heads = wire.fields(now.get(`model:${r.id}`)?.heads ?? {});
      r.open = [...all]
        .filter(([h, x]) => {
          const p = heads[h];
          return (
            x.stop?.open &&
            x.stop.from === r.fields?.from &&
            wire.isFields(p) &&
            p.stop
          );
        })
        .map(([, x]) => ({
          name: readers.str(x.fields.name, 'name'),
          left: x.stop!.left,
          currency: readers.str(x.fields.currency, 'currency'),
          minor: readers.num(x.fields.minor, 'minor'),
        }));
    }
    // An undo's deletes fold into the import's row too: those by whoever undid it.
    const undoneBy = new Map(
      rows
        .filter(r => r.type === 'import' && r.action === 'update')
        .map(r => [r.id, r.by])
    );
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i];
      const imp = r.fields?.import;
      if (
        r.action === 'delete' &&
        ENTRY_TYPES.includes(r.type) &&
        typeof imp === 'string' &&
        imp &&
        undoneBy.get(imp) === r.by
      )
        rows.splice(i, 1);
    }
    // Debts recorded together are one row (1a): the newest part's, with every part.
    const batches = new Map<string, LogRow[]>();
    for (const r of rows) {
      const batch = r.fields?.batch;
      if (r.type === 'debt' && r.action === 'create' && batch)
        batches.set(readers.str(batch, 'batch'), [
          ...(batches.get(readers.str(batch)) ?? []),
          r,
        ]);
    }
    for (const parts of batches.values()) {
      const keep = parts.at(-1)!;
      keep.parts = parts.map(r => ({
        id: readers.str(r.id, 'id'),
        paid_for: readers.str(r.fields?.paid_for, 'paid_for'),
        amount: readers.num(r.fields?.amount, 'amount'),
      }));
      keep.total = parts.reduce(
        (n, r) => n + readers.num(r.fields?.amount, 'amount'),
        0
      );
      for (const r of parts.slice(0, -1)) rows.splice(rows.indexOf(r), 1);
    }
    for (const r of rows)
      if (r.type === 'import' && r.key)
        r.accountNames = readers
          .listOf(now.get(r.key)!.accounts, readers.bytes)
          .map(a => this.accountName(ws, a));
    // An entry's rows open it as it is now, with who added it.
    for (const r of rows) {
      if (!ENTRY_TYPES.includes(r.type) || r.key === undefined) continue;
      Object.assign(r, {
        now: idsOut(now.get(r.key)!),
        gone: gone.has(r.key),
        addedBy: made.get(r.key)?.by ?? null,
        addedAt: made.get(r.key)?.at ?? null,
      });
    }
    // Recurring (10a): an entry a rule made says so, and a rule's own rows name it.
    const summaries = new Map<string, RuleSummary | null>(); // once per rule, not per row (review C.4.7)
    const summary = (id: string): RuleSummary | null => {
      if (!summaries.has(id)) {
        const rec = ws.entity('rule', wire.fromHex(id));
        summaries.set(
          id,
          rec ? this.ruleSummary(ws, wire.fromHex(id), rec.fields) : null
        );
      }
      return summaries.get(id)!;
    };
    for (const r of rows) {
      const rule = r.fields?.rule;
      const rid =
        r.type === 'rule'
          ? r.id
          : typeof rule === 'string' && ENTRY_TYPES.includes(r.type)
            ? rule
            : null;
      const s = rid && summary(rid);
      if (s) r.repeat = s;
    }
    for (const r of ws.db.selectObjects(
      'select seq, body from control order by seq'
    )) {
      const b = wire.decode(readers.bytes(r.body));
      if (!['join', 'role', 'leave', 'remove'].includes(readers.str(b.type)))
        continue;
      const member = b.type === 'leave' ? b.signer : b.member;
      const role =
        b.type === 'join'
          ? (ws.state.invites.get(wire.hex(readers.bytes(b.invite_id)))?.role ??
            null)
          : b.type === 'role'
            ? readers.str(b.role)
            : null;
      rows.push({
        seq: readers.num(r.seq, 'seq'),
        at: readers.num(b.time, 'time'),
        by: wire.hex(readers.bytes(b.signer)),
        type: 'member',
        action: readers.str(b.type),
        member: wire.hex(readers.bytes(member)),
        role,
      });
    }
    rows.sort((a, b) => b.seq - a.seq);
    const ids = new Set(
      rows.flatMap(r =>
        [
          r.by,
          r.member,
          r.fields?.whose,
          r.fields?.paid_by,
          r.fields?.paid_for,
          r.fields?.paid_to,
          ...(r.parts ?? []).map(x => x.paid_for),
        ].filter((x): x is string => typeof x === 'string' && !!x)
      )
    );
    const names = await this.nameMap(hex, ws, ids);
    const roles: Record<string, string> = {};
    for (const r of rows) if (r.role) roles[r.role] = this.roleName(ws, r.role);
    const seen =
      Number(
        this.db.selectValue('select log_seen from workspaces where id = ?', [
          ws.id,
        ]) ?? 0
      ) || ws.appliedSeq; // never shown: nothing's new
    return {rows, names, roles, seen, applied: ws.appliedSeq};
  }

  // A member's own name, signed in the log; else the server's username for them, flagged, since the server could swap those.
  private async nameMap(
    hex: string,
    ws: Workspace,
    ids: Iterable<string>
  ): Promise<Record<string, {name: string | null; username: boolean}>> {
    const names: Record<string, {name: string | null; username: boolean}> = {};
    const own = (id: string) =>
      readers.opt(readers.str)(
        ws.entity('profile', wire.fromHex(id))?.fields.name
      );
    const missing = [...ids].some(id => !own(id));
    const usernames = new Map(
      missing
        ? (await this.members(hex).catch(() => [])).flatMap(m =>
            m.nameIsUsername && m.name ? [[m.userId, m.name] as const] : []
          )
        : []
    );
    for (const id of ids) {
      const shown = own(id);
      names[id] = shown
        ? {name: shown, username: false}
        : {name: usernames.get(id) ?? null, username: usernames.has(id)};
    }
    return names;
  }

  // The Log was shown up to seq: rows above it get the dot next time.
  markLogSeen(hex: string, seq: number): void {
    this.db.exec({
      sql: 'update workspaces set log_seen = max(log_seen, ?) where id = ?',
      bind: [seq, wire.fromHex(hex)],
    });
  }

  attention() {
    // fields: what the change set, so a change to the workspace's record can say which setting it was.
    const str = readers.nullable(readers.str);
    return this.db
      .selectObjects(
        'select id, workspace_id, code, entity_type, action, payload, client_time from attention order by id'
      )
      .map(({payload, ...r}) => ({
        id: readers.num(r.id, 'id'),
        workspace_id: wire.hex(readers.bytes(r.workspace_id)),
        code: readers.str(r.code, 'code'),
        entity_type: str(r.entity_type, 'entity_type'),
        action: str(r.action, 'action'),
        client_time: readers.nullable(readers.num)(
          r.client_time,
          'client_time'
        ),
        fields: payload ? Object.keys(wire.decode(readers.bytes(payload))) : [],
      }));
  }

  // Dismiss one entry in "needs attention", or all of them.
  dismissAttention(id?: number): void {
    if (id === undefined) this.db.exec('delete from attention');
    else this.db.exec({sql: 'delete from attention where id = ?', bind: [id]});
  }

  // --- control entries -------------------------------------------------------------------------------------------

  // Membership changes are online only. Another earner may have just added an entry: then sync and sign again.
  private async postControl(
    ws: Workspace,
    build: () => {
      type: string;
      fields: wire.Fields;
      wrapped?: Array<{epoch: number; user_id: string; sealed: string}>;
    } | null
  ): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const built = build();
      if (!built) return; // nothing to do any more (another device did it)
      const {type, fields, wrapped} = built;
      const entry = ws.control(this.me(), type, fields);
      rules.applyControl(
        ws.state,
        wire.b64d(entry.body),
        wire.b64d(entry.signature),
        ws.appliedSeq + 1
      ); // throws rules.Invalid: never post what the rules refuse
      try {
        await this.post(`workspaces/${uuid(ws.id)}/log`, {
          entries: [entry],
          wrapped_keys: wrapped ?? [],
        });
        break;
      } catch (e) {
        if (
          attempt === 0 &&
          e instanceof ApiError &&
          e.data.reason === 'prev_mismatch'
        ) {
          await this.pull(ws);
          continue;
        }
        throw e;
      }
    }
    await this.pull(ws);
  }

  private async ws(hex: string): Promise<Workspace> {
    const ws = await this.open(hex);
    if (this.workspaceStatus(hex) !== 'ok')
      throw new Error("this workspace can't be changed right now");
    return ws;
  }

  async members(hex: string) {
    const ws = await this.open(hex);
    const usernames = new Map<string, string>();
    const unnamed = [...ws.state.members].some(
      ([id, m]) =>
        m.active && !ws.entity('profile', wire.fromHex(id))?.fields.name
    );
    try {
      if (unnamed)
        for (const m of readers.listOf(
          (await this.get(`workspaces/${uuid(ws.id)}/members`)).members,
          readers.rec,
          'members'
        ))
          usernames.set(
            wire.hex(f.uuidBytes(readers.str(m.user_id, 'user_id'))),
            readers.str(m.username, 'username')
          );
    } catch {
      // offline: names come from the workspace alone
    }
    const out = [];
    for (const [id, m] of ws.state.members) {
      if (!m.active) continue;
      const shown = readers.opt(readers.str)(
        ws.entity('profile', wire.fromHex(id))?.fields.name
      );
      out.push({
        userId: id,
        name: shown ?? usernames.get(id) ?? null,
        nameIsUsername: !shown, // shown labelled: the server could relabel usernames
        role: m.role,
        roleName: this.roleName(ws, m.role),
        me: id === this.userHex,
        fingerprint: Engine.fingerprint(m.identityPk, m.exchangePk),
      });
    }
    return out;
  }

  // The presets, then the workspace's own roles, with what each may do and how many members have it.
  async roles(hex: string) {
    const ws = await this.open(hex);
    const count = (role: string) =>
      [...ws.state.members.values()].filter(m => m.active && m.role === role)
        .length;
    const presets = ['earner', 'spender', 'viewer'].map(id => ({
      id,
      name: id,
      preset: true,
      members: count(id),
    }));
    const custom = [...ws.state.roles].map(([id, r]) => ({
      id,
      name: this.roleName(ws, id),
      preset: false,
      scopes: [...r.scopes],
      members: count(id),
    }));
    return [...presets, ...custom];
  }

  private roleName(ws: Workspace, role: string): string {
    const custom = ws.state.roles.get(role);
    if (!custom) return role;
    try {
      return f.openRoleNameBox(
        ws.allKeys(this.me()),
        ws.id,
        wire.fromHex(role),
        custom.nameBox
      );
    } catch {
      return 'Custom role';
    }
  }

  async invite(hex: string, role: string): Promise<string> {
    this.requireReauth(); // D6
    const ws = await this.ws(hex);
    const secret = f.random(16);
    const inviteId = f.newId();
    await this.postControl(ws, () => ({
      type: 'invite',
      fields: {
        invite_id: inviteId,
        role,
        expires: Date.now() + INVITE_DAYS * 86400000,
        invite_pk: signKeys(wire.inviteSeed(secret)).publicKey,
      },
    }));
    return f.inviteLink(this.origin, {
      workspaceId: ws.id,
      inviteId,
      secret,
      createHash: ws.state.createHash!,
    });
  }

  // Its link stops working, and a request waiting through it is turned away. No D6 check: it only takes access away.
  async cancelInvite(hex: string, inviteId: string): Promise<void> {
    const ws = await this.ws(hex);
    await this.postControl(ws, () =>
      ws.state.invites.get(inviteId)?.used === false
        ? {type: 'cancel-invite', fields: {invite_id: wire.fromHex(inviteId)}}
        : null
    );
  }

  // The invitee checks the workspace before asking to join: its control entries start from the `create` named in the
  // link and form a valid chain containing this unused invite (protocol.md, Inviting someone).
  async checkInvite(link: string): Promise<{
    workspaceId: string;
    kind: string;
    role: string;
    roleName: string;
  }> {
    const l = f.parseInviteLink(link);
    const entries = readers.listOf(
      (
        await this.get(
          `workspaces/${uuid(l.workspaceId)}/invites/${uuid(l.inviteId)}/chain`
        )
      ).entries,
      readServerEntry
    );
    let state = rules.emptyState();
    for (const e of entries) {
      try {
        state = rules.applyControl(
          state,
          wire.b64d(e.body),
          wire.b64d(e.signature),
          e.seq
        );
      } catch {
        throw new Error(
          "can't verify this workspace; the server may have been tampered with"
        );
      }
    }
    if (
      !state.createHash ||
      !wire.equal(state.createHash, l.createHash) ||
      !wire.equal(state.workspaceId, l.workspaceId)
    ) {
      throw new Error("this isn't the workspace the invite link was for");
    }
    const invite = state.invites.get(wire.hex(l.inviteId));
    if (!invite || invite.used)
      throw new Refused('this invite was used or cancelled', 'invite_unusable');
    return {
      workspaceId: wire.hex(l.workspaceId),
      kind: state.kind,
      role: invite.role,
      roleName: state.roles.has(invite.role) ? 'Custom role' : invite.role,
    };
  }

  async requestJoin(link: string): Promise<void> {
    await this.checkInvite(link);
    const l = f.parseInviteLink(link);
    const me = this.me();
    const proof = sodium.crypto_sign_detached(
      wire.joinSigningInput(
        l.workspaceId,
        l.inviteId,
        me.userId,
        me.identityPk,
        me.exchangePk
      ),
      signKeys(wire.inviteSeed(l.secret)).privateKey
    );
    await this.post(
      `workspaces/${uuid(l.workspaceId)}/invites/${uuid(l.inviteId)}/request`,
      {proof: wire.b64e(proof)}
    );
    this.db.exec({
      sql: 'insert or replace into joining values (?, ?, ?, ?)',
      bind: [l.workspaceId, l.inviteId, l.createHash, Date.now()],
    });
  }

  // Forget a request to join, e.g. after its invite was cancelled: only being let in clears one otherwise.
  forgetJoin(hex: string): void {
    this.db.exec({
      sql: 'delete from joining where workspace_id = ?',
      bind: [wire.fromHex(hex)],
    });
  }

  // Requests still waiting to be let in ("Waiting to be let in"). Admitted ones become workspaces on the next sync.
  async waitingToJoin() {
    const out = [];
    for (const r of this.db.selectObjects('select * from joining')) {
      const ws = readers.bytes(r.workspace_id);
      const s = await this.get(
        `workspaces/${uuid(ws)}/invites/${uuid(readers.bytes(r.invite_id))}/request`
      ).catch(() => null);
      if (s?.status === 'admitted') await this.syncAll();
      else {
        if (s?.status === 'void')
          this.notify(
            `cancelled:${wire.hex(ws)}:${wire.hex(readers.bytes(r.invite_id))}`,
            'cancelled',
            ws,
            Date.now()
          );
        out.push({
          workspaceId: wire.hex(ws),
          requestedAt: readers.num(r.requested_at, 'requested_at'),
          validUntil:
            readers.opt(readers.num)(s?.valid_until, 'valid_until') ?? null,
          cancelled: s?.status === 'void',
        });
      }
    }
    return out;
  }

  // D9: an earner's device admits valid join requests without asking. The proof shows the keys came from the link.
  private async admitWaiting(ws: Workspace): Promise<void> {
    const requests = readers.listOf(
      (await this.get(`workspaces/${uuid(ws.id)}/join-requests`)).requests,
      readers.rec
    );
    for (const r of requests) {
      const inviteId = f.uuidBytes(readers.str(r.invite_id, 'invite_id'));
      const member = f.uuidBytes(readers.str(r.user_id, 'user_id'));
      const identityPk = wire.b64d(readers.str(r.identity_pk, 'identity_pk'));
      const joinerExchangePk = wire.b64d(
        readers.str(r.exchange_pk, 'exchange_pk')
      );
      const proof = wire.b64d(readers.str(r.proof, 'proof'));
      // Checked on every attempt against this device's own verified log, never the server's list: after a retry, a
      // removal may have cancelled the invite.
      await this.postControl(ws, () => {
        const invite = ws.state.invites.get(wire.hex(inviteId));
        if (!invite || !inviteOpen(invite)) return null;
        if (
          !wire.verify(
            invite.invitePk,
            wire.joinSigningInput(
              ws.id,
              inviteId,
              member,
              identityPk,
              joinerExchangePk
            ),
            proof
          )
        )
          return null; // not from the link
        return {
          type: 'join',
          fields: {
            invite_id: inviteId,
            member,
            identity_pk: identityPk,
            exchange_pk: joinerExchangePk,
            proof,
          },
          wrapped: [...ws.allKeys(this.me())].map(([epoch, key]) =>
            wrapKey(epoch, member, key, joinerExchangePk)
          ),
        };
      }).catch(e => {
        // One the rules or the server refuse (say, someone already in) is skipped; the others can still be let in.
        if (
          !(e instanceof rules.Invalid) &&
          !(e instanceof ApiError && e.code === 'entry_rejected')
        )
          throw e;
      });
    }
  }

  // For Members: earners see every open invite (stopping being one cancels them all). An expired one shows only while
  // someone who asked in time is waiting.
  async openInvites(hex: string) {
    const ws = await this.open(hex);
    const open = rules.isEarner(ws.state, this.userHex)
      ? [...ws.state.invites].filter(([, i]) => inviteOpen(i))
      : [];
    if (!open.length) return [];
    const made = new Map<string, {by: string; at: number}>(); // who signed each invite's entry, and when
    for (const r of ws.db.selectObjects('select body from control')) {
      const b = wire.decode(readers.bytes(r.body));
      if (b.type === 'invite')
        made.set(wire.hex(readers.bytes(b.invite_id)), {
          by: wire.hex(readers.bytes(b.signer)),
          at: readers.num(b.time, 'time'),
        });
    }
    const requests = await this.get(
      `workspaces/${uuid(ws.id)}/join-requests`
    ).then(
      r => readers.listOf(r.requests, readers.rec),
      () => []
    ); // offline: none shown
    const waiting = new Set<string>(
      requests.map(r =>
        wire.hex(f.uuidBytes(readers.str(r.invite_id, 'invite_id')))
      )
    );
    return open
      .filter(([id, i]) => Date.now() <= i.expires || waiting.has(id))
      .map(([id, i]) => ({
        id,
        role: i.role,
        roleName: this.roleName(ws, i.role),
        by: made.get(id)?.by ?? null,
        madeAt: made.get(id)?.at ?? null,
        expires: i.expires,
        waiting: waiting.has(id),
      }));
  }

  async setRole(hex: string, userId: string, role: string): Promise<void> {
    const ws = await this.ws(hex);
    await this.postControl(ws, () => ({
      type: 'role',
      fields: {member: wire.fromHex(userId), role},
    }));
  }

  async defineRole(
    hex: string,
    name: string,
    scopes: string[]
  ): Promise<string> {
    const ws = await this.ws(hex);
    const roleId = f.newId();
    await this.postControl(ws, () => {
      const epoch = ws.state.epoch;
      return {
        type: 'define-role',
        fields: {
          role_id: roleId,
          scopes,
          name_box: f.roleNameBox(
            ws.key(epoch, this.me())!,
            epoch,
            ws.id,
            roleId,
            name
          ),
        },
      };
    });
    return wire.hex(roleId);
  }

  async removeMember(hex: string, userId: string): Promise<void> {
    const ws = await this.ws(hex);
    await this.postControl(ws, () => ({
      type: 'remove',
      fields: {member: wire.fromHex(userId)},
    }));
    await this.rotate(hex, true);
  }

  async leave(hex: string): Promise<void> {
    const ws = await this.ws(hex);
    await this.pull(ws); // the entry names the last control entry it saw, so catch up first
    await this.copyMoves(ws); // every copy of what it recorded with your accounts, before you lose sight of it
    await this.post(`workspaces/${uuid(ws.id)}/log`, {
      entries: [ws.control(this.me(), 'leave', {})],
    });
    this.dropWorkspace(hex);
  }

  // A new key for a new epoch, sealed to every remaining member (protocol.md, Key rotation). `ifDue`: only if a
  // rotation is still due (another earner's device may have just made it).
  async rotate(hex: string, ifDue = false): Promise<void> {
    const ws = await this.ws(hex);
    const key = f.random(32);
    await this.postControl(ws, () => {
      if (ifDue && !ws.state.rotationDue) return null;
      const epoch = ws.state.epoch + 1;
      const wrapped = [...ws.state.members]
        .filter(([, m]) => m.active)
        .map(([id, m]) => wrapKey(epoch, wire.fromHex(id), key, m.exchangePk));
      return {
        type: 'rotate',
        fields: {epoch, key_commitment: wire.keyCommitment(ws.id, epoch, key)},
        wrapped,
      };
    });
  }

  workspaceProblems(hex: string) {
    const ws = this.workspaces.get(hex);
    const snapshots = this.db
      .selectObjects(
        'select kind, seq, data, at from snapshot_notes where workspace_id = ? order by at',
        [wire.fromHex(hex)]
      )
      .map(r => {
        const d = readers.rec(JSON.parse(readers.str(r.data)), 'data');
        const str = readers.opt(readers.nullable(readers.str));
        const num = readers.opt(readers.nullable(readers.num));
        const [by, name] = [str(d.by, 'by'), str(d.name, 'name')];
        const member =
          by && ws
            ? readers.opt(readers.str)(
                ws.entity('profile', wire.fromHex(by))?.fields.name
              )
            : undefined;
        return {
          kind: readers.str(r.kind, 'kind'),
          seq: num(d.seq, 'seq') ?? readers.nullable(readers.num)(r.seq, 'seq'),
          at: readers.num(r.at, 'at'),
          why: str(d.why, 'why') ?? null,
          size: num(d.size, 'size') ?? null,
          maker: name ? (member ? `${member}'s ${name}` : name) : null,
        };
      });
    return {
      status: this.workspaceStatus(hex),
      serverProblems: ws?.serverProblems() ?? [],
      snapshots,
    };
  }

  entity(hex: string, type: string, id: string) {
    return this.workspaces.get(hex)?.entity(type, wire.fromHex(id)) ?? null;
  }

  // --- live updates ------------------------------------------------------------------------------------------------

  // While the app is visible: the server says "workspace X now ends at seq N" and this device syncs it.
  async live(signal: AbortSignal): Promise<void> {
    await this.call(() =>
      this.api.events(signal, (event, data) => {
        if (event !== 'seq') return;
        const hex = wire.hex(
          f.uuidBytes(readers.str(data.workspace_id, 'workspace_id'))
        );
        const last = readers.num(data.last_seq, 'last_seq');
        const ws = this.workspaces.get(hex);
        if (
          !this.db.selectValue('select 1 from workspaces where id = ?', [
            wire.fromHex(hex),
          ])
        )
          void this.syncAll().catch(() => {}); // new to this device
        else if (!ws || last > ws.appliedSeq)
          void this.syncIfBehind(hex, last).catch(() => {});
      })
    );
  }
}

const OFFLINE = ['spend', 'refund'];
const DEBT_TYPES = ['debt', 'settle']; // version 16
// A history leaves out what nobody typed: decimals, the import it came from, a head's first month, a join.
const HISTORY_SKIP = [
  'minor',
  'import',
  'join',
  'household',
  'entry',
  'recorded_by',
  'batch',
  'transfer',
  'rule',
  'rule_due',
  'tz',
  'follows',
];
const DEBT_PEOPLE = ['paid_by', 'paid_for', 'paid_to'];
const HISTORY_AMOUNTS = [
  'amount',
  'amount_to',
  'amount_head',
  'amount_main',
  'principal',
  'target',
  'opening',
  'refill_to',
];
// What a draft or model holds for a head's money, without its note or answer.
// A member's name in a pushed alert: cut at its first punctuation and quoted, so it can't pass for the app's own words (review A.15).
const CHECK_EVERY_MS = 30 * 86_400_000; // earners' devices check each workspace once a month (6b)

// A database's contents read in order and hashed, to compare two copies. Keys are left out: each copy opens those it
// needs, and they're checked against the log's commitments anyway.
function digest(db: Db): string {
  const h = sodium.crypto_generichash_init(null, 32);
  const te = new TextEncoder();
  const tables: Array<[string, string]> = [
    ['control', 'seq'],
    ['changes', 'seq'],
    ['entities', 'entity_type, entity_id'],
    ['fields', 'entity_type, entity_id, field'],
    ['device_seqs', 'device_id'],
  ];
  for (const [t, order] of tables) {
    sodium.crypto_generichash_update(h, te.encode(`${t}\n`));
    db.exec({
      sql: `select * from ${t} order by ${order}`,
      rowMode: 'array',
      callback: row => {
        sodium.crypto_generichash_update(
          h,
          te.encode(
            `${JSON.stringify(row.map(v => (v instanceof Uint8Array ? wire.hex(v) : v)))}\n`
          )
        );
      },
    });
  }
  return wire.hex(sodium.crypto_generichash_final(h, 32));
}

// The device a snapshot names, as hex; zeros for one the server garbled, so it never breaks a sync.
const snapshotDevice = (latest: {device_id?: string}): string => {
  const id = (latest.device_id ?? '').replaceAll('-', '').toLowerCase();
  return /^[0-9a-f]{32}$/.test(id) ? id : '00'.repeat(16);
};
const alertName = (name: unknown): string => {
  const cut =
    typeof name === 'string'
      ? name
          .split(/[\p{P}\p{S}]/u)[0]
          .trim()
          .slice(0, 30)
      : '';
  return cut ? `“${cut}”` : 'A member';
};
// A spend's, refund's or transfer's amount in the main currency, or 0 when nothing says it: the one rule (review A.10).
// A transfer's is the from side's.
const entryInMain = (
  type: string,
  x: wire.Fields,
  cur: string,
  main: string | null,
  other?: string
): number => {
  if (!main) return 0;
  if (cur === main) return readers.num(x.amount);
  if (type === 'transfer')
    return other === main
      ? readers.opt(readers.num)(x.amount_to) || readers.num(x.amount)
      : (readers.opt(readers.num)(x.amount_main) ?? 0);
  return (
    readers.opt(readers.num)(x.amount_main) ||
    (other === main ? (readers.opt(readers.num)(x.amount_head) ?? 0) : 0)
  );
};
// A head's stop in a draft, if it has one (version 21).
const stopOf = (p: wire.Fields): wire.Fields | null =>
  wire.isFields(p.stop) && p.stop.how ? p.stop : null;
// Whether a draft changes a head: its plan, an answer to a question, or a stop (review A.2).
const headChanged = (
  was: wire.Fields,
  drafted: wire.Fields,
  own: wire.Fields,
  wasStop: wire.Fields | null
): boolean =>
  !samePlan(was, drafted) ||
  !!(wire.isFields(own.answer) && own.answer.choice) ||
  !wire.same(stopOf(own) ?? undefined, wasStop ?? undefined);
// Expected income and the ratio a draft is compared with: what's live for its month, or another draft's where it has them.
const draftTotals = (
  w: wire.Fields,
  month: string,
  day: Day,
  other: wire.Fields | null
): {expected: wire.Value | null; ratio: wire.Value | undefined} => {
  const live = {
    expected:
      readers.opt(readers.num)(
        wire
          .fieldsList(w.expected ?? [])
          .findLast(x => readers.str(x.from) <= month)?.amount
      ) ?? null,
    ratio: wire
      .fieldsList(w.ratio ?? [])
      .findLast(x => readers.str(x.from) < nextStart(month, day))?.shares,
  };
  return {
    expected: other?.expected || live.expected,
    ratio:
      Array.isArray(other?.ratio) && other.ratio.length
        ? other.ratio
        : live.ratio,
  };
};
const planOnly = (p: wire.Fields): wire.Fields =>
  Object.fromEntries(
    PLAN_KEYS.filter(k => p[k] !== undefined).map(k => [k, p[k]])
  );
// Who has it all while a household has no ratio: its first member (home.ts, partsFor).
const firstMember = (ws: Workspace): string | null =>
  [...ws.state.members.keys()][0] ?? null;

// Ids in entries' fields: hex from the screens, bytes in the log.
const ID_FIELDS = [
  'from',
  'to',
  'account',
  'whose',
  'head',
  'group',
  'loan',
  'import',
];
const SEND_MAX = 500;
// Refusals that can pass once this device has read the log again: a device change, or its own changes (review A.17).
const AFTER_PULL = ['device_not_current', 'device_seq_gap'];
type HomeIncome = {
  expected: Array<{from: string; amount: number}>;
  came: Array<{date: string; n: number}>;
};
const sharesIn = (x: wire.Fields[]) =>
  x.map(s => ({member: wire.fromHex(readers.str(s.member)), part: s.part}));
const sharesOut = (x: wire.Fields[]) =>
  x.map(s => ({
    member: wire.hex(readers.bytes(s.member)),
    part: readers.num(s.part),
  }));
// A head's from is the day it was added, not a move's head.
const headIn = ({from, ...h}: wire.Fields): wire.Fields => ({
  ...idsIn(h),
  ...(from === undefined ? {} : {from}),
  ...(h.shares ? {shares: sharesIn(wire.fieldsList(h.shares))} : {}),
});
const headOut = (h: wire.Fields) =>
  merged(idsOut(h), {
    ...(h.shares ? {shares: sharesOut(wire.fieldsList(h.shares))} : {}),
    ...(h.reshared
      ? {
          reshared: wire.fieldsList(h.reshared).map(r => ({
            from: readers.str(r.from),
            shares: sharesOut(wire.fieldsList(r.shares)),
          })),
        }
      : {}),
  });

/**
 * Merge two objects, the second's keys winning, and keep both types: a spread would drop the first's index signature.
 *
 * @param a - The first object, such as an entity's fields.
 * @param b - The second, such as what's worked out from them.
 * @returns A new object with the keys of both.
 */
function merged<T extends object, U extends object>(a: T, b: U): T & U {
  return {...a, ...b};
}

/**
 * Order rows newest first: by their own date, then by when they were added.
 *
 * @param a - One row.
 * @param b - The other.
 * @returns Below zero if a comes first.
 * @throws Malformed if a row's date isn't a string.
 */
function byDateDesc(
  a: {date?: unknown; seq: number},
  b: {date?: unknown; seq: number}
): number {
  return (
    readers.str(b.date).localeCompare(readers.str(a.date)) || b.seq - a.seq
  );
}
const REMIND_AT = '09:00'; // until a time is picked in Settings (10b)
// A day and "HH:MM" as a time, in this device's time zone (7a).
const localTime = (day: string, hm: string): number =>
  new Date(
    +day.slice(0, 4),
    +day.slice(5, 7) - 1,
    +day.slice(8, 10),
    +hm.slice(0, 2),
    +hm.slice(3, 5)
  ).getTime();
const addDays = (day: string, n: number): string =>
  new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
const zone = (): string =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const alertId = (change: Bytes, to: Bytes): string =>
  uuid(sodium.crypto_generichash(16, wire.concat(change, to), null));
const idsIn = (x: wire.Fields): wire.Fields =>
  Object.fromEntries(
    Object.entries(x).map(([k, v]) => [
      k,
      ID_FIELDS.includes(k) ? wire.fromHex(readers.str(v)) : v,
    ])
  );
// A value for the page: bytes as hex, all the way down.
export type Plain =
  | boolean
  | number
  | string
  | Plain[]
  | {[key: string]: Plain};
// An entity's fields for the page: bytes at the top as hex; inside, as the log has them.
export type FieldsOut = {[key: string]: Exclude<wire.Value, Uint8Array>};
// For JSON: bytes as hex, all the way down.
const jsonOut = (v: wire.Value): Plain =>
  v instanceof Uint8Array
    ? wire.hex(v)
    : Array.isArray(v)
      ? v.map(jsonOut)
      : typeof v === 'object'
        ? fieldsJson(v)
        : v;
const fieldsJson = (x: wire.Fields): {[key: string]: Plain} =>
  Object.fromEntries(Object.entries(x).map(([k, v]) => [k, jsonOut(v)]));
const idsOut = (x: wire.Fields): FieldsOut =>
  Object.fromEntries(
    Object.entries(x).map(([k, v]) => [
      k,
      v instanceof Uint8Array ? wire.hex(v) : v,
    ])
  );
function entryType(type: string): string {
  if (!ENTRY_TYPES.includes(type)) throw new Error('not an entry');
  return type;
}

// Whether the workspace was exported since a day (and up to another): the reminder, Backups and the sticker (review C.2.7).
const exportedSince = (ws: Workspace, start: string, until = '9999'): boolean =>
  ws
    .entities('export')
    .some(
      x =>
        readers.str(x.fields.day) >= start && readers.str(x.fields.day) <= until
    );
