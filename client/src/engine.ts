// The engine: all the work of the app, but not the screens.
// It runs in the database worker (worker.ts), and in Node for the tests.
// It holds accounts, the unlock step, devices, workspaces, membership and sync
// (protocol.md).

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
  type Weekends,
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
  type PivotRow,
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

// The place of a what-if, as the screen sends it and the record keeps it
// (version 22).
type Place = {
  kind: 'head' | 'group' | 'account';
  id: string;
  amount?: number;
  part?: number;
  rest?: boolean;
};
/**
 * Read a place from the fields of a what-if record.
 *
 * @param x - The fields of the place.
 * @returns The place.
 * @throws Malformed if the fields have no place, or a field has the wrong type.
 */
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
/**
 * Write a place as the fields of a what-if record.
 *
 * @param p - The place.
 * @returns The fields.
 * @throws Malformed if the place has no part, no amount and no `rest`.
 */
const placeIn = (p: Place): wire.Fields => ({
  [p.kind]: wire.fromHex(p.id),
  ...(p.rest
    ? {rest: true}
    : p.part !== undefined
      ? {part: p.part}
      : {amount: readers.num(p.amount, 'amount')}),
});
/**
 * Calculate the amount of each place.
 *
 * An amount is as given, or it is a part of the income.
 * A `rest` place gets the income that the other places leave (6a, PR 3).
 * This amount is never less than zero.
 *
 * @param income - The income to put in the places.
 * @param list - The places.
 * @returns The places, each with its amount as `n`.
 */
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

/**
 * A change that this device does not write, with the code of the rule.
 *
 * The server uses the same codes.
 * Thus, callers make decisions on the code, not on the words (review C.1.1).
 * The worker sends `code` to the page.
 */
export class Refused extends Error {
  readonly code: string;
  /**
   * Make the error.
   *
   * @param message - The words of the error.
   * @param code - The code of the rule.
   */
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

// Argon2id with 256 MiB and 3 passes, also the minimum (protocol.md).
const KDF = {opslimit: 3, memlimit: 256 * 1024 * 1024};
// More than this would make the device stop responding.
const KDF_MAX = {opslimit: 10, memlimit: 1024 * 1024 * 1024};
/**
 * Find if an invite is open.
 *
 * An open invite is not used and not canceled.
 * Also, it is not past its expiry plus 7 days.
 * A request from before the expiry stays valid for these 7 days.
 *
 * @param i - The invite.
 * @returns True if the invite is open.
 */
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
 * Read the account row of the device.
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

// The setup of the server, which the sign-in screen must know.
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

// A device of this account.
// The server lists it, or this device did not complete its revoke yet,
// or it is only in a log.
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

/**
 * Make a budget head in the form that the stickers read.
 *
 * @param h - The head, as the Budget shows it.
 * @returns Its kind, currency, refill, target and months.
 * @throws Malformed if its target is not a number.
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
 * Read what the server tells about the latest snapshot.
 *
 * @param v - The `snapshot` of the server.
 * @returns The snapshot.
 *   Or null if there is no snapshot, or if its seq, epoch, size, hash or
 *   signature is not valid.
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
    // A damaged value does not name a device.
    device_id: typeof v.device_id === 'string' ? v.device_id : '',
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

/** A variable of a saved SQL view: its name, its type and its first value. */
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
 * @throws Malformed if it is not a map of strings.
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

/**
 * A row of the Log. It is a change, a row for a member or a shared account,
 * or a row for a budget head that goes over.
 */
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

// An entry for the page: its fields (ids as hex), the person who made it,
// the time, and the names that its ids refer to.
export type EntryOut = ReturnType<Engine['entryJson']>;
type Budget = Awaited<ReturnType<Engine['workBudget']>>;

// Where a budget head that stopped went (version 21).
// It closed and it is still open, or it went into other heads by their parts.
type HeadStop = {
  from: string;
  how: string;
  left: number;
  open?: boolean;
  into?: Array<{head: string; part: number; n: number}>;
  started?: boolean;
};

// Where the money of a long-term head is.
// `longTerm` sets it on the head as `holding`.
type Holding = HeadHeld & {
  into: string | null;
  intoName: string | null;
  from: string | null;
  rows: Array<{account: string; n: number; name: string; closed: boolean}>;
  starts: Array<{id: string; account: string; name: string; amount: number}>;
  accounts: Array<{id: string; name: string}>;
};

// The household of your Home head: the share for this month, your part,
// and if you left (`homeHeadView`).
type HomeView = {
  share: {
    month: string;
    amount: number;
    heads: Array<{name: string; amount: number}>;
  } | null;
  part: number | null;
  left: {at: string; removed: boolean} | null;
};

// The data that a budget head gets after it is made:
// the view of a Home head, and the holding of a long-term head.
type HeadExtra = Partial<HomeView> & {holding?: Holding};

// A change since the last time that an account balanced, for a reconcile.
// It is a change to an entry (edited, deleted or added late),
// or a change to the opening.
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

// The ticks that a reconcile keeps on this device until it balances (1a).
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

// The data of a snapshot note: whose device made the snapshot, when,
// and what was wrong.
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

// The data of a notification, by kind: the person and the item that it is
// about.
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
  // The fields of a reminder (`ReminderData`).
  kind?: string;
  due?: string;
  when?: string;
  ref?: string;
};

// A notification for the page: its data, with the names and words that this
// device has now.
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
  // Return only the keys that are stored.
  // The data is spread over the row, and it can name its own kind.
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

// The subject of a reminder, on a day: the due date of a card, an export,
// an EMI or an entry that repeats.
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

// The account as the server tells it. A sync reads it: its workspaces,
// the households that it left, and the devices that wait.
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
 * @returns The items, or undefined if there is no value.
 * @throws Malformed if the value is not a list, or an item is not valid.
 */
const optList = <T>(
  v: unknown,
  item: (x: unknown, what: string) => T,
  what: string
) => (v === undefined ? undefined : readers.listOf(v, item, what));

/**
 * Read the account as the server tells it.
 *
 * @param r - The response of the server.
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

// A new device that waits for approval, as the server lists it.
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

/**
 * Make a pair of signing keys from a seed.
 *
 * @param seed - The seed.
 * @returns The public key and the private key.
 */
const signKeys = (seed: Bytes) => sodium.crypto_sign_seed_keypair(seed);
/**
 * Calculate the public exchange key from a private exchange key.
 *
 * @param sk - The private key.
 * @returns The public key.
 */
const exchangePk = (sk: Bytes) => sodium.crypto_scalarmult_base(sk);
/**
 * Write an id as the text of a UUID.
 *
 * @param b - The id, as bytes.
 * @returns The UUID, as text.
 */
const uuid = (b: Bytes) => f.uuidText(b);

// Signed in, but locked: no master key, and none of the keys that it opens.
const LOCKED: AccountKeys = {
  umk: null,
  identity_seed: null,
  exchange_sk: null,
  notify_sk: null,
  recovery_code: null,
};
/**
 * Make the account keys from a master key and the key bundle that it opens.
 *
 * @param umk - The master key.
 * @param b - The key bundle.
 * @returns The account keys.
 */
const keysOf = (umk: Bytes, b: f.KeyBundle): AccountKeys => ({
  umk,
  identity_seed: b.identitySeed,
  exchange_sk: b.exchangeSk,
  notify_sk: b.notifySk,
  recovery_code: b.recoveryCode,
});
/**
 * Make the key bundle from the account keys.
 *
 * The keys must be there, thus the account must be unlocked.
 *
 * @param k - The account keys.
 * @returns The key bundle.
 */
const bundleOf = (k: AccountKeys): f.KeyBundle => ({
  identitySeed: k.identity_seed!,
  exchangeSk: k.exchange_sk!,
  notifySk: k.notify_sk!,
  recoveryCode: k.recovery_code!,
});

/**
 * Seal a workspace key to the exchange key of a member, as the server keeps it.
 *
 * @param epoch - The epoch of the workspace key.
 * @param userId - The user id of the member.
 * @param key - The workspace key.
 * @param pk - The public exchange key of the member.
 * @returns The epoch, the user id and the sealed key.
 */
const wrapKey = (epoch: number, userId: Bytes, key: Bytes, pk: Bytes) => ({
  epoch,
  user_id: uuid(userId),
  sealed: wire.b64e(sodium.crypto_box_seal(key, pk)),
});

/**
 * Make the data for a new password.
 *
 * @param password - The password.
 * @returns The data that the server stores (the Argon2 settings and the auth
 *   key), and the key that locks the master key.
 */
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
 * Show an amount in the currency of a member account.
 *
 * A member account always gives its minor (content.ts, SHARED).
 *
 * @param n - The amount, in the smallest unit of the currency.
 * @param m - The member account.
 * @returns The amount as shown.
 * @throws Malformed if a field has an incorrect type.
 */
const memberAmount = (n: number, m: {fields: wire.Fields}) =>
  formatAmount(n, readers.str(m.fields.currency), readers.num(m.fields.minor));

/**
 * Write the name of a member account as its owner reads it.
 *
 * @param m - The member account.
 * @returns "your" and the name of the account, or "your account" if it has no
 *   name.
 * @throws Malformed if a field has an incorrect type.
 */
const yourAccount = (m: {fields: wire.Fields}) =>
  `your ${readers.opt(readers.str)(m.fields.name) ?? 'account'}`;

/**
 * Run a step, and ignore a refusal from the server.
 *
 * A refusal that ends the session is not ignored.
 *
 * @param step - The step.
 * @throws The error of the step, if it is not a refusal from the server or if
 *   it ends the session.
 */
const tolerate = async (step: () => Promise<void>) => {
  try {
    await step();
  } catch (e) {
    if (!(e instanceof ApiError) || e.endsSession) throw e;
  }
};

/**
 * Change a refusal from the server into null.
 *
 * If the device is offline or the session ends, the error stays.
 *
 * @param e - The thrown value.
 * @returns null.
 * @throws The same value, if it is not a refusal from the server, if the
 *   device is offline, or if the session ends.
 */
const quietly = (e: unknown) => {
  if (e instanceof ApiError && e.code !== 'offline' && !e.endsSession)
    return null;
  throw e;
};

/**
 * Keep the result of a lookup for each key.
 *
 * @param fn - The lookup.
 * @returns The lookup, which runs only one time for each key.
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
 * Read the parts of the members.
 *
 * @param x - The parts, if any.
 * @returns The hex ID and the part of each member.
 * @throws Malformed if a member or a part has the wrong type.
 */
const shareParts = (x: wire.Value | undefined) =>
  wire.fieldsList(x ?? []).map(p => ({
    member: wire.hex(readers.bytes(p.member)),
    part: readers.num(p.part),
  }));

/**
 * Read the tags of an entry.
 *
 * @param e - The fields of the entry.
 * @returns Its tags.
 * @throws Malformed if the tags are not a list of strings.
 */
const tagsOf = (e: wire.Fields) => readers.listOf(e.tags ?? [], readers.str);

// The values that the public methods of Engine give to the page.

/** One item of the list that Engine.listWorkspaces gives. */
type WorkspaceSummary = {
  id: string;
  kind: string;
  status: string;
  reason: string | null;
  name: string | null;
  currency: string | null;
  role: string | null;
  scopes: string[];
  pending: number;
  syncFailure: string | null;
  serverProblems: number;
  download: {got: number; size: number} | null;
  snapshotNotice: {
    seq: number;
    madeAt: number | null;
    maker: string | null;
    mine: boolean;
    replaced: boolean;
  } | null;
};

/** The value that Engine.savedCopy gives. */
type SavedCopy = {
  latest: {seq: number; madeAt: number | null; maker: string | null} | null;
  unknown: boolean;
  startedFrom: {seq: number; madeAt: number | null} | null;
  checked: {at: number | null; result: string} | null;
  checking: {done: number; total: number} | null;
  mayCheck: boolean;
  monthly: boolean;
};

/** One item of the list that Engine.accounts gives. */
type AccountView = {id: string} & wire.Fields & {
    name: string;
    type: string;
    currency: string;
    minor: number;
    opening: number;
    opened: string;
    closed: boolean;
    closedAt: number | null;
    side: Side;
    balance: number;
    hasEntries: boolean;
    balancedOn: string | null;
    balancedSeq: number;
    changedSince: boolean;
    corrections: Array<{
      id: string;
      amount: number;
      date: string;
      note: string;
    }>;
    emiDues?: string[] | undefined;
    card?:
      | {
          next: string;
          statement?: undefined;
          owed?: undefined;
          paid?: undefined;
          left?: undefined;
          minimum?: undefined;
          due?: undefined;
          earlier?: undefined;
        }
      | {
          statement: string;
          owed: number;
          paid: number;
          left: number;
          minimum: number | undefined;
          due: string;
          next: string;
          earlier: Array<{
            date: string;
            owed: number;
            minimum: number | undefined;
            due: string;
          }>;
        }
      | undefined;
  };

/** The value that Engine.reconcileView gives. */
type ReconcileView = {
  base: number;
  since: string;
  first: boolean;
  entries: Array<EntryOut & {moved: number}>;
  corrections: Array<{id: string; amount: number; date: string; note: string}>;
  draft: ReconcileDraft | null;
  changed: Changed[];
  changedTotal: number;
};

/** One item of the list that Engine.memberAccounts gives. */
type MemberAccount = {
  id: string;
  name: string;
  label: string;
  currency: string;
  minor: number;
  opened: string;
  owner: string;
  ownerName: string | null;
  mine: boolean;
  member: boolean;
  stopped: boolean;
  closed: boolean;
  hasEntries: boolean;
};

/** One item of the list that Engine.sharing gives. */
type SharingRow = {
  id: string;
  name: string | null;
  listed: boolean;
  uses: boolean;
  waiting: boolean;
};

/** The value that Engine.repeating gives. */
type RepeatingView = {
  rules: Array<{
    next: string | null;
    id: string;
    kind: string;
    every: number | null;
    unit: string | null;
    last_day: boolean;
    weekends: Weekends | undefined;
    ask: boolean;
    start: string;
    ends: string | null;
    failed: {due: string; code: string} | null;
    note: string | null;
    head: string | null;
    account: string | null;
    to: string | null;
    loan: string | null;
    amount: number | null;
    currency: string | null;
    minor: number | null;
    entry: FieldsOut;
  }>;
  may: boolean;
};

/** The value that Engine.rulePage gives. */
type RulePage = {
  id: string;
  kind: string;
  every: number | null;
  unit: string | null;
  last_day: boolean;
  weekends: Weekends | undefined;
  ask: boolean;
  start: string;
  ends: string | null;
  failed: {due: string; code: string} | null;
  note: string | null;
  head: string | null;
  account: string | null;
  to: string | null;
  loan: string | null;
  amount: number | null;
  currency: string | null;
  minor: number | null;
  entry: FieldsOut;
  deleted: boolean;
  coming: Array<{
    due: string;
    day: string;
    state: 'made' | 'waiting' | 'skipped' | 'next';
    entry: FieldsOut;
    once: boolean;
  }>;
  made: Array<{
    id: string;
    type: string;
    date: string;
    amount: number | undefined;
  }>;
  by: string | null;
  before: Array<{id: string; start: string | null}>;
  may: boolean;
  today: string;
} | null;

/** One item of the list that Engine.waitingDues gives. */
type WaitingDue = {
  id: string;
  due: string;
  rule: RuleSummary;
  entry: FieldsOut;
  may: boolean;
};

/** One item of the list that Engine.upcomingReminders gives. */
type UpcomingReminder = {
  kind: string;
  due: string;
  when: string;
  ref: string;
  text: string;
  path: string;
  id: string;
  sendAt: number;
};

/** The value that Engine.importView gives. */
type ImportView = {
  accounts: Array<{
    id: string;
    name: string;
    type: string;
    currency: string;
    minor: number;
    opened: string;
    columns: ({id: string} & FieldsOut) | null;
  }>;
  known: Array<{
    id: string;
    type: string;
    account: string;
    amount: number;
    date: string;
    waiting: boolean;
  }>;
  heads: Array<{id: string; name: string; currency: string; kind: string}>;
  noteHeads: Record<string, string>;
  me: string;
  main: string | null;
  monthDay: number | null;
  may: {
    import: boolean;
    spend: boolean;
    refund: boolean;
    income: boolean;
    transfer: boolean;
    columns: boolean;
    joinSpend: boolean;
    joinIncome: boolean;
    undo: boolean;
  };
};

/** One item of the list that Engine.imports gives. */
type ImportSummary = {
  id: string;
  accounts: Array<string | null>;
  rows: number;
  saved: number;
  queued: number;
  unsent: number;
  undone: number | null;
  by: string | null;
  at: number | null;
};

/** The value that Engine.undoView gives. */
type UndoView = {
  gone: string[];
  stay: Array<
    EntryOut & {
      currency: string | undefined;
      minor: number | undefined;
      why: string;
      changedBy: string | null;
    } & {changedByName: string | null}
  >;
};

/** The value that Engine.headless gives. */
type HeadlessView = {
  rows: Array<
    EntryOut & {
      currency: string | undefined;
      minor: number | undefined;
    }
  >;
  recent: string[];
};

/** The value that Engine.debts gives. */
type DebtsView = {
  pairs: Array<{
    a: string;
    b: string;
    currency: string;
    owes: string | null;
    to: string | null;
    amount: number;
    minor: number;
    left: undefined;
    debts: Array<{
      id: string;
      seq: number;
      paid_by: string;
      amount: number;
      currency: string;
      date: string;
      paid_for: string;
      left: number;
      settled: boolean;
    }>;
    settles: Array<
      FieldsOut & {
        id: string;
        seq: number;
        paid_by: string;
        amount: number;
        currency: string;
        date: string;
      } & {paid_to: string}
    >;
  }>;
  allSquare: boolean;
  names: Record<string, {name: string | null; username: boolean}>;
  members: string[];
  me: string;
};

/** The value that Engine.history gives. */
type HistoryView = {
  deleted: boolean;
  changes: Array<{
    seq: number;
    action: string;
    by: string;
    byName: string | null;
    byIsUsername: boolean;
    at: number;
    fields: Array<{field: string; to: string | null}>;
  }>;
  now: Array<{field: string; to: string}>;
};

/** The value that Engine.drafts gives. */
type DraftsView = {
  drafts: Array<{
    id: string;
    month: string;
    name: string;
    reason: string;
    by: string;
    at: number | null;
    changes: number;
    live: {by: string; at: number | null} | null;
    behind: boolean;
  }>;
  next: string;
  nextName: string;
  names: Record<string, {name: string | null; username: boolean}>;
};

/** The value that Engine.draft gives. */
type DraftView = {
  id: string;
  month: string;
  name: string;
  prev: string;
  reason: string;
  by: string;
  live: {by: string; at: number | null} | null;
  started: boolean;
  moved: {name: string; to: string} | null;
  behind: {id: string; reason: string; name: string} | null;
  later: Array<{from: string; name: string; reason: string}>;
  against: {id: string | null; reason: string; name: string} | null;
  currency: string | null;
  minor: number;
  groups: Array<{
    id: string;
    name: string;
    colour: string | undefined;
    heads: Array<{
      id: string;
      name: string;
      kind: string;
      currency: string;
      minor: number;
      refill: boolean;
      own: boolean;
      live: wire.Fields;
      draft: wire.Fields;
      perMonth: {live: number; draft: number};
      changed: boolean;
      note: string | null;
      answer: {[key: string]: wire.Value} | null;
      stop: {
        how: wire.Value;
        into: Array<{head: string; part: number; name: string | null}>;
      } | null;
      added: boolean;
      balance: number;
      pausedFrom: string | null;
    }>;
  }>;
  changes: number;
  household: boolean;
  names: Record<string, {name: string | null; username: boolean}>;
  members: string[];
  check: {
    heads: {live: number; draft: number};
    expected: {
      live: wire.Value | null;
      draft: wire.Value | null;
      changed: boolean;
    } | null;
    ratio: {
      live: Array<{member: string; part: number}> | null;
      draft: Array<{member: string; part: number}> | null;
      changed: boolean;
    } | null;
  };
};

/** The value that Engine.headMonth gives. */
type HeadMonthView = {
  head: {
    id: string;
    name: string;
    kind: string;
    currency: string;
    minor: number;
  };
  name: string;
  start: string;
  given: number;
  movedIn: number;
  movedOut: number;
  carried: number;
  spent: number;
  refunded: number;
  handed: number;
  got: number;
  left: number;
  paused: boolean;
  entries: Array<
    EntryOut & {moved: number} & {wasHead?: string | null} & {
      byName: string | null;
      byIsUsername: boolean;
    }
  >;
};

/** One item of the list that Engine.tags gives. */
type TagCount = {tag: string; count: number};

/** The value that Engine.tagEntries gives. */
type TagEntries = {
  tag: string;
  entries: Array<EntryOut & {currency: string | null}>;
  mine: number;
};

/** The value that Engine.pivot gives. */
type PivotView = {
  rows: string;
  cols: string;
  fig: string;
  in: string;
  range: string;
  from: string;
  to: string;
  cols_: string[];
  main: string | null;
  mainMinor: number;
  missing: number;
  tables: Array<{
    currency: string;
    foot: {cells: Array<number | null>; total: number | null};
    minor: number;
    rows: Array<PivotRow & {label: string; colour: string | null}>;
  }>;
  currencies: string[];
  blank: boolean;
  options: {
    groups: Array<{id: string; name: string}>;
    heads: Array<{id: string; name: string; group: string}>;
    accounts: Array<{id: string; name: string}>;
    tags: string[];
  };
};

/** One item of the list that Engine.views gives. */
type SavedView = {
  id: string;
  name: string;
  path: string;
  query: string;
  who: string;
  roles: string[];
  members: string[];
  by: string;
  byName: string;
  mine: boolean;
  may: boolean;
  copy: boolean;
  vars: ViewVar[];
  roleNames: string[];
};

/** The value that Engine.exportStatus gives. */
type ExportStatus = {
  last: {day: string; kind: string; by: string; byName: string} | null;
  mine: string | null;
  reminded: boolean;
  off: boolean;
  until: number | null;
  allOff: boolean;
  auto: {every: string; to: string};
  myAuto: {every: string; to: string};
  mayAuto: boolean;
  backedUp: boolean;
  due: boolean;
};

/** The value that Engine.projection gives. */
type ProjectionView = {
  from: string;
  name: string;
  currency: string | null;
  minor: number;
  household: boolean;
  draft: {id: string | null; reason: string; live: boolean} | null;
  months: Array<{
    start: string;
    name: string;
    live: {given: number; expected: number | null; left: number | null};
    draft: {given: number; expected: number | null; left: number | null} | null;
  }>;
  heads: Array<{
    id: string;
    name: string;
    kind: string;
    currency: string;
    minor: number;
    group: string;
    live: Array<number | null> | undefined;
    draft: Array<number | null> | null;
  }>;
  groups: Array<{id: string; name: string}>;
  targets: Array<{
    id: string;
    name: string;
    currency: string;
    minor: number;
    live:
      | {
          stopped: string;
          reached?: undefined;
          target?: undefined;
          short?: undefined;
          need?: undefined;
          later?: undefined;
        }
      | {
          stopped?: undefined;
          reached: string;
          target: number | undefined;
          short?: undefined;
          need?: undefined;
          later?: undefined;
        }
      | {
          stopped?: undefined;
          reached?: undefined;
          target?: undefined;
          short: string;
          need: number | undefined;
          later?: undefined;
        }
      | {
          stopped?: undefined;
          reached?: undefined;
          target?: undefined;
          short?: undefined;
          need?: undefined;
          later: boolean;
        }
      | undefined;
    draft:
      | {
          stopped: string;
          reached?: undefined;
          target?: undefined;
          short?: undefined;
          need?: undefined;
          later?: undefined;
        }
      | {
          stopped?: undefined;
          reached: string;
          target: number | undefined;
          short?: undefined;
          need?: undefined;
          later?: undefined;
        }
      | {
          stopped?: undefined;
          reached?: undefined;
          target?: undefined;
          short: string;
          need: number | undefined;
          later?: undefined;
        }
      | {
          stopped?: undefined;
          reached?: undefined;
          target?: undefined;
          short?: undefined;
          need?: undefined;
          later: boolean;
        }
      | null;
  }>;
};

/** The value that Engine.scenarios gives. */
type ScenariosView = {
  currency: string | null;
  minor: number;
  household: boolean;
  now: {
    income: number;
    head: Record<string, number>;
    group: Record<string, number>;
  };
  scenarios: Array<{
    id: string;
    name: string;
    income: number;
    places: Array<{
      kind: 'head' | 'group' | 'account';
      id: string;
      amount?: number;
      part?: number;
      rest?: boolean;
      n: number;
      name: string | null;
    }>;
    total: number;
    left: number;
  }>;
  heads: Array<{id: string; name: string; group: string}>;
  groups: Array<{id: string; name: string}>;
  accounts: Array<{id: string; name: string}>;
};

/** One item of the list that Engine.accountEntries gives. */
type AccountEntry = EntryOut & {moved: number} & {
  changedSeq?: number;
  changedBy?: string;
  changedAt?: number;
} & {
  byName: string | null;
  byIsUsername: boolean;
  changedByName: string | null;
  changedByIsUsername: boolean;
};

/** The value that Engine.log gives. */
type LogView = {
  rows: LogRow[];
  names: Record<string, {name: string | null; username: boolean}>;
  roles: Record<string, string>;
  seen: number;
  applied: number;
};

/** One item of the list that Engine.attention gives. */
type AttentionItem = {
  id: number;
  workspace_id: string;
  code: string;
  entity_type: string | null;
  action: string | null;
  client_time: number | null;
  fields: string[];
};

/** One item of the list that Engine.members gives. */
type MemberView = {
  userId: string;
  name: string | null;
  nameIsUsername: boolean;
  role: string;
  roleName: string;
  me: boolean;
  fingerprint: string;
};

/** One item of the list that Engine.roles gives. */
type RoleSummary = {id: string; name: string; preset: boolean; members: number};

/** One item of the list that Engine.waitingToJoin gives. */
type JoinRequest = {
  workspaceId: string;
  requestedAt: number;
  validUntil: number | null;
  cancelled: boolean;
};

/** One item of the list that Engine.openInvites gives. */
type OpenInvite = {
  id: string;
  role: string;
  roleName: string;
  by: string | null;
  madeAt: number | null;
  expires: number;
  waiting: boolean;
};

/** The value that Engine.workspaceProblems gives. */
type WorkspaceProblems = {
  status: string;
  serverProblems: Array<{seq: number; verdict: string; author: Bytes | null}>;
  snapshots: Array<{
    kind: string;
    seq: number | null;
    at: number;
    why: string | null;
    size: number | null;
    maker: string | null;
  }>;
};

/** The value that Engine.entity gives. */
type EntityView = {
  fields: wire.Fields;
  deleted: boolean;
  conflict: boolean;
  pending?: boolean;
};

/**
 * The engine of the app on this device.
 *
 * It holds accounts, the unlock step, devices, workspaces, membership and sync.
 */
export class Engine {
  readonly api: Api;
  private storage: Storage;
  private origin: string;
  private db!: Db;
  private account: AccountRow | null = null;
  private workspaces = new Map<string, Workspace>();
  private listeners = new Set<(e: EngineEvent) => void>();
  private reauthAt = 0;
  // For each workspace (and for "all"): the latest sync.
  private running = new Map<string, Promise<void>>();
  // For each workspace (and for "all"): one sync in the queue that did not
  // start yet.
  private waiting = new Map<string, Promise<void>>();
  // The data that each top-up ran on the last time (review C.4.1).
  private toppedUp = new Map<string, string>();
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
  /**
   * Get the live entries.
   *
   * Read them only one time while nothing changes (review C.4.8).
   *
   * @param ws - The workspace.
   * @returns The live entries.
   */
  private liveOnce(ws: Workspace): ReturnType<Workspace['liveEntries']> {
    if (this.liveKept?.ws !== ws || this.liveKept.v !== ws.version)
      this.liveKept = {ws, v: ws.version, list: ws.liveEntries()};
    return this.liveKept.list;
  }
  // The joined workspaces where the display name of this member is not set
  // yet.
  private needsProfile = new Set<string>();
  // Workspace hex -> the cause of the failure of its last sync.
  // The value stays until a sync works.
  private failures = new Map<string, string>();
  online = true;
  status: Status = 'signed_out';

  /**
   * Make the engine.
   *
   * @param api - The client for the server.
   * @param storage - The storage for the databases.
   * @param origin - The origin of the app, for the links of pairings and
   *   invites.
   */
  constructor(api: Api, storage: Storage, origin: string) {
    this.api = api;
    this.storage = storage;
    this.origin = origin;
  }

  /**
   * Add a listener for the events of the engine.
   *
   * @param listener - The listener.
   * @returns A function that removes the listener.
   */
  on(listener: (e: EngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Send an event to each listener.
   *
   * @param e - The event.
   */
  private emit(e: EngineEvent): void {
    for (const l of this.listeners) l(e);
  }

  /**
   * Set the status, and tell the listeners.
   *
   * @param status - The new status.
   */
  private setStatus(status: Status): void {
    this.status = status;
    this.emit({type: 'status', status});
  }

  /**
   * Open the database of the device, and read the account.
   *
   * @returns The status: signed out, locked or ready.
   */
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

  // --- The identity of this device ------------------------------------------

  /**
   * Get the ids and the keys of the user and of this device.
   *
   * @returns The ids and the keys.
   *   It includes the next exchange and identity keys if `pending_keys` has
   *   them.
   * @throws Error if the account is locked.
   * @throws Malformed if a column has an incorrect type.
   */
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

  /**
   * Get the user id of the account, as hex.
   *
   * @returns The user id, as hex.
   */
  private get userHex(): string {
    return wire.hex(this.account!.user_id);
  }

  /**
   * Tell the user and the device of this engine.
   *
   * @returns The user id, the username, the device id and the device name.
   *   Or null if no account is signed in.
   */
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

  /**
   * Calculate the fingerprint of an account.
   *
   * The fingerprint is the BLAKE2b of the public identity key and the public
   * exchange key, as 8 groups of 4 digits (protocol.md, Keys).
   *
   * @param identityPk - The public identity key.
   * @param exchangeKey - The public exchange key.
   * @returns The fingerprint.
   */
  static fingerprint(identityPk: Bytes, exchangeKey: Bytes): string {
    const h = wire.blake2b(wire.concat(identityPk, exchangeKey));
    const view = new DataView(h.buffer, h.byteOffset, h.length);
    return Array.from({length: 8}, (group, i) =>
      String(view.getUint32(i * 4) % 10000).padStart(4, '0')
    ).join(' ');
  }

  // --- Requests, with the state of the session ------------------------------

  /**
   * Set the online state, and tell the listeners if it changes.
   *
   * @param online - True if the device is online.
   */
  private setOnline(online: boolean): void {
    if (online === this.online) return;
    this.online = online;
    this.emit({type: 'online', online});
  }

  /**
   * Send a request, and keep the online state and the session state.
   *
   * If another device revoked this device, the call removes the copy on this
   * device. If the session ended, the status changes to `session_expired`.
   *
   * @param fn - The request.
   * @returns The response.
   * @throws The error of the request.
   */
  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      const result = await fn();
      this.setOnline(true);
      return result;
    } catch (e) {
      if (e instanceof ApiError) this.setOnline(e.code !== 'offline');
      if (e instanceof ApiError && e.code === 'device_revoked') {
        // Another device revoked this device. Thus, this copy goes
        // (protocol.md, Data on the device).
        await this.wipe();
        throw e;
      }
      if (e instanceof ApiError && e.code === 'not_signed_in' && this.account)
        this.setStatus('session_expired');
      throw e;
    }
  }

  /**
   * Send a GET request.
   *
   * @param path - The path of the endpoint.
   * @returns The response.
   * @throws ApiError if the device is offline or the server gives an error.
   */
  private get = (path: string) => this.call(() => this.api.get(path));
  /**
   * Send a POST request.
   *
   * @param path - The path of the endpoint.
   * @param body - The body of the request.
   * @returns The response.
   * @throws ApiError if the device is offline or the server gives an error.
   */
  private post = (path: string, body: Json = {}) =>
    this.call(() => this.api.post(path, body));

  /**
   * Get the setup of the server.
   *
   * @returns The setup.
   * @throws ApiError if the device is offline or the server gives an error.
   * @throws Malformed if a field has the wrong type.
   */
  async setup(): Promise<Setup> {
    const r = await this.api.get('setup');
    return {
      first_account: readers.bool(r.first_account, 'first_account'),
      signups_open: readers.bool(r.signups_open, 'signups_open'),
      landing: readers.bool(r.landing, 'landing'),
      console: readers.bool(r.console, 'console'),
    };
  }

  // --- Sign-up and sign-in --------------------------------------------------

  /**
   * Make a new recovery code.
   *
   * @returns The recovery code, as text.
   */
  newRecoveryCode(): string {
    return wire.recoveryCodeText(f.random(20));
  }

  /**
   * Make the id and the keys of a new device.
   *
   * @param name - The name of the device.
   * @returns The device row.
   */
  private newDevice(name: string): DeviceRow {
    return {
      device_id: f.newId(),
      device_name: name,
      device_sign_seed: f.random(32),
      device_exchange_sk: f.random(32),
    };
  }

  /**
   * Write a device in the form that the server reads.
   *
   * @param d - The device.
   * @returns The id, the name and the public keys of the device.
   */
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

  /**
   * Make the fields of the device entry for this device.
   *
   * @returns The id, the public keys and the name of the device.
   */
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

  /**
   * Save the account on this device, and keep it in memory.
   *
   * @param a - The account.
   */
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

  /**
   * Make a new account, with this device and a personal workspace.
   *
   * The recovery code comes from `newRecoveryCode()`.
   * Before the sign-up, the screen shows the code.
   * Then the user confirms that the code is saved.
   *
   * @param o - The username, the password, the name of the device and the
   *   recovery code.
   * @throws Error if an account is signed in on this device.
   * @throws ApiError if the server refuses the sign-up.
   */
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
    this.account = account; // Only in memory, until the server accepts it.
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
    // A sign-up is a password check, also on the server.
    this.reauthAt = Date.now();
    await this.addWorkspace(ws, 'personal', true, null, false);
    // The first sync writes the profile, and sends it.
    this.needsProfile.add(wire.hex(ws));
    this.setStatus('ready');
    // One pass, with the response of the sign-up for the account.
    await this.syncAll(given);
  }

  /**
   * Make the first entries of a new workspace.
   *
   * The entries are `create`, then the certificate of this device.
   *
   * @param me - The ids and the keys of the user.
   * @param ws - The id of the workspace.
   * @param kind - The kind of the workspace.
   * @param key - The workspace key.
   * @returns The two signed entries.
   */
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

  /**
   * Stretch a password with the salt and the settings that the server gives.
   *
   * @param username - The username.
   * @param password - The password.
   * @returns The auth key, the password key, and the challenge of the server
   *   (or null).
   * @throws Error if the server asks for password settings that ironbank does
   *   not permit.
   * @throws ApiError if the device is offline or the server gives an error.
   * @throws Malformed if the answer of the server has a field of the wrong
   *   type.
   */
  private async stretchFor(
    username: string,
    password: string
  ): Promise<{authKey: Bytes; passwordKey: Bytes; challenge: Bytes | null}> {
    const s = await this.api.post('salt', {username});
    const salt = wire.b64d(readers.str(s.salt, 'salt'));
    // T2b: If a server lowers these, it gets a password that is easy to guess.
    // Thus, never go below the minimum of protocol.md.
    // If a server raised them too much, the device would stop responding.
    /**
     * Find if a setting of the server is in the permitted range.
     *
     * @param k - The name of the setting.
     * @returns True if the value is a number from the minimum to the maximum.
     */
    const within = (k: 'opslimit' | 'memlimit') => {
      const v = s[k];
      return typeof v === 'number' && v >= KDF[k] && v <= KDF_MAX[k];
    };
    if (salt.length !== 16 || !within('opslimit') || !within('memlimit')) {
      throw new Error(
        'the server asked for password settings that ironbank does not allow. Possibly, a person tampered with the server'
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

  /**
   * Sign in with a username and a password.
   *
   * @param o - The username, the password and the name of the device.
   * @returns The status after the sign-in: ready or locked.
   * @throws Error if the server asks for password settings that ironbank does
   *   not permit, or if the keys of the account do not match.
   * @throws ApiError if the server refuses the sign-in.
   * @throws Malformed if a value from the server has an incorrect type.
   */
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
    // A new sign-in on this device (after its session expired) keeps the
    // device and its saved copy.
    const same = this.account?.username === username;
    if (this.account && !same) await this.wipe();
    const device = same ? this.account! : this.newDevice(o.deviceName);
    // A device that this account already has signs the challenge.
    // Thus, the server can let it go past the limit for each username
    // (review A.13).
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
      // This occurs after a sign-in reset.
      // Unlock with another device or with the recovery code.
      this.setStatus('locked');
    }
    if (this.status === 'ready') await this.syncAll(me);
    return this.status;
  }

  // --- Passkeys -------------------------------------------------------------
  // The page runs the prompt of the browser, because it cannot run in a worker.
  // Then the page gives the result back.

  /**
   * Get the passkey options for the browser.
   *
   * The page gives the options to the browser as they came.
   *
   * @param kind - The step: register, sign in or reauth.
   * @returns The options.
   * @throws ApiError if the device is offline or the server gives an error.
   */
  async passkeyOptions(kind: 'register' | 'signin' | 'reauth'): Promise<Json> {
    return kind === 'signin'
      ? this.api.post('passkeys/signin/options')
      : this.post(`passkeys/${kind}/options`);
  }

  /**
   * Get the passkeys of the account.
   *
   * @returns The passkeys.
   * @throws ApiError if the device is offline or the server gives an error.
   * @throws Malformed if a passkey is not valid.
   */
  async passkeys(): Promise<Passkey[]> {
    return readers.listOf(
      (await this.get('passkeys')).passkeys,
      readPasskey,
      'passkeys'
    );
  }

  /**
   * Add a passkey to the account.
   *
   * @param credential - The credential from the browser.
   * @param name - The name of the passkey.
   * @throws ApiError if the server refuses the passkey.
   */
  async addPasskey(credential: Json, name: string): Promise<void> {
    await this.post('passkeys/register', {credential, name});
  }

  /**
   * Confirm the identity of the user again with a passkey (a reauth).
   *
   * @param credential - The credential from the browser.
   * @throws ApiError if the server refuses the passkey.
   */
  async reauthWithPasskey(credential: Json): Promise<void> {
    await this.post('passkeys/reauth', {credential});
    this.reauthAt = Date.now();
  }

  // --- Push ------------------------------------------------------------------
  // The page subscribes in the browser.
  // The server keeps one push subscription for each device.

  /**
   * Get the public key of the server for push.
   *
   * @returns The public key.
   * @throws ApiError if the device is offline or the server gives an error.
   * @throws Malformed if the key is not a string.
   */
  async pushKey(): Promise<string> {
    return readers.str((await this.get('push/key')).public_key, 'public_key');
  }

  /**
   * Send the push subscription of this device to the server.
   *
   * @param subscription - The push subscription, as the browser gives it.
   * @throws ApiError if the device is offline or the server gives an error.
   */
  async savePushSubscription(subscription: Json): Promise<void> {
    // Send it again when the browser changes it, and also one time each day.
    // The server removes a push subscription that the push service calls gone.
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

  /**
   * Remove the push subscription of this device from the server.
   *
   * @throws ApiError if the device is offline or the server gives an error.
   */
  async removePushSubscription(): Promise<void> {
    await this.call(() => this.api.request('DELETE', 'push/subscription'));
    this.db.exec('delete from push_sent');
  }

  /**
   * Sign in with a passkey.
   *
   * A passkey signs in, but it does not unlock the data (protocol.md).
   * Thus, a new device stays locked until it gets approval, or until the user
   * gives the recovery code.
   * A new sign-in on this device (after its session expired) keeps the device
   * as it was.
   *
   * @param credential - The credential from the browser.
   * @param deviceName - The name for a new device.
   * @returns The status after the sign-in: ready or locked.
   * @throws ApiError if the server refuses the passkey.
   * @throws Malformed if a value from the server has an incorrect type.
   */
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

  /**
   * Sign in with the one-time link that the server admin printed
   * (`reset_signin`).
   *
   * This sets a new password and signs in.
   * But the data stays locked until a device approval or the recovery code.
   * Then `changePassword()` locks the master key with the password.
   *
   * @param o - The link, the new password and the name of the device.
   * @returns The status, which is locked.
   * @throws ApiError if the server refuses the link.
   * @throws Malformed if a value from the server has an incorrect type.
   */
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

  /**
   * Open the key bundle with the master key.
   *
   * Then make sure that it matches the public keys of the account.
   *
   * @param umk - The master key.
   * @param me - The account, as the server tells it.
   * @throws Error if the master key does not open the key bundle, or if the
   *   keys do not match.
   * @throws Malformed if a value from the server has an incorrect type.
   */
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
      throw new Error("the master key does not open this account's keys");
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
      throw new Error(
        "the account's public keys do not match its private keys"
      );
    this.saveAccount({...a, ...keysOf(umk, b)});
    this.setStatus('ready');
  }

  /**
   * Unlock this device with the recovery code.
   *
   * @param code - The recovery code.
   * @throws Error if the recovery code is not correct, or if the keys of the
   *   account do not match.
   * @throws ApiError if the device is offline or the server gives an error.
   */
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
      throw new Error('that recovery code is not correct');
    }
    this.unlock(umk, me);
    await this.syncAll(me);
  }

  /**
   * Find if the user must set a password again.
   *
   * This is for an unlock without the password (device approval or recovery
   * code). A user whose sign-in was reset sets a password again.
   * Then the password also unlocks the data.
   *
   * @returns True if the account has a password, but the password does not
   *   lock the master key.
   * @throws ApiError if the device is offline or the server gives an error.
   */
  async needsPassword(): Promise<boolean> {
    // The data of the last sync, if there was a sync.
    const me = this.lastMe ?? readMe(await this.get('me'));
    return me.has_password === true && !me.umk_by_password;
  }

  // --- Approval of a new device (protocol.md, Adding a device) --------------

  /**
   * Start a pairing, on the new device.
   *
   * The new device is signed in, but it is still locked.
   * The screen shows the link (as a QR code) and the code to type.
   *
   * @returns The link and the code.
   * @throws ApiError if the device is offline or the server gives an error.
   * @throws Malformed if a value from the server has an incorrect type.
   */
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

  /**
   * Do one check for approval, on the new device.
   *
   * @returns True when the device is unlocked.
   *   False if the pairing does not have approval yet.
   * @throws Error if no pairing started, or if the approval did not come from
   *   the other device of the user.
   * @throws ApiError if the device is offline or the server gives an error.
   * @throws Malformed if a column or a value from the server has an incorrect
   *   type.
   */
  async checkPairing(): Promise<boolean> {
    const a = this.account!;
    const row = this.db.selectObject('select pairing_id, secret from pairing');
    if (!row) throw new Error('start again to approve this device');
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
      throw new Error('the approval did not come from your other device');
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

  /**
   * Find the name of a new device that waits, on an existing device.
   *
   * The screen shows the name before the approval.
   * The new device chose the name.
   * Thus, the name is a cue, but it is not a check.
   *
   * @param scannedOrTyped - The scanned link or the typed code.
   * @returns The name of the new device.
   * @throws Error if no new device waits with that code.
   * @throws ApiError if the device is offline or the server gives an error.
   */
  async waitingDevice(scannedOrTyped: string): Promise<string> {
    return (await this.waitingPairing(scannedOrTyped)).match.device_name;
  }

  /**
   * Approve a new device: send the master key to it, sealed.
   *
   * @param scannedOrTyped - The scanned link or the typed code.
   * @returns The name of the new device.
   * @throws ApiError if the last reauth is too old (D6), if the device is
   *   offline, or if the server gives an error.
   * @throws Error if no new device waits with that code.
   */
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

  /**
   * Find the new device that the link or the code refers to.
   *
   * The match uses its secret, and never other data that the page sends.
   *
   * @param scannedOrTyped - The scanned link or the typed code.
   * @returns The pairing and the secret.
   * @throws Error if no new device waits with that code.
   * @throws ApiError if the device is offline or the server gives an error.
   * @throws Malformed if a value from the server has an incorrect type.
   */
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
    // For a typed code, the key comes from the server.
    // Thus, the MAC with the typed secret proves that it is the key of the new
    // device.
    const match = pairings.find(p => {
      const key = wire.b64d(p.exchange_pk);
      return (
        (!pk || wire.equal(pk, key)) &&
        wire.equal(wire.pairingMac(secret, key), wire.b64d(p.mac))
      );
    });
    if (!match)
      throw new Error('no new device waits for approval with that code');
    return {match, secret};
  }

  // --- Sensitive steps (D6) -------------------------------------------------

  /**
   * Confirm the password again, for sensitive steps.
   *
   * @param password - The password.
   * @throws ApiError if the server refuses the password.
   */
  async reauth(password: string): Promise<void> {
    await this.checkPassword(password);
  }

  /**
   * Make sure that the password is correct, with the server.
   *
   * @param password - The password.
   * @returns The `password_key`, after the server confirms the password.
   * @throws ApiError if the server refuses the password.
   */
  private async checkPassword(password: string): Promise<Bytes> {
    const {authKey, passwordKey} = await this.stretchFor(
      this.account!.username,
      password
    );
    await this.post('reauth', {auth_key: wire.b64e(authKey)});
    this.reauthAt = Date.now();
    return passwordKey;
  }

  /**
   * Make sure that the last reauth is not older than 5 minutes.
   *
   * The page also uses this for its own sensitive steps.
   * For example, the page uses it to turn the app lock on or off.
   *
   * @throws ApiError `reauth_required` if the last reauth is too old.
   */
  requireReauth(): void {
    if (Date.now() - this.reauthAt > REAUTH_MS)
      throw new ApiError(403, 'reauth_required', {
        message: 'Type your password again first.',
      });
  }

  /**
   * Set a new password, and lock the master key with it.
   *
   * @param password - The new password.
   * @throws ApiError if the device is offline or the server gives an error.
   */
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

  /**
   * Get the recovery code of the account.
   *
   * @returns The recovery code, as text.
   * @throws ApiError `reauth_required` if the last reauth is too old.
   */
  recoveryCode(): string {
    this.requireReauth();
    return wire.recoveryCodeText(this.account!.recovery_code!);
  }

  /**
   * Replace the recovery code with a new code.
   *
   * The server gets a new recovery copy of the master key, and a key bundle
   * that holds the new code.
   *
   * @returns The new recovery code.
   * @throws ApiError if the last reauth is too old, if the device is offline,
   *   or if the server gives an error.
   */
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

  // --- Sign-out and the removal of the data ---------------------------------

  /**
   * Sign out of this device.
   *
   * First, this sends the changes that wait.
   * It returns the changes that it still cannot send (for example, offline).
   * Then it erases nothing, unless `erase` is set. The page asks first.
   *
   * @param erase - True to sign out and erase the changes that it cannot send.
   * @returns The changes that it cannot send, or an empty list after the
   *   sign-out.
   */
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
    // Send no alerts to a browser where no one is signed in.
    await this.removePushSubscription().catch(() => {});
    await this.api.post('signout').catch(() => {});
    // A request that did not complete yet now finds no session.
    // Thus, the status is signed out, not "session expired".
    this.account = null;
    await this.wipe();
    return [];
  }

  /**
   * Remove all the data on this device, and set the status to signed out.
   */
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

  // --- Devices ---------------------------------------------------------------

  /**
   * List the devices of the account.
   *
   * The list has the devices that the server lists.
   * It also has each revoke that this device started but did not complete.
   * (The server does not list those now.)
   *
   * @returns The devices.
   * @throws ApiError if the device is offline or the server gives an error.
   * @throws Malformed if a device is not valid.
   */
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
    // Also show your certificates in the logs that the server did not list.
    // Thus, the server cannot hide one from you (review B.1.2).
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

  /**
   * Revoke another of your devices (after a reauth).
   *
   * If the device is lost or stolen, the keys of the account are also replaced
   * (D7). The password is necessary to lock the new master key.
   * The function returns the new recovery code, and the screen must show it.
   * It is safe to run this again after a failure. It skips the steps that are
   * done.
   *
   * @param deviceId - The id of the device.
   * @param lost - True if the device is lost or stolen.
   * @param password - The password, to lock the new master key.
   * @returns The new recovery code if the device is lost, or null if not.
   * @throws Error if the password is necessary, but it is not given.
   * @throws ApiError if the device is offline or the server gives an error.
   * @throws Malformed if a value from the server has an incorrect type.
   */
  async revokeDevice(
    deviceId: string,
    lost: boolean,
    password?: string
  ): Promise<string | null> {
    // D7 locks the new master key with the password.
    // Thus, the password check occurs before a change occurs.
    const passwordKey =
      lost && password !== undefined
        ? await this.checkPassword(password)
        : null;
    if (lost && !passwordKey && (await this.get('me')).has_password)
      throw new Error('type your password to replace your keys');
    // The device stays in the list, with Finish, until all the steps are done.
    // It gets its name while the server still lists it.
    // A retry keeps that name.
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
        // An earlier try revoked it.
      } else {
        // The server refused a first try (for example, the password check is
        // too old). Nothing occurred, thus there is nothing to finish.
        // After a retry, a server error or no connection, the device stays in
        // the list. The server possibly received an earlier try.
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
      // Its certificate possibly arrived after this device last read the log.
      await this.pull(ws);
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

  /**
   * Replace the keys of the account, after the revoke of a lost device.
   *
   * You can run this again after a failure.
   * It saves the new keys before the first workspace gets them.
   * If it runs again, it uses the same keys.
   *
   * @param passwordKey - The key to lock the new master key, or null if the
   *   account has no password.
   * @returns The new recovery code.
   * @throws ApiError if the device is offline or the server gives an error.
   */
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
      // `revokeDevice`, the only caller, read each workspace just before.
      if (
        wire.equal(
          ws.state.members.get(this.userHex)!.identityPk,
          identity.publicKey
        )
      )
        continue; // An earlier run did it.
      const proof = sodium.crypto_sign_detached(
        wire.replaceKeysProofInput(
          ws.id,
          old.identityPk,
          identity.publicKey,
          newExchangePk
        ),
        identity.privateKey
      );
      // The key of each epoch, sealed to the new exchange key.
      // The function calculates them after it reads the latest log.
      await this.postControl(ws, () => ({
        type: 'replace-keys',
        fields: {
          identity_pk: identity.publicKey,
          exchange_pk: newExchangePk,
          proof,
          keep: a.device_id,
        }, // Its other certificates are removed.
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
      }), // None for an account that has only passkeys.
    });
    this.saveAccount({...a, ...p});
    this.db.exec('delete from pending_keys');
    // The devices of the earners (this device also) rotate each workspace.
    await this.syncAll();
    return code;
  }

  // --- Workspaces ------------------------------------------------------------

  // The workspaces that this device added, by the time of the add.
  // A refresh takes a workspace as gone only if the device had it before the
  // refresh asked for its list.
  private adds = 0;
  private addedAt = new Map<string, number>();

  /**
   * Add a workspace to this device, open it, and sync it.
   *
   * @param id - The id of the workspace.
   * @param kind - The kind of the workspace.
   * @param saved - True to save the copy on this device.
   * @param createHash - The hash of its `create` entry, or null.
   * @param sync - False to not sync it now.
   * @returns The workspace.
   */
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

  /**
   * Open a workspace, or get it if it is open.
   *
   * @param hex - The id of the workspace, as hex.
   * @returns The workspace.
   * @throws Error if this device does not have the workspace.
   * @throws Malformed if a column has an incorrect type.
   */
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

  /**
   * Open all the workspaces that have the status `ok`.
   *
   * @returns The workspaces.
   */
  private async activeWorkspaces(): Promise<Workspace[]> {
    const rows = this.db.selectObjects(
      "select id from workspaces where status = 'ok'"
    );
    return Promise.all(rows.map(r => this.open(wire.hex(readers.bytes(r.id)))));
  }

  /**
   * List the workspaces on this device, for the page.
   *
   * @returns For each workspace: its id, kind, status, reason, name, main
   *   currency, role and scopes. Also the count of changes that wait, the
   *   sync failure, the count of server problems, the download and the
   *   snapshot notice.
   * @throws Malformed if a column or a field has an incorrect type.
   */
  async listWorkspaces(): Promise<WorkspaceSummary[]> {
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
        // The main currency, after it is set.
        currency: readers.opt(readers.str)(own?.currency) ?? null,
        role: member?.active ? member.role : null,
        // What this user can write in this workspace.
        scopes: member?.active ? [...rules.scopes(ws.state, this.userHex)] : [],
        pending: Number(
          this.db.selectValue(
            'select count(*) from outbox where workspace_id = ?',
            [readers.bytes(r.id)]
          )
        ),
        syncFailure: this.failures.get(hex) ?? null,
        serverProblems: ws.serverProblems().length,
        // A snapshot that comes in now (7a).
        download: this.downloads.get(hex) ?? null,
        // A difference that a check found (13a).
        snapshotNotice: this.snapshotNotice(ws),
      });
    }
    return out;
  }

  /**
   * Make a new household.
   *
   * @param name - The name of the household.
   * @returns The id of the household, as hex.
   * @throws ApiError if the device is offline or the server gives an error.
   */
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
    await this.sync(hex); // This sends the two changes together.
    return hex;
  }

  // The account, as the server told it in the last refresh.
  private lastMe: ServerMe | null = null;
  /**
   * Read the workspace list from the server, and add the new workspaces.
   *
   * A new workspace was made on another device, or the user joined it.
   * The device keeps a workspace that the server does not list now, and marks
   * it "gone". The server can be wrong (for example, after a restore from an
   * old backup). Also, members who left keep what they had.
   *
   * @param given - The account as the server told it, if the caller has it.
   * @param asOf - The count of workspaces that this device added when it asked
   *   for the list. A workspace added after that cannot be in the list yet.
   *   Before this, a household made during a refresh was taken as gone, and
   *   its first changes were refused.
   * @throws ApiError if the device is offline or the server gives an error.
   * @throws Malformed if a column has an incorrect type.
   */
  private async refresh(given?: Json, asOf = this.adds): Promise<void> {
    const me = (this.lastMe = readMe(given ?? (await this.get('me'))));
    if (this.lockIfReplaced(me)) return;
    const listed = new Map(
      me.workspaces.map(w => [wire.hex(f.uuidBytes(w.id)), w])
    );
    // A change to the list itself.
    // A status change announces its own workspace.
    let changed = false;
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
            'you are no longer a member, or the server lost it'
          );
          this.notify(
            `gone:${hex}:${Date.now()}`,
            'gone',
            readers.bytes(r.id),
            Date.now()
          ); // A leave removes the row first.
        }
        continue;
      }
      if (r.status === 'gone') this.setWorkspaceStatus(hex, 'ok', null);
    }
    for (const [hex, w] of listed) {
      // Let in: new on this device, or a former member who is back in a
      // workspace that this device still holds, with the mark "gone".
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
        // Viewers do not keep a saved copy (prompt_enhancement.md, Decisions).
        this.db.exec({
          sql: 'insert into workspaces (id, kind, saved, create_hash) values (?, ?, ?, ?)',
          bind: [
            wire.fromHex(hex),
            w.kind,
            // A custom role starts with no saved copy.
            // The first sync saves the copy if the role writes.
            ['earner', 'spender'].includes(w.role) ? 1 : 0,
            readers.opt(readers.bytes)(joining?.create_hash) ?? null,
          ],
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
        ); // Each time that it waits.
    }
    this.db.exec({
      sql: 'delete from notifications where at < ?',
      bind: [Date.now() - 90 * 86_400_000],
    });
    if (changed) this.emit({type: 'workspaces'});
  }

  /**
   * Lock this device if another device replaced the keys of the account (D7).
   *
   * Then this device must unlock again (with the password, the recovery code
   * or another device). After that, it can read keys sealed to the new keys.
   * A key replacement that this device does itself (`pending_keys`) is not
   * from another device.
   *
   * @param me - The account, as the server tells it.
   * @returns True if this device is locked now.
   */
  private lockIfReplaced(me: ServerMe): boolean {
    const a = this.account!;
    if (this.db.selectValue('select 1 from pending_keys')) return false;
    // The sync of another workspace, at the same time, locked it just now.
    if (!a.umk) return true;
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

  /**
   * Remove the local copy of a workspace.
   *
   * The next open starts the copy again, empty.
   *
   * @param hex - The id of the workspace, as hex.
   */
  private discardCopy(hex: string): void {
    this.workspaces.delete(hex);
    this.storage.drop(`ws-${hex}`);
  }

  /**
   * Remove a workspace and all its data from this device.
   *
   * @param hex - The id of the workspace, as hex.
   */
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

  // --- Notifications ---------------------------------------------------------
  // Each notification is recorded one time (by key), and kept for 90 days.
  // It is read or unread only on this device. `at` is the time of the event.

  /**
   * Find the sealed alerts for the changes that you send (answers 5b, 10, 15).
   *
   * These members get an alert:
   * - the owner of an account that a spend, a refund or a transfer names (for
   *   a transfer, the owners of the two accounts).
   * - the other earners, when the month's day changes or a month starts early
   *   (1a), and when a draft model goes live (2a).
   * - the two persons of a debt or a settle entry (9a).
   *
   * Each alert is sealed to the notification key of its recipient, and signed
   * with your identity key.
   * Thus, the server learns only that one member alerted another.
   *
   * @param ws - The workspace.
   * @param items - The changes that you send.
   * @returns The recipient and the subject of each alert.
   * @throws Malformed if a field has an incorrect type.
   */
  private alertsFor(
    ws: Workspace,
    items: Pending[]
  ): Array<{to: Bytes; what: wire.AlertWhat}> {
    const ctx = ws.context();
    const out: Array<{to: Bytes; what: wire.AlertWhat}> = [];
    // One alert for each entry. Its edits, sent together, tell it one time.
    const seen = new Set<string>();
    for (const p of items) {
      if (p.entity_type === 'workspace' && p.action === 'update') {
        // The month's day changed, or a month started early.
        // The alert goes to the other earners (1a, PR 4).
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
        // A draft that became live.
        // The alert goes to the other earners (2a, round 2).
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
        // To its two persons, but not to you (9a).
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
      // An import, or the undo of an import, does not alert a person for each
      // entry.
      if (!e || e.fields.import !== undefined) continue;
      seen.add(wire.hex(p.entity_id));
      const sides =
        p.entity_type === 'transfer'
          ? [e.fields.from, e.fields.to]
          : [e.fields.account];
      const owners = new Set<string>();
      for (const a of sides) {
        const m = ctx.member(readers.bytes(a));
        if (m && wire.hex(m.owner) !== this.userHex)
          owners.add(wire.hex(m.owner)); // Your own: no alert (10c, 23b).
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

  /**
   * Write the words of an alert.
   *
   * The recipient writes them from its own copy (review A.7). Examples:
   * "Partner paid ₹340.00 for Cabs from your Credit card".
   * "Partner moved ₹35,000.00 from your Savings to Joint savings".
   *
   * @param ws - The workspace.
   * @param type - The type of the item.
   * @param action - The action.
   * @param x - The fields of the item.
   * @param by - The name of the member who did the change.
   * @returns The words, or null if the item does not name you. Also null for
   *   a type that has no notification text, and for a workspace action that
   *   is not `day`, `early` or `undo`.
   * @throws Malformed if a field has the wrong type.
   */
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
      // The month's day (version 23): its newest change, as the copy has it.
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
    /**
     * Find your member account.
     *
     * @param a - The id of the account.
     * @returns The member account if you own it, or null if not.
     */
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

  /**
   * Write the words for a debt or a settle entry that names you (9a).
   *
   * @param ws - The workspace.
   * @param type - The type of the entry: `debt` or `settle`.
   * @param action - The action.
   * @param x - The fields of the entry.
   * @param by - The name of the member who did the change.
   * @returns The words, or null if the entry does not name you.
   * @throws Malformed if the amount, the currency or the minor has the wrong
   *   type.
   */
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
    /**
     * Get the name of a member.
     *
     * @param u - The user id of the member.
     * @returns The name, or "A member" if it has no profile.
     * @throws Malformed if a field has an incorrect type.
     */
    const name = (u: Bytes) =>
      readers.opt(readers.str)(ws.entity('profile', u)?.fields.name) ??
      'A member'; // The profile stays after the member leaves (7a).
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

  /**
   * Send sealed alerts, after the changes are in the log (15c).
   *
   * If this fails, the alerts are not sent again.
   * Your copy in their books still tells them.
   * Alerts for a repeated occurrence go into the queue with it.
   * They are sent on its day, with IDs from its change.
   * Thus, when you withdraw the occurrence, you also withdraw them (9a).
   *
   * @param ws - The workspace.
   * @param alerts - The alerts.
   * @param at - The time to send them.
   * @param change - The occurrence in the queue that they tell about.
   *   The server removes them with it (review A.24).
   * @returns True if the alerts went, if there are none to send, or if no
   *   recipient has a device that can get them (then nothing goes). False if
   *   they did not go: the caller then removes them and puts them in the queue
   *   again (review A.25).
   * @throws Error if the account is locked.
   */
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

  /**
   * Open, in this tab, a sealed alert that came to the service worker (15a b).
   *
   * @param sealed - The sealed alert.
   * @returns Its text, or null if it does not pass the checks.
   * @throws Malformed if a field of the alert has the wrong type.
   */
  openAlert(sealed: string): {title: string; body: string} | null {
    const a = this.account;
    if (!a?.notify_sk) return null;
    const x = f.openAlert(wire.b64d(sealed), a.notify_sk, a.user_id, (u, w) => {
      const m = this.workspaces
        .get(wire.hex(w))
        ?.state.members.get(wire.hex(u));
      // A member of the workspace that the alert names, now.
      return m?.active ? m.identityPk : null;
    });
    const ws = x && this.workspaces.get(wire.hex(x.workspace));
    if (!x || !ws) return null;
    // Show each alert one time.
    // A replay in its 2 days gets nothing (review A.15).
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
      // Your own reminder (step 4, part 4): its words from your copy, now.
      // Only from yourself (review A.15).
      if (!wire.equal(x.from, a.user_id)) return null;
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
      // A snapshot that did not pass the check on the device of another member
      // (Q4 b).
      const [seqText, madeText, kind] = x.action.split(':');
      const [seq, madeAt, differed] = [
        Number(seqText),
        Number(madeText),
        kind === 'differed',
      ]; // A check found that it did not match (13b).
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
    // Use the action from the log, not the action that the sender tells.
    // An action that this device did not read yet gets the general words
    // (review A.15).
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

  /**
   * Record a change that did not count.
   *
   * The change stays for "needs attention".
   * If `key` gives a key, a notification tells about it one time, under that
   * key.
   *
   * @param ws - The workspace.
   * @param a - The change, with the code of its problem.
   * @param key - Gives the key of the notification from the id of the row,
   *   or null for no notification.
   */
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

  /**
   * Add a notification, if no notification has its key.
   *
   * @param key - The key. Thus, each notification is recorded only one time.
   * @param kind - The kind of the notification.
   * @param workspaceId - The id of the workspace, or null.
   * @param at - The time of the event.
   * @param data - The data of the notification.
   * @param read - True to add it as read.
   */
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

  /**
   * Add notifications for the control entries from the log.
   *
   * A notification tells about a person who joins.
   * A notification tells about a change to the role of this user by another
   * person.
   * A notification tells about the sign-out of another device of this user.
   * There is one entry for each workspace, thus the key is the device.
   *
   * @param ws - The workspace.
   * @param control - The control entries, with their seq.
   * @param after - The last seq that is not new. Entries at or below it get no
   *   notification.
   * @throws Malformed if a field has an incorrect type.
   */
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
        ); // This device does it, thus the notification is read.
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

  /**
   * List the notifications, the newest first.
   *
   * The names are as this device knows them now.
   * A member has the name that they set for the household.
   * Before they set it, the name is their username, when the device is online.
   * The roles also have their names.
   *
   * @returns The notifications.
   * @throws Malformed if a column has an incorrect type.
   */
  async notifications(): Promise<Notification[]> {
    const rows = this.db.selectObjects(
      'select id, kind, workspace_id, data, at, read from notifications order by at desc, id desc'
    );
    const open = new Map<string, Workspace | null>();
    // For each workspace on this device: the persons that its notifications
    // name.
    const ids = new Map<string, Set<string>>();
    const parsed = [];
    for (const r of rows) {
      const hex = r.workspace_id
        ? wire.hex(readers.bytes(r.workspace_id))
        : null;
      const data = readNote(JSON.parse(readers.str(r.data)));
      // Only households that this device holds.
      // Never a copy of one that it asked to join, but did not get into.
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
      // The kind of the row. The data of a reminder has its own kind.
      const kind = readers.str(r.kind, 'kind');
      if (ws && data.member) {
        data.who = names.get(hex!)![data.member].name;
        // It has a label, because the server can change the username.
        data.whoIsUsername = !ws.entity('profile', wire.fromHex(data.member));
      }
      if (ws && data.by) {
        data.byName = names.get(hex!)![data.by].name;
        // It has a label, as above.
        data.byIsUsername =
          !!data.byName && !ws.entity('profile', wire.fromHex(data.by));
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
        // As it was at the time of the event, with the names of now.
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
        // The month's day (version 23).
        /**
         * Get the fields of the workspace at a seq.
         *
         * @param n - The seq.
         * @returns The fields of the workspace at that seq.
         */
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

  /**
   * Count the unread notifications.
   *
   * @returns The count.
   */
  unreadNotifications(): number {
    return Number(
      this.db.selectValue('select count(*) from notifications where read = 0')
    );
  }

  /**
   * Mark one notification as read, or all of them if there is no id.
   *
   * @param id - The id of the notification, or none for all.
   */
  markRead(id?: number): void {
    this.db.exec({
      sql: `update notifications set read = 1 where read = 0${id === undefined ? '' : ' and id = ?'}`,
      bind: id === undefined ? [] : [id],
    });
    if (this.db.changes() > 0) this.emit({type: 'notifications'});
  }

  // --- Sync ------------------------------------------------------------------

  // A `me` that the device just got (at sign-in or unlock) serves the next
  // pass. This is also true for a pass in the queue without it.
  // When the status becomes ready, the worker puts a pass in the queue before
  // the caller gets here.
  private freshMe: Json | null = null;
  /**
   * Sync all the workspaces, in one pass.
   *
   * @param me - The account as the server just returned it (at sign-in or
   *   unlock). Thus, the device does not get it again.
   * @throws The error of the refresh, or the error of the first sync that
   *   failed.
   */
  syncAll(me?: Json): Promise<void> {
    if (me) this.freshMe = me;
    return this.coalesce('all', () => this.syncAllOnce());
  }

  // The pass of `catchUp`, while it runs.
  private catchingUp: Promise<void> | null = null;
  /**
   * Sync all the workspaces when the app opens or wakes.
   *
   * The worker and the page share this one pass. If the caller used
   * `syncAll`, it would put a second pass in the queue after the first.
   *
   * @throws The error of the refresh, or the error of the first sync that
   *   failed.
   */
  catchUp(): Promise<void> {
    return (this.catchingUp ??= this.syncAll().finally(
      () => (this.catchingUp = null)
    ));
  }

  /**
   * Run one pass of the sync for all the workspaces.
   *
   * @throws The error of the refresh, or the error of the first sync that
   *   failed.
   */
  private async syncAllOnce(): Promise<void> {
    // Take it, also if this pass stops here.
    // Thus, a later pass cannot use it when it is old.
    const me = this.freshMe ?? undefined;
    this.freshMe = null;
    if (this.status !== 'ready') return;
    await this.refresh(me);
    if (this.status !== 'ready') return;
    const rows = this.db.selectObjects(
      "select id from workspaces where status = 'ok'"
    );
    const results = await Promise.allSettled(
      rows.map(r => this.sync(wire.hex(readers.bytes(r.id))))
    ); // All at the same time.
    const failed = results.find(r => r.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  }

  /**
   * Build the local copy again from the full log ("Verify this workspace").
   *
   * For example, use it after the workspace stopped as unverifiable.
   *
   * @param hex - The id of the workspace, as hex.
   * @returns The status of the workspace after the sync.
   * @throws The error of the sync.
   */
  async reverify(hex: string): Promise<string> {
    this.discardCopy(hex);
    this.setWorkspaceStatus(hex, 'ok', null);
    // Never from a snapshot, because this is the check of a snapshot.
    this.replayAll.add(hex);
    try {
      await this.sync(hex);
    } finally {
      this.replayAll.delete(hex);
    }
    return this.workspaceStatus(hex);
  }

  /**
   * Remove the copy of a workspace from this device.
   *
   * This is for a workspace that is gone, or that cannot be verified.
   *
   * @param hex - The id of the workspace, as hex.
   */
  forgetWorkspace(hex: string): void {
    this.dropWorkspace(hex);
  }

  /**
   * Sync a workspace, then do its top-ups.
   *
   * @param hex - The id of the workspace, as hex.
   * @param topUps - "after" for the sync after a save. That sync does not wait
   *   for the top-ups of repeated entries and reminders (review C.4.1).
   * @throws The error of the sync, or of the top-ups if the sync waits.
   */
  async sync(hex: string, topUps: 'wait' | 'after' = 'wait'): Promise<void> {
    await this.coalesce(hex, () =>
      this.noteFailure(hex, () => this.syncOnce(hex))
    );
    if (topUps === 'wait') await this.topUps(hex);
    // The next sync tries it again.
    else void this.topUps(hex).catch(() => {});
  }

  /**
   * Put the repeated entries in the queue ahead, and make your own reminders.
   *
   * Each of the two top-ups is skipped if nothing that it reads changed since
   * it last ran. It reads the types, the role and the devices of its member,
   * and the hour.
   *
   * @param hex - The id of the workspace, as hex.
   */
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
      /**
       * Make the key of a top-up from the versions of the types that it reads.
       *
       * @param types - The types.
       * @returns The key.
       */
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
      ]); // An EMI that a person records by hand makes its date.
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

  /**
   * Tell if the device is online.
   *
   * @returns True if the device is online.
   */
  isOnline(): boolean {
    return this.online;
  }

  /**
   * Run a sync, and record a failure for the screens.
   *
   * The engine records a failed sync here, and only here.
   * The next sync that works removes the record.
   * If the device is offline, signed out or revoked, that is not a failure of
   * this workspace.
   *
   * @param hex - The id of the workspace, as hex.
   * @param run - The sync.
   * @throws The error of the sync.
   */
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

  /**
   * Sync a workspace for a live update, if this device does not have all the
   * entries.
   *
   * First, wait until a sync that runs now is done.
   * Then sync only if this device still does not have the entries up to
   * `lastSeq`. Thus, when the app opens, or when the send of this device comes
   * back, there is no more cost.
   *
   * @param hex - The id of the workspace, as hex.
   * @param lastSeq - The last seq on the server.
   * @throws The error of the sync.
   */
  private async syncIfBehind(hex: string, lastSeq: number): Promise<void> {
    await (this.running.get(hex) ?? Promise.resolve()).catch(() => {});
    if ((await this.open(hex)).appliedSeq < lastSeq) await this.sync(hex);
  }

  /**
   * Run a job, with a maximum of one job that runs and one job that waits for
   * each key.
   *
   * Callers share the job that waits. It did not start, thus it sees all that
   * they did before the call (for example, a change in the outbox).
   * Callers never share a job that runs.
   *
   * @param key - The key: a workspace, "all", or a top-up.
   * @param run - The job.
   * @throws The error of the job.
   */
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

  /**
   * Sync a workspace one time: pull, push, and the steps around them.
   *
   * @param hex - The id of the workspace, as hex.
   * @throws ApiError if the device is offline or the server gives an error.
   */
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
    // Members who cannot write do not keep a saved copy.
    // These are viewers, or a custom role with no scopes, as the server
    // decides for snapshots.
    // The role comes from the verified log, not from the word of the server.
    // On a change, the copy moves.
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
    // The certificate of a device must be in the log before its changes count
    // (protocol.md, Control entries).
    // If a key replacement revoked the certificate, sign it again with the new
    // key, after this device has the key (review B.1.2).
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
      ); // A profile from before stays, if the member is let in again.
    if (rules.isEarner(ws.state, this.userHex)) {
      // The device of another earner can do the same steps at the same time.
      // Thus, a failure here must not delay the changes of this device.
      // The two steps are separate.
      // Thus, a failed admission never delays a rotation that is due.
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

  /**
   * Get the status of a workspace on this device.
   *
   * @param hex - The id of the workspace, as hex.
   * @returns The status, or "gone" if this device does not have the workspace.
   * @throws Malformed if a column has an incorrect type.
   */
  private workspaceStatus(hex: string): string {
    return (
      readers.opt(readers.str)(
        this.db.selectValue('select status from workspaces where id = ?', [
          wire.fromHex(hex),
        ])
      ) ?? 'gone'
    );
  }

  /**
   * Set the status of a workspace, and tell the listeners.
   *
   * @param hex - The id of the workspace, as hex.
   * @param status - The new status.
   * @param reason - The cause of the status, or null.
   */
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

  /**
   * Read the new log entries of a workspace from the server, and apply them.
   *
   * @param ws - The workspace.
   * @throws ApiError if the device is offline or the server gives an error.
   * @throws Malformed if a column has an incorrect type.
   */
  private async pull(ws: Workspace): Promise<void> {
    const me = this.me();
    // Notifications count the entries above the end of the first sync of the
    // workspace on this device. Null: this is the first sync.
    const notified = readers.opt(readers.nullable(readers.num))(
      this.db.selectValue('select notified_seq from workspaces where id = ?', [
        ws.id,
      ]),
      'notified_seq'
    );
    const counted = Math.max(
      notified ?? 0,
      ...ws.serverProblems().map(p => p.seq)
    ); // The problems above it are new.
    // The screen reloads one time for each pull, not for each page
    // (review C.4.3).
    let applied = false;
    for (;;) {
      // The keys of the caller come with each page. They are read after its
      // entries. Thus, a missing key is withheld, not late.
      const page = readLogPage(
        await this.get(`workspaces/${uuid(ws.id)}/log?after=${ws.appliedSeq}`)
      );
      ws.offerKeys(page.keys);
      if (!page.entries.length) break;
      try {
        const {attention, control, touched} = ws.apply(page.entries, me);
        for (const a of attention) {
          // A copy is calculated again from the household.
          // Thus, there is nothing to do.
          if (a.entityType === 'moved') continue;
          // An edit in the queue after a refused create: one row is enough.
          if (
            a.code === 'no_such_entity' &&
            !ws.entity(a.entityType, a.entityId)
          )
            continue;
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
                : 'entry-changed'); // paid-from: the action tells which.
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
        // If another device replaced the keys (D7), this device unlocks again.
        // If not, someone put a false key there.
        if (
          e instanceof NotSealedToYou &&
          this.lockIfReplaced(readMe(await this.get('me')))
        )
          return;
        if (e instanceof MissingKey)
          this.setWorkspaceStatus(
            ws.hex,
            'unverifiable',
            `${e.message}: possibly, the server does not send it`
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
      }); // It started from a snapshot, with nothing after it.
    const found = ws.serverProblems().filter(p => p.seq > counted);
    if (notified != null && found.length)
      this.notify(
        `server-problem:${ws.hex}:${found.at(-1)!.seq}`,
        'server-problem',
        ws.id,
        Date.now(),
        {count: found.length}
      );
    // Sent changes that the log now holds leave the outbox.
    // (This occurs for a send whose response was lost.)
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

  /**
   * Send the changes that this device did not send yet.
   *
   * The server can refuse a change. A refused change goes to
   * "needs attention", and the next change uses its device_seq again
   * (protocol.md).
   *
   * @param ws - The workspace.
   * @throws ApiError if a request fails for a cause other than a refusal.
   * @throws Malformed if a value from the server has an incorrect type.
   */
  private async push(ws: Workspace): Promise<void> {
    const me = this.me();
    // Pull only one time for each batch. If a pull can remove the cause of a
    // refusal, send the batch again after that pull (review A.17).
    let pulled = false;
    for (;;) {
      // Send a maximum of SEND_MAX changes in each request. The server accepts
      // a body of 5 MB or less. An import fills the outbox 500 at a time.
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
            // A key rotation or the changes of a different device got to the
            // log first.
            await this.pull(ws);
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
          // The log never holds a refused change, so a pull never reads it
          // again.
          this.recordAttention(ws, refused, id => `refused:${id}`);
          // Also remove the edits and the delete of the same item that wait
          // behind the refused change. Then "Changes that didn't count" shows
          // one row for that item.
          this.db.exec({
            sql: 'delete from outbox where workspace_id = ? and entity_type = ? and entity_id = ? and id >= ?',
            bind: [ws.id, bad.entity_type, bad.entity_id, bad.id],
          });
          ws.forgetUnsent();
          continue;
        }
        throw e;
      }
      // The server has the batch. Each change leaves the outbox only when the
      // log holds it. Thus a pull that fails does not lose a change.
      await this.pull(ws);
      pulled = false;
      await this.sendAlerts(ws, alerts);
      if (items.length < SEND_MAX) return;
      // A pull that stopped does not read the batch. If the engine sent the
      // next batch, its device_seq would be incorrect, and the server would
      // refuse it. Thus the engine stops here.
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

  // --- snapshots (step 7) -------------------------------------------------

  // The progress of each download, for the line that tells how much (7a).
  private downloads = new Map<string, {got: number; size: number}>();
  // This device makes one snapshot at a time (Q2).
  private snapshotting: Promise<void> = Promise.resolve();
  private snapshotQueued = new Set<string>();
  // The workspaces that the engine rebuilds from the full log
  // ("verify this workspace").
  private replayAll = new Set<string>();

  /**
   * Start an empty copy from the latest snapshot, if that snapshot is good.
   *
   * An empty copy comes from a new device, or from a viewer who opens the
   * workspace. It starts from the latest snapshot when that snapshot saves
   * enough changes (4a) and passes its checks (5a). If not, the engine
   * replays the log as before. A snapshot that fails its checks gets a note
   * in Status, and each earner gets a notification about it (Q4 b).
   *
   * @param ws - The workspace, with an empty copy.
   * @returns The workspace, opened from the snapshot, or `ws` if the engine
   *   did not use a snapshot.
   * @throws ApiError if the device is offline or the session ended.
   * @throws Malformed if a column has an incorrect type.
   */
  private async fromSnapshot(ws: Workspace): Promise<Workspace> {
    const row = this.db.selectObject(
      'select saved, notified_seq from workspaces where id = ?',
      [ws.id]
    )!;
    const head = this.lastMe?.workspaces.find(
      w => w.id === uuid(ws.id)
    )?.last_seq;
    // The log is too short for a snapshot, so do not ask the server.
    if (typeof head === 'number' && head < snap.SAVES_AT_LEAST) return ws;
    const latest = await this.latestSnapshot(ws);
    if (!latest || latest.seq < snap.SAVES_AT_LEAST) return ws;
    // The device of a viewer that was away since before the snapshot replays
    // the log. Thus it still hears what occurred in that time.
    if (row.notified_seq != null && latest.seq > readers.num(row.notified_seq))
      return ws;
    const seen: {maker?: snap.Maker} = {};
    try {
      let shown = 0;
      /**
       * Record the progress of the download, and tell the screens.
       *
       * The screens get a maximum of one event in 250 ms, and always get the
       * last event.
       *
       * @param downloaded - The number of bytes that the device has.
       */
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
      // This device makes its own first snapshot one week from now, as if it
      // made this snapshot (12b).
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
        return ws; // if there is a problem, the replay tells why
      throw e;
    } finally {
      if (this.downloads.delete(ws.hex))
        this.emit({type: 'workspace', id: ws.hex});
    }
  }

  /**
   * Get what the server says of the latest snapshot.
   *
   * @param ws - The workspace.
   * @returns The latest snapshot, or null if there is none. Also null if the
   *   request fails for a cause other than offline.
   * @throws ApiError if the device is offline or the session ended.
   */
  private async latestSnapshot(ws: Workspace): Promise<snap.Latest | null> {
    return readLatest(
      await this.get(`workspaces/${uuid(ws.id)}/snapshots`).then(
        r => r.snapshot,
        quietly
      )
    );
  }

  /**
   * Download the file of the latest snapshot, and check it.
   *
   * The engine checks the file against the control entries before and after
   * the download (5a). When the maker passes its check, the engine sets
   * `seen.maker`, for the note.
   *
   * @param ws - The workspace.
   * @param latest - The latest snapshot, as the server tells it.
   * @param seen - Gets the maker when the maker passes its check.
   * @param progress - Gets the number of bytes that the device has.
   * @returns The opened file.
   * @throws NotUsed if the snapshot fails a check.
   * @throws ApiError if a request fails.
   * @throws Malformed if a column has an incorrect type.
   */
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

  /**
   * Keep a note about a snapshot that is "bad" or that "differed".
   *
   * A "bad" snapshot failed its checks (Q4). A snapshot "differed" if it did
   * not agree with the log (13). Status shows the note. Every other earner
   * gets one notification about it. The app shows a difference until the user
   * dismisses it (4a, round 2).
   *
   * @param ws - The workspace.
   * @param kind - "bad" or "differed".
   * @param latest - The snapshot.
   * @param maker - The member who made the snapshot, or null if not known.
   * @param more - More data for the note.
   * @param device - The hex of the device that made the snapshot. If it is
   *   empty, the engine reads the device from `latest`.
   */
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

  /**
   * Get only the control entries of the log (Q1), and the sealed keys of this
   * member.
   *
   * @param ws - The workspace.
   * @returns The control entries in the sequence of seq, and the sealed keys
   *   by epoch.
   * @throws NotUsed if the server sends the control entries out of sequence.
   * @throws ApiError if a request fails.
   */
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

  /**
   * Read from the opened file the data that `checkFile` uses.
   *
   * The engine stops the read of a file from a newer app.
   *
   * @param file - The opened file of the snapshot.
   * @returns The data for `checkFile`.
   * @throws NotUsed if the file is not a saved copy, or if a newer version of
   *   the app made it.
   */
  private readSnapshot(file: Bytes): Parameters<typeof snap.checkFile>[0] {
    let db: Db;
    try {
      db = this.storage.openBytes(file);
    } catch {
      throw new snap.NotUsed('the file inside is not a saved copy');
    }
    try {
      const version = Number(db.selectValue('pragma user_version'));
      if (version > WORKSPACE_SCHEMA.length)
        throw new snap.NotUsed('a newer version of the app made it', true);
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
      throw new snap.NotUsed('the file inside is not a saved copy');
    } finally {
      db.close();
    }
  }

  /**
   * Name a device by the name of its member in this workspace, and by its own
   * name.
   *
   * An example is "Partner's Phone".
   *
   * @param ws - The workspace.
   * @param deviceHex - The hex of the device.
   * @returns The name, or null if the workspace does not know the device.
   * @throws Malformed if a field has an incorrect type.
   */
  private deviceName(ws: Workspace, deviceHex: string): string | null {
    const d = ws.state.devices.get(deviceHex);
    if (!d) return null;
    const who = readers.opt(readers.str)(
      ws.entity('profile', wire.fromHex(d.userId))?.fields.name
    );
    return who ? `${who}'s ${d.name}` : d.name;
  }

  /**
   * Tell each other earner immediately about each snapshot that this device
   * found wrong (Q4 b, 13b).
   *
   * If the notification does not go, the engine tries again until it goes.
   *
   * @param ws - The workspace.
   * @throws Malformed if a column has an incorrect type.
   */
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

  // --- the check of a workspace (step 7, PR 2: 6b, 13) --------------------

  private checks = new Map<
    string,
    {done: number; total: number; stop: boolean}
  >(); // the checks in progress, for Backups
  private latestKept = new Map<
    string,
    {at: number; latest: snap.Latest | null}
  >(); // Backups reloads frequently during a check

  /**
   * Check a workspace, for "Check this workspace".
   *
   * The engine replays the full log into a second copy. It compares that
   * copy with the copy on this device. It also compares it with the latest
   * snapshot, brought up to date. If the copy on this device is different,
   * the rebuilt copy replaces it. If the snapshot is different, the app shows
   * it until the user dismisses it. Every other earner also gets a
   * notification about that snapshot (13a, 13b).
   *
   * @param hex - The hex of the workspace.
   * @throws Error if this user is not an earner or a spender.
   */
  checkWorkspace(hex: string): Promise<void> {
    return this.coalesce(`check:${hex}`, () => this.runCheck(hex));
  }

  /**
   * Stop the check of a workspace, if a check runs.
   *
   * @param hex - The hex of the workspace.
   */
  stopCheck(hex: string): void {
    const c = this.checks.get(hex);
    if (c) c.stop = true;
  }

  /**
   * Run the check of a workspace (see `checkWorkspace`).
   *
   * @param hex - The hex of the workspace.
   * @throws Error if this user is not an earner or a spender.
   * @throws Malformed if a column has an incorrect type.
   */
  private async runCheck(hex: string): Promise<void> {
    await this.sync(hex); // to the head of the log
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
      // Compare the copies at the same seq. First compare the latest snapshot,
      // brought up to date. Then compare the copy on this device, which can
      // be at a later seq.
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
        // Put the cause on the snapshot that this copy started from, if there
        // is one. If there is none, there is no person to tell.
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
      // The sync gives the keys of this member to the rebuilt copy.
      if (mineDiffers) await this.sync(hex);
      // Make a new snapshot, so that new devices do not start from the
      // snapshot that differed.
      if (theirsDiffer) await this.makeSnapshot(hex, true).catch(() => {});
      this.latestKept.delete(hex);
      await this.tellSnapshotFaults(await this.open(hex));
    } finally {
      this.checks.delete(hex);
      this.emit({type: 'workspace', id: hex});
    }
  }

  /**
   * Apply the log to `db` up to `until()`, as a Workspace that is not the one
   * that this device uses.
   *
   * @param db - A new copy, or the file of a snapshot.
   * @param ws - The workspace that this device uses.
   * @param until - Gives the last seq to apply.
   * @param progress - Gets the seq that the copy applied.
   * @param onto - A Workspace that the engine made before. If there is one,
   *   the engine continues with it.
   * @returns The Workspace, or null if the check stopped.
   * @throws ApiError if a request fails.
   * @throws Malformed if a column has an incorrect type.
   */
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

  /**
   * Start a check of the workspace in the background, if a check is due.
   *
   * A check runs one time each month on the device of an earner, after a
   * sync. It runs only when the log is long enough to have snapshots (6b).
   * The first check comes one month after this device got its copy.
   *
   * @param ws - The workspace.
   * @throws Malformed if a column has an incorrect type.
   */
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

  /**
   * Get the data for the "Saved copy" section of Backups (7a).
   *
   * The data tells about the latest snapshot on the server. It tells where the
   * copy on this device started, and it tells about the last check.
   *
   * @param hex - The hex of the workspace.
   * @returns The data for the section.
   * @throws Malformed if a column has an incorrect type.
   */
  async savedCopy(hex: string): Promise<SavedCopy> {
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
      unknown: !kept, // offline, and the server did not get a request yet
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

  /**
   * Dismiss the difference that the app shows at the top of each screen
   * (4a, round 2).
   *
   * The app shows the difference until the user dismisses it.
   *
   * @param hex - The hex of the workspace.
   */
  dismissSnapshotNotice(hex: string): void {
    this.db.exec({
      sql: "update snapshot_notes set dismissed = 1 where workspace_id = ? and kind = 'differed'",
      bind: [wire.fromHex(hex)],
    });
    this.emit({type: 'workspace', id: hex});
  }

  /**
   * Get the latest snapshot that differed and that the user did not dismiss.
   *
   * @param ws - The workspace.
   * @returns The snapshot for the notice, or null if there is none.
   * @throws Malformed if a column has an incorrect type.
   */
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

  /**
   * Tell if this device must make its own snapshot now.
   *
   * The device makes a snapshot after a sync that worked. It makes one each
   * week, or when the epoch changed since the last one (Q2, 11b, 12b). It
   * does not make one before the log holds enough changes for the engine to
   * use a snapshot (4a).
   *
   * @param ws - The workspace.
   * @returns True if a snapshot is due.
   * @throws Malformed if a column has an incorrect type.
   */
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

  /**
   * Make a snapshot of this device in the background, if one is due.
   *
   * The device makes one snapshot at a time. If it fails, the device tries
   * again after the next sync, and does not tell the user.
   *
   * @param ws - The workspace.
   */
  private snapshotLater(ws: Workspace): void {
    if (this.snapshotQueued.has(ws.hex) || !this.snapshotDue(ws)) return;
    this.snapshotQueued.add(ws.hex);
    this.snapshotting = this.snapshotting
      .then(() => this.makeSnapshot(ws.hex))
      .catch(() => {})
      .finally(() => this.snapshotQueued.delete(ws.hex));
  }

  /**
   * Make a snapshot of the workspace, and send it to the server.
   *
   * @param hex - The hex of the workspace.
   * @param force - True to make a snapshot also when it is not due.
   * @throws ApiError if the upload fails.
   */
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
    /** Record the time and the epoch of the last snapshot of this device. */
    const done = () =>
      void this.db.exec({
        sql: 'update workspaces set snapshot_at = ?, snapshot_epoch = ? where id = ?',
        bind: [Date.now(), epoch, ws.id],
      });
    if (sealed.length > snap.MAX_BYTES) {
      // Keep one note, and try again in one week (Q3).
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

  /**
   * Record a change.
   *
   * The next sync sends the change, so this works offline
   * (protocol.md, Data changes).
   *
   * @param hex - The hex of the workspace.
   * @param entityType - The type of the item.
   * @param entityId - The ID of the item.
   * @param action - What the change does to the item.
   * @param fields - The fields of the change.
   * @param sync - True to sync after the change.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   * @throws ApiError if the sync fails for a cause other than offline.
   */
  async write(
    hex: string,
    entityType: string,
    entityId: Bytes,
    action: 'create' | 'update' | 'delete' | 'restore',
    fields: wire.Fields,
    sync = true
  ): Promise<void> {
    // Do not record a change on a workspace that is gone or that the engine
    // cannot verify. The engine cannot send a change on such a workspace.
    const ws = await this.ws(hex);
    this.me(); // the device must be unlocked
    this.toOutbox(ws, entityType, entityId, action, fields);
    this.emit({type: 'workspace', id: hex});
    if (sync)
      await this.sync(hex, 'after').catch(e => {
        if (!(e instanceof ApiError && e.code === 'offline')) throw e;
      });
  }

  /**
   * Check a change, and put it in the outbox.
   *
   * @param ws - The workspace.
   * @param entityType - The type of the item.
   * @param entityId - The ID of the item.
   * @param action - What the change does to the item.
   * @param fields - The fields of the change.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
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
      throw new Refused('your role does not let you do this', 'not_allowed');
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
      throw new Refused(`that change is not valid (${problem})`, problem);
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

  /**
   * Change the name of a workspace.
   *
   * @param hex - The hex of the workspace.
   * @param name - The new name.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
  renameWorkspace(hex: string, name: string): Promise<void> {
    return this.write(hex, 'workspace', wire.fromHex(hex), 'update', {name});
  }

  /**
   * Change the name that this user shows in a workspace.
   *
   * @param hex - The hex of the workspace.
   * @param name - The new name.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
  setDisplayName(hex: string, name: string): Promise<void> {
    return this.write(hex, 'profile', this.account!.user_id, 'update', {name});
  }

  // --- accounts (build.md, Step 2) -----------------------------------------
  // All the functions here need a connection. Only spends and refunds work
  // offline.

  /**
   * Make sure that the device is online.
   *
   * @throws ApiError ("offline") if the device is offline.
   */
  private needOnline(): void {
    if (!this.online) throw new ApiError(0, 'offline');
  }

  /**
   * Set the main currency of a workspace.
   *
   * A personal workspace has no record of its own until this function makes
   * one (it has no name).
   *
   * @param hex - The hex of the workspace.
   * @param currency - The code of the currency.
   * @throws ApiError ("offline") if the device is offline.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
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

  /**
   * Get the accounts of a workspace, the oldest first.
   *
   * `balance` is in the smallest unit of the currency, with the sign as for a
   * held account. `side` tells where Books adds the account to a total.
   *
   * The engine keeps the list until something changes or the day changes.
   * This is because the spend sheet and the palette ask for names
   * (review C.4.12).
   *
   * @param hex - The hex of the workspace.
   * @returns The accounts.
   */
  async accounts(hex: string): Promise<AccountView[]> {
    const ws = await this.open(hex);
    const key = `${localDay()}|${ws.version}|${ws.appliedSeq}`;
    const kept = this.accountsKept.get(hex);
    // A workspace that the engine opens again counts its versions from 0.
    if (kept?.key === key && kept.ws === ws) return kept.value;
    const value = this.workAccounts(ws);
    this.accountsKept.set(hex, {ws, key, value});
    return value;
  }

  /**
   * Calculate the accounts of a workspace (see `accounts`).
   *
   * @param ws - The workspace.
   * @returns The accounts.
   */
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

  /**
   * Calculate the latest statement of a card (step 4, part 5).
   *
   * The engine calculates the statement from the records, and never stores
   * it. The statement tells what the card owed on its statement day. It tells
   * what the user paid in since then (the transfers into the card), and what
   * is left. It tells the minimum that the user typed from the statement, and
   * when the statement is due. The earlier statements come with it, the
   * newest first (2b). Before the first statement, it tells only the date of
   * that statement.
   *
   * @param ws - The workspace.
   * @param id - The ID of the card.
   * @param a - The fields of the card.
   * @param live - The live entries of the workspace.
   * @param today - The date of today.
   * @returns The latest statement and the earlier statements, or only the
   *   date of the first statement if that date is in the future.
   * @throws Malformed if a field has an incorrect type.
   */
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
    /**
     * Calculate what the card owed at the end of a day.
     *
     * @param day - The date.
     * @returns The amount, 0 or more.
     * @throws Malformed if a field has an incorrect type.
     */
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
    /**
     * Get the minimum that the user typed from the statement of a day.
     *
     * @param day - The statement date.
     * @returns The minimum, or undefined if there is none or if it is 0.
     * @throws Malformed if a field has an incorrect type.
     */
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

  /**
   * Record the minimum due, as the user typed it from a statement (2b).
   *
   * There is one record for each card and statement date. The value 0 means
   * that there is no minimum.
   *
   * @param hex - The hex of the workspace.
   * @param accountId - The hex of the card.
   * @param date - The statement date.
   * @param minimum - The minimum due, or 0 for none.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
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

  /**
   * Calculate how an account compares with the bank
   * (build.md, Step 2: Reconciling).
   *
   * The engine calculates this each time, and never stores it. `base` is the
   * starting balance of the account plus each entry that a reconcile ticked.
   * The entries are as they are now, so a later edit shows as a difference.
   *
   * ponytail: this reads each reconcile and each entry for each account. If
   * workspaces become large, keep an index for each account.
   *
   * @param ws - The workspace.
   * @param account - The ID of the account.
   * @param opening - The starting balance of the account.
   * @param live - The live entries of the workspace.
   * @param reconciles - The reconciles of the workspace.
   * @returns The base, the ticked entries, the entries on the account, the
   *   last reconcile, the corrections, and if something changed since.
   * @throws Malformed if a field has an incorrect type.
   */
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
      // The numbers of the last reconcile do not add up now. Or, after that
      // reconcile, a user added an entry with a date before its statement day.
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

  /**
   * Get the start point of a reconcile.
   *
   * It tells the base, and the date that the reconcile starts from. It gives
   * the entries that are not ticked yet, the oldest first. It gives the
   * corrections of the account, for the top. It gives the ticks that this
   * device kept from the last time (1a). It also gives what changed since the
   * last reconcile.
   *
   * @param hex - The hex of the workspace.
   * @param accountId - The hex of the account.
   * @returns The start point of the reconcile.
   * @throws Error if there is no such account.
   * @throws Malformed if a column or a field has an incorrect type.
   */
  async reconcileView(hex: string, accountId: string): Promise<ReconcileView> {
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

  /**
   * Find what changed since the account balanced the last time, so that a
   * reconcile can name it.
   *
   * It finds the ticked entries that a user edited or deleted since then, by
   * what they add to the account. It finds the entries with a date before the
   * statement that a user added after the reconcile. It also finds a change
   * to the starting balance.
   *
   * @param ws - The workspace.
   * @param account - The ID of the account.
   * @param r - What `reconciled` gives for the account.
   * @returns The changes.
   * @throws Malformed if a field has an incorrect type.
   */
  private changedSince(
    ws: Workspace,
    account: Bytes,
    r: ReturnType<Engine['reconciled']>
  ): Changed[] {
    const seq = r.balancedSeq;
    /**
     * Calculate what an entry adds to the account.
     *
     * @param type - The type of the entry.
     * @param entryFields - The fields of the entry.
     * @returns The amount, with the sign as for a held account.
     */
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
    /**
     * Get the starting balance of the account at a seq.
     *
     * @param s - The seq.
     * @returns The starting balance.
     * @throws Malformed if a field has an incorrect type.
     */
    const opening = (s: number) =>
      readers.num(ws.fieldsAt('account', account, s).fields.opening);
    const nowOpening = readers.num(
      ws.entity('account', account)!.fields.opening
    );
    if (opening(seq) !== nowOpening) {
      // The value differs from the value at seq. Thus the last change to it
      // is after seq.
      const c = ws.fieldChange('account', account, 'opening');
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

  /**
   * Keep the ticks on this device until the reconcile balances.
   *
   * @param hex - The hex of the workspace.
   * @param accountId - The hex of the account.
   * @param data - The ticks, or null to forget them.
   */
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

  /**
   * Save a reconcile when the two balances agree.
   *
   * The reconcile holds the statement day, the balance of the bank, and the
   * ticked entries. The balance has the sign as for a held account. The
   * engine removes the ticks for entries that are not on the account now.
   * These entries were deleted, or moved off the account since. The
   * reconcile must still balance with the entries as they are now.
   *
   * @param hex - The hex of the workspace.
   * @param accountId - The hex of the account.
   * @param r - The statement date, the balance of the bank, and the hex of
   *   each ticked entry.
   * @throws ApiError ("offline") if the device is offline.
   * @throws Error if there is no such account, or if it does not balance now.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   * @throws Malformed if a field has an incorrect type.
   */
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
      throw new Error('it does not balance any more. Look at it again');
    await this.write(hex, 'reconcile', f.newId(), 'create', {
      account: id,
      date: r.date,
      balance: r.balance,
      ticked: ticked.map(x => wire.fromHex(x)),
    });
    this.saveReconcileDraft(hex, accountId, null);
  }

  /**
   * Add an account.
   *
   * @param hex - The hex of the workspace.
   * @param a - The fields of the account. These are `name`, `type`,
   *   `own_type` and `owed` (for your own type), `currency`, `opening` (with
   *   the sign as for a held account) and `opened`. A loan also has
   *   `lent_to`, `principal`, `first_emi` and `terms` (loan.ts).
   * @returns The hex of the new account.
   * @throws ApiError ("offline") if the device is offline.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   * @throws Malformed if a field has an incorrect type.
   */
  async addAccount(hex: string, a: wire.Fields): Promise<string> {
    this.needOnline();
    const id = f.newId();
    await this.write(hex, 'account', id, 'create', {
      ...a,
      minor: minorUnits(readers.str(a.currency)),
    });
    return wire.hex(id);
  }

  /**
   * Change an account.
   *
   * @param hex - The hex of the workspace.
   * @param id - The hex of the account.
   * @param changes - The fields to change.
   * @throws ApiError ("offline") if the device is offline.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
  async editAccount(
    hex: string,
    id: string,
    changes: wire.Fields
  ): Promise<void> {
    this.needOnline();
    // A household that can use the account sees its name and starting day.
    // Thus these changes go to the household first, because Home can refuse
    // the day.
    const follow = Object.fromEntries(
      Object.entries(changes).filter(([k]) => k === 'name' || k === 'opened')
    );
    if (hex === this.personalHex() && Object.keys(follow).length)
      for (const h of await this.sharing(id))
        if (h.listed) await this.setShared(h.id, id, follow);
    return this.write(hex, 'account', wire.fromHex(id), 'update', changes);
  }

  /**
   * Close an account.
   *
   * The account must have a zero balance. Each device also checks this
   * (not_zero), but a check here first gives an error that is easier to
   * understand. When the account closes, each household stops its use of
   * the account (5a). Before that, the engine copies what the household
   * recorded up to then.
   *
   * @param hex - The hex of the workspace.
   * @param id - The hex of the account.
   * @throws ApiError ("offline") if the device is offline.
   * @throws Error if there is no such account, or if its balance is not zero.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
  async closeAccount(hex: string, id: string): Promise<void> {
    this.needOnline();
    /**
     * Make sure that the account exists and has a zero balance.
     *
     * @throws Error if there is no such account, or if its balance is not
     *   zero.
     */
    const zero = async () => {
      const a = (await this.accounts(hex)).find(x => x.id === id);
      if (!a) throw new Error('no such account');
      if (a.balance !== 0)
        throw new Error('you can close only an account at a zero balance');
    };
    await zero();
    if (hex === this.personalHex())
      for (const h of await this.sharing(id))
        if (h.uses) await this.setShared(h.id, id, {stopped: true});
    await zero(); // a copy written at the stop can change the balance
    await this.editAccount(hex, id, {closed: true});
  }

  // --- a member's account that a household can use ------------------------
  // (build.md, Step 2; protocol.md, D2)
  // The account is on the profile of the member in the household. Only that
  // member can write the profile. The household sees the name, the currency
  // and the starting day of the account. The devices of the owner copy each
  // transfer with the account into the personal books of the owner.

  /**
   * Find the personal workspace of this user.
   *
   * @returns The hex of the workspace, or null if there is none.
   * @throws Malformed if a field has an incorrect type.
   */
  private personalHex(): string | null {
    const id = readers.opt(readers.bytes)(
      this.db.selectValue(
        "select id from workspaces where kind = 'personal' and status = 'ok'"
      )
    );
    return id ? wire.hex(id) : null;
  }

  /**
   * Name the account of a member, as a household shows it.
   *
   * Examples are "Partner's Savings" and "Your Savings".
   *
   * @param ws - The household.
   * @param owner - The ID of the member.
   * @param name - The name of the account.
   * @returns The name, as the household shows it.
   * @throws Malformed if a field has an incorrect type.
   */
  private memberLabel(ws: Workspace, owner: Bytes, name: string): string {
    if (wire.hex(owner) === this.userHex) return `Your ${name}`;
    return `${readers.opt(readers.str)(ws.entity('profile', owner)?.fields.name) ?? 'A member'}'s ${name}`;
  }

  /**
   * Get the name of an account of the workspace or of a member.
   *
   * @param ws - The workspace.
   * @param id - The ID of the account.
   * @returns The name, or null if the workspace does not know the account.
   * @throws Malformed if a field has an incorrect type.
   */
  private accountName(ws: Workspace, id: Bytes): string | null {
    const own = readers.opt(readers.str)(ws.entity('account', id)?.fields.name);
    if (own !== undefined) return own;
    const m = ws.context().member(id);
    return m ? this.memberLabel(ws, m.owner, readers.str(m.fields.name)) : null;
  }

  /**
   * Get the accounts of members that a household can use, the oldest first.
   *
   * There is no balance, because the household cannot see one.
   *
   * @param hex - The hex of the household.
   * @returns The accounts.
   */
  async memberAccounts(hex: string): Promise<MemberAccount[]> {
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

  /**
   * List each household that you are a member of, with the state of this
   * personal account there.
   *
   * `listed` tells if the household lists the account. `uses` tells if the
   * household can use it now. `waiting` tells if the last sync of the
   * household failed. In that case, it is possible that some copies did not
   * go yet.
   *
   * @param accountId - The hex of the personal account.
   * @returns The households.
   * @throws Malformed if a column or a field has an incorrect type.
   */
  async sharing(accountId: string): Promise<SharingRow[]> {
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

  /**
   * Let a household use one of your personal accounts, or stop that use.
   *
   * @param homeHex - The hex of the household.
   * @param accountId - The hex of the personal account.
   * @param stopped - False to let the household use the account, or true to
   *   stop.
   * @throws ApiError ("offline") if the device is offline.
   * @throws Error if there is no personal workspace or no such account, or
   *   if the account is closed and `stopped` is false.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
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

  /**
   * Change the data of this account on your profile in a household.
   *
   * If the account is not on the profile, the engine adds it. A stop copies
   * what came before.
   *
   * @param homeHex - The hex of the household.
   * @param accountId - The hex of the personal account.
   * @param changes - The fields to change.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
  private async setShared(
    homeHex: string,
    accountId: string,
    changes: wire.Fields
  ): Promise<void> {
    const home = await this.ws(homeHex);
    // The engine writes back the full list, so start from the latest list.
    await this.pull(home);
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

  /**
   * Copy what a household recorded with your accounts into your personal
   * books.
   *
   * Copy your shares first, so that your Home heads exist. Then make the
   * copies, which come out of those heads (protocol.md, D2 and D3).
   *
   * @param home - The household.
   */
  private async copyMoves(home: Workspace): Promise<void> {
    await this.copyShares(home);
    await this.copyEntries(home);
  }

  // For each household: the seqs of the two logs at the last pass of the
  // household that changed nothing.
  private copied = new Map<string, string>();
  /**
   * Keep the copies in your personal books the same as the household (D2).
   *
   * The copies are of the transfers, spends and refunds of a household that
   * use your accounts. The engine writes, changes and deletes them. From
   * version 9, each copy comes out of your Home head. That head is in the
   * currency of the account. If not, it is in the currency of the household's
   * side, at the amount there. If the engine cannot write a copy (because its
   * account closed), the copy waits. The next sync tries again.
   *
   * @param home - The household.
   * @throws ApiError if the sync fails for a cause other than offline.
   * @throws Malformed if a field has an incorrect type.
   */
  private async copyEntries(home: Workspace): Promise<void> {
    const mine = home
      .profileAccounts(this.account!.user_id)
      .map(x => readers.bytes(x.id));
    const personal = this.personalHex();
    if (!mine.length || !personal) return;
    const ps = await this.open(personal);
    // The copies come only from these two logs.
    const at = `${home.appliedSeq}:${ps.appliedSeq}`;
    if (this.copied.get(home.hex) === at) return;
    const umk = this.account!.umk!;
    const where =
      readers.opt(readers.str)(home.record()?.name) ?? 'A household';
    // Find your Home head by what it is, not by an ID from your keys.
    // "Report lost" changes those keys (as in copyShares, review A.6).
    const pctx = ps.context();
    /**
     * Find your live Home head for the household and a currency.
     *
     * @param currency - The currency.
     * @returns The ID of the head, or null if there is none.
     */
    const homeHead = (currency: string) => pctx.homeHead(home.id, currency);
    // Do each lookup one time for each pass, not one time for each entry
    // (review C.4.4).
    const currencyOf = memoByKey(a => this.accountCurrency(home, a));
    const nameOf = memoByKey(a => this.accountName(home, a));
    const headOf = memoByKey(h => home.entity('head', h)?.fields);
    const nameBy = memoByKey(u =>
      readers.opt(readers.str)(home.entity('profile', u)?.fields.name)
    );
    const creators = new Map(
      MEMBER_ACCOUNT_TYPES.map(t => [t, home.creators(t)])
    );
    // The ID of a copy needs a replay of the history of the entry and two key
    // derivations. Thus calculate it only for a copy that the engine makes.
    // The map is by entry and account. A key replacement (D7) changes the
    // UMK, but not the copies.
    const want = new Map<string, {id: () => Bytes; fields: wire.Fields}>();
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
        // The household's side, in its own currency, when your Home head is in
        // that currency.
        let there = 0;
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
            : undefined; // an entry from an import can have no head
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
    /**
     * Write a change to a copy, and record if it worked or failed.
     *
     * @param id - The ID of the copy.
     * @param action - What the change does to the copy.
     * @param fields - The fields of the change.
     */
    const put = async (
      id: Bytes,
      action: 'create' | 'update' | 'delete',
      fields: wire.Fields
    ) => {
      try {
        await this.write(personal, 'moved', id, action, fields, false);
        wrote = true;
      } catch {
        failed = true; // it waits, for example if its account closed since
      }
    };
    // Do not write a copy two times. Copies that the engine wrote but did not
    // send yet wait for their sync.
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
      // A copy written before version 9 continues to have no kind. The kind
      // cannot change after the engine writes the copy.
      const diff = Object.fromEntries(
        Object.entries(w.fields).filter(
          ([n, v]) =>
            !['account', 'household', 'entry', 'kind'].includes(n) &&
            !wire.same(c.fields[n], v)
        )
      );
      // A field stays after a change sets it. Thus a second amount that the
      // copy does not need now goes to 0 (review A.19). The copy does not need
      // it if there is no Home head, or if the head is in its own currency.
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

  /**
   * Find which of your accounts an entry named, for "paid from your account"
   * (10, 23).
   *
   * The engine reads the entry as it was at seq. For a delete, it reads the
   * entry just before seq. It gives the account by its own name, and the
   * amount on your side.
   *
   * @param ws - The household.
   * @param type - The type of the entry.
   * @param id - The ID of the entry.
   * @param seq - The seq of the change.
   * @returns Your account and the amount on your side, or null if the entry
   *   named none of your accounts.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * Get the currency of an account of the household or of a member.
   *
   * @param ws - The workspace.
   * @param id - The ID of the account.
   * @returns The currency, or null if the workspace does not know the
   *   account.
   * @throws Malformed if a field has an incorrect type.
   */
  private accountCurrency(ws: Workspace, id: Bytes): string | null {
    const key = `${ws.typeVersion('account')}|${ws.typeVersion('profile')}`;
    let c = this.currencyMemo.get(ws);
    if (c?.key !== key) {
      // Get the currency of each live account and member account, one time
      // for each change to them (review C.4.3).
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
    ); // the engine looks up a deleted account
  }

  /**
   * Make a function that gives the first day of each head (review C.4.3).
   *
   * The function uses the kept list, and looks up a deleted head.
   *
   * @param ws - The workspace.
   * @returns A function that gives the first day of a head from its hex.
   */
  private headFrom(ws: Workspace): (hid: string) => string {
    const froms = new Map(
      ws.entities('head').map(h => [wire.hex(h.id), readers.str(h.fields.from)])
    );
    return hid =>
      froms.get(hid) ??
      readers.str(ws.entity('head', wire.fromHex(hid))?.fields.from);
  }

  /**
   * Find the seq of the change from which a household entry names this
   * account.
   *
   * The engine replays the changes of the entry.
   *
   * @param home - The household.
   * @param type - The type of the entry.
   * @param entry - The ID of the entry.
   * @param account - The ID of the account.
   * @returns The seq, or 0 if the entry does not name the account.
   */
  private namedSince(
    home: Workspace,
    type: string,
    entry: Bytes,
    account: Bytes
  ): number {
    let fields: wire.Fields = {};
    let since = 0;
    /**
     * Tell if the fields of the entry name the account.
     *
     * @param x - The fields.
     * @returns True if the fields name the account.
     */
    const names = (x: wire.Fields) =>
      accountsNamed(type, x).some(a => wire.equal(a, account));
    for (const c of home.applied(type, entry)) {
      const was = names(fields);
      fields = {...fields, ...c.fields};
      if (!was && names(fields)) since = c.seq;
    }
    return since;
  }

  /**
   * Calculate the share of each member in the budget heads of a household,
   * by month and currency, up to this month (home.ts).
   *
   * If there is no ratio, the member who made the household has all of it,
   * until an earner sets a ratio (build.md, Months).
   *
   * @param home - The household.
   * @param today - The date of today.
   * @returns The shares, the month's day, the main currency, and the active
   *   members.
   * @throws Malformed if a field has an incorrect type.
   */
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

  private shared = new Map<string, string>();
  /**
   * Keep your Home heads and your shares the same as the household
   * (D3; build.md, Your Home head).
   *
   * There is one Home head for each currency, in a "Households" group, and
   * your share of each month. Each has an ID that comes from the household,
   * so your devices write it one time.
   *
   * @param home - The household.
   * @throws Malformed if a field has an incorrect type.
   */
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
      // Also give the share in your main currency, at the rate of Home, if
      // the main currency of Home is your main currency (8b, 19b).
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
    /**
     * Tell if an item is in the personal workspace or in its outbox.
     *
     * @param type - The type of the item.
     * @param id - The ID of the item.
     * @returns True if the item is there.
     */
    const known = (type: string, id: Bytes) =>
      unsent.has(wire.hex(id)) || ps.existing(type, id).exists;
    let [wrote, failed] = [false, false];
    /**
     * Write a change to the personal workspace, and record if it worked or
     * failed.
     *
     * @param type - The type of the item.
     * @param id - The ID of the item.
     * @param action - What the change does to the item.
     * @param fields - The fields of the change.
     */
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
        failed = true; // the next sync tries again
      }
    };
    const where =
      readers.opt(readers.str)(home.record()?.name) ?? 'A household';
    // Find the items by what they are, not by the IDs that they got at the
    // start. "Report lost" (D7) changes the key that those IDs come from
    // (review A.6). A derived ID names a new item, so each device writes it
    // one time. If an item used the ID before (and is deleted since), the new
    // item gets a random ID.
    /**
     * Make the ID for a new item.
     *
     * @param type - The type of the item.
     * @param label - The label for the derived ID.
     * @param scope - The ID that the derived ID comes from.
     * @returns The derived ID, or a random ID if an item used the derived ID
     *   before.
     */
    const fresh = (type: string, label: string, scope = home.id) => {
      const id = f.homeId(umk, scope, label);
      return known(type, id) ? f.newId() : id;
    };
    /**
     * Tell if the personal workspace has a live item.
     *
     * @param type - The type of the item.
     * @param id - The ID of the item.
     * @returns True if the item is there and not deleted.
     */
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
    // Find the shares by head and month (review A.16). The engine can write a
    // deleted share again, with a new ID.
    /**
     * Make the key of a share from its head and month.
     *
     * @param head - The ID of the head.
     * @param month - The month.
     * @returns The key.
     */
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
          diff.amount_main = 0; // a field stays after a change sets it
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

  /**
   * Open a closed account again.
   *
   * @param hex - The hex of the workspace.
   * @param id - The hex of the account.
   * @throws ApiError ("offline") if the device is offline.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
  reopenAccount(hex: string, id: string): Promise<void> {
    return this.editAccount(hex, id, {closed: false});
  }

  /**
   * Delete an account.
   *
   * The account must have no entries (has_entries). Each household that uses
   * the account stops that use first, as when the account closes.
   *
   * @param hex - The hex of the workspace.
   * @param id - The hex of the account.
   * @throws ApiError ("offline") if the device is offline.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
  async deleteAccount(hex: string, id: string): Promise<void> {
    this.needOnline();
    if (hex === this.personalHex())
      for (const h of await this.sharing(id))
        if (h.uses) await this.setShared(h.id, id, {stopped: true});
    return this.write(hex, 'account', wire.fromHex(id), 'delete', {});
  }

  // --- entries: transfers, income, corrections, spends and refunds --------
  // A transfer has `from`, `to`, `date` and `note`. It also has `amount`
  // (in the units of `from`), and `amount_to` (in the units of `to`, when
  // the currencies differ).
  // Income has `account`, `amount`, `kind`, `whose`, `date` and `note`.
  // A correction has `account`, `amount` (with the sign as for a held
  // account), `date` and `note`. The only change to a correction is a delete.
  // A spend or a refund has `account`, `head`, `date` and `note`. It also has
  // `amount` (in the units of the account), and `amount_head` (in the units
  // of the head, when they differ).
  // IDs come in and go out as hex. Only spends and refunds work offline.

  /**
   * Add an entry.
   *
   * @param hex - The hex of the workspace.
   * @param type - The type of the entry.
   * @param fields - The fields of the entry.
   * @returns The hex of the new entry.
   * @throws ApiError ("offline") if the device is offline and the entry
   *   cannot be made offline.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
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

  /**
   * Change an entry.
   *
   * @param hex - The hex of the workspace.
   * @param type - The type of the entry.
   * @param id - The hex of the entry.
   * @param changes - The fields to change.
   * @throws ApiError ("offline") if the device is offline and the entry
   *   cannot change offline.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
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

  /**
   * Delete an entry.
   *
   * @param hex - The hex of the workspace.
   * @param type - The type of the entry.
   * @param id - The hex of the entry.
   * @throws ApiError ("offline") if the device is offline and the entry
   *   cannot change offline.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
  deleteEntry(hex: string, type: string, id: string): Promise<void> {
    if (!OFFLINE.includes(type)) this.needOnline();
    return this.write(hex, entryType(type), wire.fromHex(id), 'delete', {});
  }

  /**
   * Change a transfer into an EMI, for "This was an EMI" (10a).
   *
   * The engine records the EMI first, and then deletes the transfer. Thus
   * there is never a time with neither of them. If the delete fails, the EMI
   * stays, and the page of the transfer offers to delete the transfer again.
   *
   * @param hex - The hex of the workspace.
   * @param transferId - The hex of the transfer.
   * @param fields - The fields of the EMI.
   * @returns The hex of the EMI, and true if the engine deleted the transfer.
   * @throws ApiError ("offline") if the device is offline.
   * @throws Refused if the role of the user does not let the user add the
   *   EMI, or if the EMI is not correct.
   */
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

  // --- entries that repeat (build.md, Step 4, PR 3) -----------------------
  // The engine writes the first entry of a rule now. The server queues the
  // other entries QUEUE_DAYS ahead. On each sync, a device tops up the queue
  // if its member can add that kind of entry (16a). A rule that asks first
  // queues a `due` record (5a), not an entry.

  /**
   * Add a new rule, and the entry that it starts with.
   *
   * EMI rules ask first, and follow the schedule of the loan (7b).
   *
   * @param hex - The hex of the workspace.
   * @param r - The rule and its first entry.
   * @returns The hex of the new rule.
   * @throws ApiError ("offline") if the device is offline.
   * @throws ApiError if the sync fails for a cause other than offline.
   * @throws Refused if the role of the user does not let the user add the
   *   rule or the entry. Also if one of them is not correct.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * Change a rule from now on (answer 1).
   *
   * This rule ends before `from`, and a new rule starts there. The new rule
   * points back to this rule.
   *
   * @param hex - The hex of the workspace.
   * @param id - The hex of the rule.
   * @param from - The date that the new rule starts on.
   * @param c - The changes.
   * @returns The hex of the new rule.
   * @throws Refused if the rule is gone. Also if the role of the user does
   *   not let the user make a change, or if a change is not correct.
   * @throws ApiError ("offline") if the device is offline.
   * @throws ApiError if the sync fails for a cause other than offline.
   * @throws Malformed if a field has an incorrect type.
   */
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
    // Only from the end of a month (review A.23).
    const lastDay =
      (c.last_day ?? old.last_day === true) && monthEnd(from) === from;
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

  /**
   * Change only one date of a rule (4a).
   *
   * The date can be skipped. Or, it can have other amounts, another day or
   * another note. A null change puts the date back as the rule has it.
   *
   * @param hex - The hex of the workspace.
   * @param id - The hex of the rule.
   * @param due - The due date.
   * @param change - The change for that date, or null.
   * @throws ApiError ("offline") if the device is offline.
   * @throws Refused if the rule is gone. Also if the role of the user does
   *   not let the user make the change, or if the change is not correct.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * Stop a rule from a day.
   *
   * Nothing on or after that day posts. The entries that the rule made
   * before stay.
   *
   * @param hex - The hex of the workspace.
   * @param id - The hex of the rule.
   * @param from - The first day that does not post.
   * @throws ApiError ("offline") if the device is offline.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   * @throws Malformed if a field has an incorrect type.
   */
  async stopRule(hex: string, id: string, from = localDay()): Promise<void> {
    this.needOnline();
    const start = readers.opt(readers.str)(
      (await this.open(hex)).entity('rule', wire.fromHex(id))?.fields.start
    );
    await this.write(hex, 'rule', wire.fromHex(id), 'update', {
      ends: start && start > from ? start : from,
    }); // a rule that did not start yet posts nothing
  }

  /**
   * Delete a rule.
   *
   * @param hex - The hex of the workspace.
   * @param id - The hex of the rule.
   * @throws ApiError ("offline") if the device is offline.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
  deleteRule(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'rule', wire.fromHex(id), 'delete', {});
  }

  /**
   * Confirm an occurrence that waits (5a).
   *
   * The entry has what the rule posts for it, or what the person changed
   * first.
   *
   * @param hex - The hex of the workspace.
   * @param dueId - The hex of the `due` record.
   * @param fields - The fields of the entry.
   * @throws Refused if the `due` record or its rule is gone. Also if the role
   *   of the user does not let the user add the entry, or if the entry is not
   *   correct.
   * @throws Malformed if a field has an incorrect type.
   */
  async confirmDue(
    hex: string,
    dueId: string,
    fields: wire.Fields
  ): Promise<void> {
    const ws = await this.open(hex);
    const d = ws.entity('due', wire.fromHex(dueId))?.fields;
    const r = d && ws.entity('rule', readers.bytes(d.rule))?.fields;
    if (!d || !r) throw new Refused('that is gone', 'no_rule');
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

  /**
   * Skip an occurrence that waits.
   *
   * @param hex - The hex of the workspace.
   * @param dueId - The hex of the `due` record.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
  skipDue(hex: string, dueId: string): Promise<void> {
    return this.write(hex, 'due', wire.fromHex(dueId), 'update', {
      skipped: true,
    });
  }

  /**
   * Get what a rule posts on a due date.
   *
   * This uses the function in repeat.ts, which the content rules also use
   * (review A.4).
   *
   * @param r - The fields of the rule.
   * @param due - The due date.
   * @returns The fields of the entry.
   */
  private ruleEntry(r: wire.Fields, due: string): wire.Fields {
    return ruleEntry(r, due);
  }

  /**
   * Get the loan of a rule.
   *
   * This uses the function in repeat.ts, which the content rules also use
   * (review A.4).
   *
   * @param ws - The workspace.
   * @param r - The fields of the rule.
   * @returns The loan, or null if the rule has no usable loan.
   */
  private ruleLoan(ws: Workspace, r: wire.Fields): Loan | null {
    return ruleLoan(r, id => ws.entity('account', id));
  }

  /**
   * Get the state of each date of a rule, from `from` to `to`.
   *
   * A date is made (its entry or its record that waits exists), skipped, or
   * still to come.
   *
   * @param ws - The workspace.
   * @param id - The ID of the rule.
   * @param r - The fields of the rule.
   * @param from - The first date.
   * @param to - The last date.
   * @returns The dates and their states. The list is empty for an EMI rule
   *   that has no loan.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * Top up the queue of the rules on each sync (16a).
   *
   * The engine queues what is due in the next QUEUE_DAYS, if the queue does
   * not have it since the last change to the rule. It removes the queued
   * items that are out of date, where this member can. If a date went by and
   * nothing was made, the engine writes it now if it still can. If not, the
   * date stops its rule, and the engine tells the cause (8b). Failures here
   * never delay the sync.
   *
   * @param ws - The workspace.
   * @throws ApiError if the session ended.
   * @throws Malformed if a field has an incorrect type.
   */
  private async topUpRules(ws: Workspace): Promise<void> {
    if (!this.online || !ws.entities('rule').length) return;
    const me = this.me();
    const now = Date.now();
    // Use UTC, so that devices in different time zones agree on the last day
    // in the queue (review A.19).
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
    // Group the queue by item, so that there is no scan of the queue for each
    // date (review C.4.1).
    const byEntity = new Map<string, typeof queued>();
    for (const q of queued)
      byEntity.set(q.entity, [...(byEntity.get(q.entity) ?? []), q]);
    const fresh: Array<{p: Pending; at: number; alerts: Bytes[]}> = [];
    // The queued copies that are still as their rule makes them.
    const keep = new Set<string>();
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
        // If the queue still lists a copy 2 hours after its release, the
        // server will not release it. Thus the engine withdraws it, and
        // writes it here (review A.18).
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
          // The date went by, and nothing was made for it.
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
        // It can be correct by its day (for example, if an account opens
        // later). If not, it stops the rule on that day.
        if (problem) continue;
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
    // The other queued items are out of date, or they are duplicates. An item
    // is out of date if a user changed, skipped, stopped or deleted its rule
    // since. Withdraw these items where this member can.
    const stale = queued
      .filter(
        q =>
          !keep.has(wire.hex(q.change)) && (earner || q.author === this.userHex)
      )
      .map(q => q.change);
    if (stale.length) {
      await this.post(`workspaces/${uuid(ws.id)}/queue/withdraw`, {
        change_ids: stale.map(uuid),
      }).catch(() => {}); // their notifications go too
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
        // The queue is full (too_many_queued), or the server refused the
        // batch. The next sync tries again.
        if (e instanceof ApiError && !e.endsSession) break;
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
        // Withdraw them, so that the next sync queues them again with their
        // notifications (review A.25).
        await this.post(`workspaces/${uuid(ws.id)}/queue/withdraw`, {
          change_ids: failed.map(uuid),
        }).catch(() => {});
        break;
      }
    }
    if (wrote) await this.push(ws);
  }

  /**
   * Find who gets a notification about an occurrence on its day (9a).
   *
   * These are the owners of the accounts of members that the occurrence
   * uses, other than you.
   *
   * @param ws - The workspace.
   * @param type - The type of the entry.
   * @param x - The fields of the entry.
   * @returns The IDs of the owners.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * List the rules for "Repeating" (More).
   *
   * The list has each rule that no other rule continues from, with its next
   * date. The rule with the earliest next date is first. A rule with no next
   * date is last.
   *
   * @param hex - The hex of the workspace.
   * @param today - The date of today.
   * @returns The rules, and if this user can add a rule.
   */
  async repeating(hex: string, today = localDay()): Promise<RepeatingView> {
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
        // Look one month ahead first. Look more only if there is no next
        // date in that month. Then a daily rule does not need to calculate
        // 400 dates (review C.4.10).
        /**
         * Find the first date to come in a number of days from today.
         *
         * @param days - The number of days.
         * @returns The date, or undefined if there is none.
         */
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

  /**
   * Make the summary of a rule for the screens.
   *
   * @param ws - The workspace.
   * @param id - The ID of the rule.
   * @param r - The fields of the rule.
   * @returns The summary.
   * @throws Malformed if a field has an incorrect type.
   */
  private ruleSummary(ws: Workspace, id: Bytes, r: wire.Fields) {
    const e = wire.fields(r.entry, 'entry');
    const str = readers.opt(readers.str);
    const num = readers.opt(readers.num);
    const failed = r.failed === undefined ? undefined : wire.fields(r.failed);
    /**
     * Get the name of an account, if the value is the ID of an account.
     *
     * @param a - The value.
     * @returns The name, or null.
     */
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

  /**
   * Get the data for the page of a rule.
   *
   * The page shows the rule, and the dates to come, which the user can
   * change or skip. It also shows what the rule made, and the rules before
   * it.
   *
   * @param hex - The hex of the workspace.
   * @param id - The hex of the rule.
   * @param today - The date of today.
   * @returns The data for the page, or null if there is no such rule.
   * @throws Malformed if a field has an incorrect type.
   */
  async rulePage(
    hex: string,
    id: string,
    today = localDay()
  ): Promise<RulePage> {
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

  /**
   * List the occurrences that wait for a yes (5a), for the top of the Log.
   *
   * The list is the oldest first, and tells what each occurrence posts.
   *
   * @param hex - The hex of the workspace.
   * @returns The occurrences.
   * @throws Malformed if a field has an incorrect type.
   */
  async waitingDues(hex: string): Promise<WaitingDue[]> {
    const ws = await this.open(hex);
    // Find the latest entry of each rule in one pass, not with a sort for each
    // due date (review C.4.14).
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

  // --- reminders (build.md, Step 4, PR 4) ---------------------------------
  // Your own devices write your own reminders on each sync, 60 days ahead
  // (2b). The reminders are sealed to you (1a). They do not contain words.
  // Thus the device that opens a reminder writes the words from its copy, as
  // the data is at that time (3a).

  /**
   * Get your reminder time, and the kinds of reminders that you turned off.
   *
   * The record of your personal workspace keeps them (4a), so they are the
   * same on each device.
   *
   * @returns The time, and the kinds that are off.
   * @throws Malformed if a field has an incorrect type.
   */
  async reminderPrefs(): Promise<{at: string; off: string[]}> {
    const ps = this.personalHex();
    const w = ps ? (await this.open(ps)).record() : undefined;
    return {
      at: readers.opt(readers.str)(w?.remind_at) ?? REMIND_AT,
      off: readers.listOf(w?.remind_off ?? [], readers.str),
    };
  }

  /**
   * Set your reminder time, or the kinds of reminders that are off.
   *
   * @param p - The new time, the kinds that are off, or the two.
   * @throws Error if there is no personal workspace.
   * @throws Refused if the role of the user does not let the user make the
   *   change, or if the change is not correct.
   */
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

  /**
   * Find the reminders that you must get from this workspace in the next 60
   * days.
   *
   * An occurrence that waits for a yes gets a reminder on its day. Each
   * entry that posts without a yes gets a reminder on the day before. An EMI
   * that no rule pays gets a reminder 3 days before and one on the day (6a:
   * in Home, only earners get them).
   *
   * @param ws - The workspace.
   * @param prefs - Your reminder time, the kinds that are off, and the
   *   settings for the export reminders.
   * @param now - The time now, in milliseconds.
   * @returns The reminders, with their IDs and the times to send them.
   * @throws Malformed if a field has an incorrect type.
   */
  private wantedReminders(
    ws: Workspace,
    prefs: {at: string; off: string[]; exportRemind?: wire.Fields[]},
    now = Date.now()
  ): Array<{id: string; sendAt: number; data: ReminderData}> {
    const today = localDay(new Date(now));
    const horizon = localDay(new Date(now + QUEUE_DAYS * 86_400_000));
    const home = ws.state.kind === 'household';
    const out: Array<{id: string; sendAt: number; data: ReminderData}> = [];
    /**
     * Add a reminder, unless its kind is off or its due date went by.
     *
     * @param kind - The kind of reminder.
     * @param entity - The ID of the item that the reminder is about.
     * @param due - The due date.
     * @param day - The day to send the reminder.
     * @param when - "day" or "before", or a snooze.
     */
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
      }); // a reminder past its time goes immediately (7b)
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
      // A rule that ended still pays before its end (review A.26).
      const paidByRule = ws
        .entities('rule')
        .filter(r => r.fields.kind === 'emi');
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
    // The export of the month (12a, 8a). The reminder goes on the first day of
    // each month at your time, to the earners of the workspace. In your
    // personal workspace, it goes to you. It does not go if it is off for
    // this workspace, or if the export is done. A snooze sends it at the time
    // of the snooze, until the next month comes.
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
      /**
       * Tell if a member did the export since the start of a month.
       *
       * @param start - The first day of the month.
       * @returns True if the export is done.
       */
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
    // The statement of a card, until it is paid. The reminder goes 3 days
    // before and on its due day. In Home, it goes to each member who can pay
    // it (5b).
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

  /**
   * Send and withdraw your reminders on each sync.
   *
   * The engine sends new reminders and reminders that moved. It withdraws
   * the reminders that are no longer due. Each reminder whose time came also
   * goes into Notifications (8a). Failures here never delay the sync.
   *
   * @param ws - The workspace.
   * @throws ApiError if the session ended.
   * @throws Malformed if a column has an incorrect type.
   */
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
        // Delete the rows only after the server withdraws the reminders. If
        // the withdraw fails, the next sync tries again (review A.22).
        this.db.exec({
          sql: `delete from reminders_sent where id in (${stale.map(() => '?').join(',')})`,
          bind: stale,
        });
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
    }); // the reminders that went a long time ago
  }

  /**
   * Write the words of a reminder from the copy on this device, as the copy
   * is now (3a).
   *
   * Examples are "Rent ₹42,000.00 posts tomorrow", "Electricity is waiting
   * for your yes" and "Car loan's EMI of ₹15,000.00 is due in 3 days". The
   * words can also tell that the entry is already recorded.
   *
   * @param ws - The workspace.
   * @param d - The data of the reminder.
   * @param today - The date of today.
   * @returns The words, and the path that the reminder opens.
   * @throws Malformed if a field has an incorrect type.
   */
  private reminderText(
    ws: Workspace,
    d: ReminderData,
    today = localDay()
  ): {text: string; path: string} {
    /**
     * Tell a day in relation to today, for example "tomorrow" or
     * "in 3 days".
     *
     * @param day - The date.
     * @returns The words for the day.
     */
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
      // "Credit card is due in 3 days: ₹23,450.00, minimum ₹1,200.00" (11a),
      // or that the card is paid
      const a = ws.entity('account', id);
      const name = readers.opt(readers.str)(a?.fields.name) ?? 'A card';
      if (!a || a.deleted || a.fields.statement_day === undefined)
        return {text: `${name}: no longer has a due date`, path: '/books'};
      // Keep the status until something changes, because Notifications asks
      // again for each reminder row (review C.4.8).
      const k = `${ws.hex}|${d.ref}|${today}|${ws.version}`;
      if (this.cardKept?.k !== k)
        this.cardKept = {
          k,
          c: this.cardStatus(ws, id, a.fields, this.liveOnce(ws), today),
        };
      const c = this.cardKept.c;
      /**
       * Format an amount in the currency of the card.
       *
       * @param n - The amount, in the smallest unit of the currency.
       * @returns The formatted amount.
       * @throws Malformed if a field has an incorrect type.
       */
      const money = (n: number) =>
        formatAmount(
          n,
          readers.str(a.fields.currency),
          readers.num(a.fields.minor)
        );
      // There is a later statement since.
      if (c.due !== d.due)
        return {text: `${name} was due ${d.due}`, path: `/books/${d.ref}`};
      if (!c.left) return {text: `${name}: paid`, path: `/books/${d.ref}`};
      return {
        text: `${name} is due ${rel(d.due)}: ${money(c.left)}${c.minimum ? `, minimum ${money(c.minimum)}` : ''}`,
        path: `/books/${d.ref}`,
      };
    }
    if (d.kind === 'export') {
      // "Export Home: January started. Last export 1 Dec" (12a),
      // or that the export is done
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
    if (d.kind === 'waiting') return {text: `${name} waits for your yes`, path};
    const e = this.ruleEntry(rec.fields, d.due);
    const amount =
      typeof e.amount === 'number' && s?.currency
        ? ` ${formatAmount(e.amount, readers.str(s.currency), readers.num(s.minor))}`
        : '';
    return {text: `${name}${amount} posts ${rel(day.day)}`, path};
  }

  /**
   * Get the reminders that this device sent for a workspace.
   *
   * The list starts with the first reminder to send. Settings and the tests
   * use this list.
   *
   * @param hex - The ID of the workspace, as hex.
   * @returns The reminders, each with its ID, its time, its data and its text.
   */
  async upcomingReminders(hex: string): Promise<UpcomingReminder[]> {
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

  // --- import (build.md, PR 7) -----------------------------------------------
  // The screens on the device read the file. This part gives the data that
  // the check needs. It also saves, resumes and undoes an import.

  /**
   * Get the data that the Import screen and the check use.
   *
   * The data has these parts:
   * - The accounts that the import can go into. Each account has the columns
   *   that tell how to read the files of its bank.
   * - The entries that are already recorded, for duplicates and pairs. Each
   *   amount has a sign and an account. An entry is `waiting` if it is an
   *   imported spend or income that no person changed.
   * - The budget heads.
   * - The last budget head of each note.
   * - The changes that this member can record.
   *
   * @param hex - The ID of the workspace, as hex.
   * @returns An object with `accounts`, `known`, `heads` and `noteHeads`.
   *   It also has `me` (the user), `main` (the main currency), `monthDay`,
   *   and `may` (the changes that the member can make).
   * @throws Malformed if a field has an incorrect type.
   */
  async importView(hex: string): Promise<ImportView> {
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
    /**
     * Tell if this member can do an action on a type of record.
     *
     * @param t - The type of the record.
     * @param a - The action. It is `create` if you do not give it.
     * @returns True if the rules let the member do the action.
     */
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

  /**
   * Save how to read the bank files of an account (4a).
   *
   * The first save makes the record. After that, a save replaces all of it.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param accountId - The ID of the account, as hex.
   * @param c - The columns: the amounts, the names, the date format and,
   *   if there is one, the decimal mark.
   * @throws ApiError if the device is offline.
   */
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
    }; // The fields keep the decimal mark (review A.1).
    if (had) await this.write(hex, 'columns', had, 'update', fields);
    else
      await this.write(hex, 'columns', f.newId(), 'create', {
        account: wire.fromHex(accountId),
        ...fields,
      });
  }

  /**
   * Save an import (2a): first its record, then its entries, 500 at a time.
   *
   * A join is a row that is the other half of an entry that is already
   * recorded (11a). The transfer replaces that entry.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param importPlan - The accounts, the entries and the joins of the import.
   * @returns The ID of the import as hex, and `done`. `done` is true if the
   *   device sent all the changes. If not, Resume continues the import (12a).
   * @throws ApiError if the device is offline.
   * @throws Error if a transfer is not valid. Then the device saves nothing.
   * @throws Malformed if a field has an incorrect type.
   */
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
    // Check each transfer before the save starts. If the rules refused a
    // transfer later, its joined entry could stay deleted, with no entry in
    // its place (review A.3). The check does not include the import, because
    // the import is not written yet. The other checks are the same.
    for (const t of [
      ...importPlan.entries.filter(e => e.type === 'transfer'),
      ...importPlan.joins,
    ]) {
      /**
       * Check the fields of a new transfer with the rules of the client.
       *
       * @param x - The fields of the transfer.
       * @returns The problem, or null if there is no problem.
       */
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
      // A transfer of an import does not need an amount in the main currency
      // (version 24). Thus the check accepts a transfer that has only that
      // problem.
      const problem =
        check(idsIn(t.fields)) && check({...idsIn(t.fields), amount_main: 1});
      if (problem)
        throw new Error(
          `You cannot save the transfer on ${readers.str(t.fields.date)} (${problem}). Save its rows apart instead`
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
          // Delete the known entry only after its transfer is in. `join` names
          // the transfer. The engine removes `join` before it sends the change.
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

  /**
   * Add changes to the import queue of a workspace, in one transaction.
   *
   * @param ws - The workspace.
   * @param importId - The ID of the import that the changes are for.
   * @param changes - The changes. Each change has a type, an entity ID, an
   *   action and the fields.
   * @throws The database error, after the rollback.
   */
  private enqueue(
    ws: Workspace,
    importId: Bytes,
    changes: Array<[string, Bytes, string, wire.Fields]>
  ): void {
    this.db.exec('begin');
    try {
      // Put the changes after the rows that already wait under this import.
      // Then no row collides (review A.17). Such rows occur if an undo starts
      // while the import still saves.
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

  /**
   * Send the changes in the import queue, SEND_MAX at a time.
   *
   * Each batch goes out of the queue when it goes into the outbox. The engine
   * drops a change that is no longer valid. For example, a member deleted its
   * budget head in the meantime.
   *
   * This method is also the Resume of the page (12a), for an import or undo
   * that stopped. It also tries when the device is marked offline, because
   * the drop in the connection can be over.
   *
   * @param hex - The ID of the workspace, as hex.
   * @returns True when the queue is empty and the device sent the outbox.
   *   False if the device is offline, or if the transfers of a batch do not go.
   * @throws The error of a change, if it is not a refusal.
   * @throws The error of the sync, if it is not an `offline` ApiError.
   */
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
              // Delete a joined entry only after its transfer is in the Log. If
              // the server refused the transfer, the entry stays (review A.16).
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
          // The rows of the batch went out of the outbox with the rollback.
          ws.forgetUnsent();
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
      // The transfers of the batch did not go. Resume tries again.
      if (stalled > 1) return false;
    }
  }

  /**
   * List the imports of a workspace.
   *
   * Each import has these data:
   * - The names of its accounts.
   * - The number of rows that it saved.
   * - The number of its entries that the Log holds.
   * - The number of its entries that this device must still send.
   * - The number of entries that the undo of the import deleted.
   *
   * @param hex - The ID of the workspace, as hex.
   * @returns The imports. Each import also has the number of its rows in the
   *   queue, the member who made it, and the time.
   * @throws Malformed if a field has an incorrect type.
   */
  async imports(hex: string): Promise<ImportSummary[]> {
    const ws = await this.open(hex);
    const [saved, unsent] = [
      new Map<string, number>(),
      new Map<string, number>(),
    ];
    for (const e of ws.liveEntries()) {
      if (e.fields.import === undefined) continue;
      const k = wire.hex(readers.bytes(e.fields.import));
      // This is the same as `entity()`, without one query for each entry.
      const m = e.pending ? unsent : saved;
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

  /**
   * Show what an undo of an import will do (15a).
   *
   * The undo removes the entries of the import that no person changed since.
   * The changed entries stay. A transfer that the import joined with an
   * entry recorded before also stays, because that entry is gone. Such a
   * transfer has one side that is not in the accounts of the import.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param importId - The ID of the import, as hex.
   * @returns `gone`, the entries that the undo removes, as `type:id`. Also
   *   `stay`, the entries that stay, each with its cause and the name of the
   *   member who changed it.
   * @throws Error if there is no such import.
   * @throws Malformed if a field has an incorrect type.
   */
  async undoView(hex: string, importId: string): Promise<UndoView> {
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

  /**
   * Undo an import (15a, earners).
   *
   * Delete the entries that no person changed since, 500 at a time. Then tell
   * how many entries went.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param importId - The ID of the import, as hex.
   * @returns The number of entries that the undo removes, and `done`. `done`
   *   is true if the device sent all the changes.
   * @throws ApiError if the device is offline.
   * @throws Refused if the role of the user does not let the user undo.
   * @throws Error if there is no such import.
   */
  async undoImport(
    hex: string,
    importId: string
  ): Promise<{undone: number; done: boolean}> {
    this.needOnline();
    const ws = await this.ws(hex);
    if (!rules.may(ws.state, this.userHex, 'import', 'update'))
      throw new Refused('your role does not let you do this', 'not_allowed');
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

  /**
   * List the imported spends that still have no budget head (14a).
   *
   * The newest spend is first. A spend on a closed budget head also needs a
   * budget head (3a, PR 2). This applies if the date of the spend is in the
   * month of the close or after it.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param today - The date of today.
   * @returns `rows`, the spends. Also `recent`, the recent budget heads that
   *   the user can give to the spends.
   * @throws Malformed if a field has an incorrect type.
   */
  async headless(hex: string, today = localDay()): Promise<HeadlessView> {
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
    /**
     * Tell if a spend is on a closed budget head, in its month or later.
     *
     * @param e - The spend.
     * @returns True if the spend needs a new budget head.
     * @throws Malformed if a field has an incorrect type.
     */
    const late = (e: {fields: wire.Fields}) => {
      // A budget head that took over can also be closed since (review A.11).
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

  /**
   * Give one budget head to a set of imported spends, and send them together.
   *
   * This is review C.4.7. Spends work offline.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param ids - The IDs of the spends, as hex.
   * @param head - The ID of the budget head, as hex.
   * @throws The error of the sync, if it is not an `offline` ApiError.
   */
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

  // Groups, budget heads, moves, the month's day and the ratio of Home need a
  // connection. The IDs go in and come out as hex.

  /**
   * Add a group.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param name - The name of the group.
   * @param colour - The color of the group.
   * @returns The ID of the new group, as hex.
   * @throws ApiError if the device is offline.
   */
  async addGroup(hex: string, name: string, colour: string): Promise<string> {
    this.needOnline();
    const id = f.newId();
    await this.write(hex, 'group', id, 'create', {name, colour});
    return wire.hex(id);
  }

  /**
   * Change the name or the color of a group.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the group, as hex.
   * @param changes - The new name, the new color, or both.
   * @throws ApiError if the device is offline.
   */
  editGroup(
    hex: string,
    id: string,
    changes: {name?: string; colour?: string}
  ): Promise<void> {
    this.needOnline();
    return this.write(hex, 'group', wire.fromHex(id), 'update', changes);
  }

  /**
   * Delete a group.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the group, as hex.
   * @throws ApiError if the device is offline.
   */
  deleteGroup(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'group', wire.fromHex(id), 'delete', {});
  }

  /**
   * Add a budget head.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param h - The fields: name, group, currency and kind. Then `amount`,
   *   `every`, or `target` and `by`. Also `shares` as [{member, part}], to
   *   use in place of the ratio of Home.
   * @returns The ID of the new budget head, as hex.
   * @throws ApiError if the device is offline.
   * @throws Malformed if a field has an incorrect type.
   */
  async addHead(hex: string, h: wire.Fields): Promise<string> {
    this.needOnline();
    const id = f.newId();
    await this.write(hex, 'head', id, 'create', {
      ...headIn(h),
      minor: minorUnits(readers.str(h.currency)),
    });
    return wire.hex(id);
  }

  /**
   * Change a budget head.
   *
   * A new kind clears the fields that do not apply now. The engine cannot
   * remove a field. It can only set the field to none.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the budget head, as hex.
   * @param changes - The fields to change.
   * @throws ApiError if the device is offline.
   */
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

  /**
   * Delete a budget head.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the budget head, as hex.
   * @throws ApiError if the device is offline.
   */
  deleteHead(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'head', wire.fromHex(id), 'delete', {});
  }

  // --- debts between members (build.md, Step 4, part 2) ----------------------

  /**
   * Record that a member paid for other members.
   *
   * There is one debt for each part, and the debts share a batch (1a). The
   * engine leaves out the part of the payer (7a). A debt needs a connection,
   * as each new record does, except a spend.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param d - The fields: paid_by (a member), parts [{member, amount}],
   *   currency, date and note.
   * @returns The IDs of the new debts, as hex.
   * @throws ApiError if the device is offline.
   * @throws Refused if no part is for a member other than the payer.
   */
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

  /**
   * Change the amount, the date or the note of a debt (5a).
   *
   * The members of the debt do not change.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the debt, as hex.
   * @param changes - The fields to change.
   * @throws ApiError if the device is offline.
   */
  editDebt(hex: string, id: string, changes: wire.Fields): Promise<void> {
    this.needOnline();
    return this.write(hex, 'debt', wire.fromHex(id), 'update', changes);
  }

  /**
   * Delete a debt.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the debt, as hex.
   * @throws ApiError if the device is offline.
   */
  deleteDebt(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'debt', wire.fromHex(id), 'delete', {});
  }

  /**
   * Settle up between two members.
   *
   * The transfer goes first. Then the settling goes, and it names the
   * transfer (2a). If the server refuses the settling, the engine removes the
   * transfer.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param s - The fields: paid_by, paid_to, amount, currency, date and
   *   note. For a transfer, also from and to (the IDs of the accounts).
   * @returns The ID of the settling, as hex.
   * @throws ApiError if the device is offline.
   * @throws The error of the transfer or of the settling.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * Delete a settling.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the settling, as hex.
   * @throws ApiError if the device is offline.
   */
  deleteSettle(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'settle', wire.fromHex(id), 'delete', {});
  }

  /**
   * Show the debts between members (9a).
   *
   * The engine nets each pair and currency. The oldest is first (3a). Each
   * pair has its debts and settlings. The result also has the names and tells
   * if all the debts are settled. The names are as the members signed them.
   * The engine keeps a name after its member leaves (7a).
   *
   * @param hex - The ID of the workspace, as hex.
   * @returns The pairs, `allSquare`, the names, the active members and the
   *   user.
   */
  async debts(hex: string): Promise<DebtsView> {
    const ws = await this.open(hex);
    // One query for each type, not for each record (review C.4.14).
    const made = new Map(['debt', 'settle'].map(t => [t, ws.creators(t)]));
    /**
     * Get the seq of the change that made a record.
     *
     * @param type - The type of the record.
     * @param id - The ID of the record.
     * @returns The seq, or `Number.MAX_SAFE_INTEGER` if the record is not
     *   sent yet.
     */
    const at = (type: string, id: Bytes) =>
      // A record that is not sent yet goes last.
      made.get(type)!.get(wire.hex(id))?.seq ?? Number.MAX_SAFE_INTEGER;
    /**
     * Get the debts or the settlings, with the fields that the netting needs.
     *
     * @param type - `debt` or `settle`.
     * @returns The records.
     */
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

  // --- history and restore (build.md, Step 4, part 1) ------------------------

  /**
   * Get the changes of a record. The oldest change is first.
   *
   * Each change tells who made it, when, and each field that it changed,
   * with the old and the new value. The names of accounts, budget heads,
   * groups and persons are as they were at that change. The amounts are in
   * their own currency.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param type - The type of the record.
   * @param id - The ID of the record, as hex.
   * @returns The changes, `deleted` (true if the record is deleted now), and
   *   `now`, the fields that a restore brings back.
   * @throws Error if records of that type have no history.
   * @throws Malformed if a field has an incorrect type.
   */
  async history(hex: string, type: string, id: string): Promise<HistoryView> {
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
      /**
       * Show a value of a field in words, as it was at this change.
       *
       * @param k - The name of the field.
       * @param v - The value.
       * @returns The value in words, or null if there is no value.
       */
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
    // This is what a restore brings back: the fields as they were last
    // changed, with the names that they have today (the note of 2b).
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

  /**
   * Show one value of a history in words.
   *
   * An ID becomes the name that it had at seq. An amount is in its currency.
   * A date is as the database keeps it.
   *
   * @param ws - The workspace.
   * @param type - The type of the record.
   * @param k - The name of the field.
   * @param v - The value.
   * @param rec - The fields of the record at that change.
   * @param seq - The seq of the change.
   * @param main - The main currency, if there is one.
   * @returns The value in words. It is an empty string for a list, and for
   *   an ID in a different field.
   * @throws Malformed if a field has an incorrect type.
   */
  private historyValue(
    ws: Workspace,
    type: string,
    k: string,
    v: wire.Value,
    rec: wire.Fields,
    seq: number,
    main?: string
  ): string {
    /**
     * Get the name of a record as it was at seq.
     *
     * @param t - The type of the record.
     * @param x - The ID of the record.
     * @returns The name, or null if there is no name.
     * @throws Malformed if a field has an incorrect type.
     */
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
    // A list (shares, choices, terms) shows as changed, without its values.
    return '';
  }

  /**
   * Bring back a deleted record as it was (version 15).
   *
   * The record is checked as if it were new. If the group of a budget head is
   * also deleted, the group comes back first. The budget head starts again
   * empty from next month. A member who can add the record can restore it,
   * online.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param type - The type of the record.
   * @param id - The ID of the record, as hex.
   * @param today - The date of today.
   * @throws ApiError if the device is offline.
   * @throws Refused if records of that type cannot be restored.
   * @throws Malformed if a field has an incorrect type.
   */
  async restore(
    hex: string,
    type: string,
    id: string,
    today = localDay()
  ): Promise<void> {
    this.needOnline();
    if (!RESTORABLE.includes(type))
      throw new Refused(
        'that change is not valid (not_restorable)',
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

  /**
   * Add a move of money between budget heads.
   *
   * A move does not change. To change it, delete it and make it again.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param m - The fields: from and to, amount, date and note. From and to
   *   are budget heads. Leave one out for "Not yet given to a budget head".
   * @returns The ID of the new move, as hex.
   * @throws ApiError if the device is offline.
   */
  async addMove(hex: string, m: wire.Fields): Promise<string> {
    this.needOnline();
    const id = f.newId();
    await this.write(hex, 'move', id, 'create', idsIn(m));
    return wire.hex(id);
  }

  /**
   * Delete a move.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the move, as hex.
   * @throws ApiError if the device is offline.
   */
  deleteMove(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'move', wire.fromHex(id), 'delete', {});
  }

  /**
   * Record money that a long-term budget head already had in an account (6b).
   *
   * This record does not change. To change it, delete it and add it again
   * (12a).
   *
   * @param hex - The ID of the workspace, as hex.
   * @param x - The fields: head, account and amount.
   * @returns The ID of the new record, as hex.
   * @throws ApiError if the device is offline.
   */
  async addHeld(hex: string, x: wire.Fields): Promise<string> {
    this.needOnline();
    const id = f.newId();
    await this.write(hex, 'held', id, 'create', idsIn(x));
    return wire.hex(id);
  }

  /**
   * Delete a record of money that a budget head already had.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the record, as hex.
   * @throws ApiError if the device is offline.
   */
  deleteHeld(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'held', wire.fromHex(id), 'delete', {});
  }

  /**
   * Record the answer for a target that is reached, or whose month ended short.
   *
   * The answer goes into the draft for next month (18b, 1a in the checklist).
   * If there is no draft, the engine starts one for it. The answer counts
   * from that month after the draft is made live. The month of the question
   * gets nothing (1b, round 2). This works offline.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param headId - The ID of the budget head, as hex.
   * @param c - The answer: {month, choice, target?, by?}.
   * @param today - The date of today.
   * @returns The ID of the draft, as hex.
   * @throws Error if the budget head is not there, or if its month does not
   *   wait for an answer. Also if a draft has an answer for a later month.
   *   Each means that a member answered first, on this device or a different
   *   one.
   * @throws Error from `draftFor` or `planHead`, for example if the draft
   *   cannot change now.
   * @throws Malformed if a field has an incorrect type.
   */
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
      // The answer came here, or on another device first.
      throw new Error('someone had already answered that by then');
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

  /**
   * Find the draft for next month, or start one.
   *
   * The draft is the newest draft that is not live yet. If there is none,
   * the engine starts a new one with this reason.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param ws - The workspace.
   * @param today - The date of today.
   * @param reason - The reason for a new draft.
   * @returns The ID of the draft, as hex.
   */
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

  /**
   * Set the month's day of a workspace.
   *
   * The user sets it one time, and the screen asks for a confirmation. A
   * personal workspace can have no record of its own yet.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param day - The month's day.
   * @throws ApiError if the device is offline.
   */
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

  // --- the month's day (step 5, part 4, version 23) --------------------------

  /**
   * Set a new month's day from a month that did not start yet (16a, 1a in
   * PR 4).
   *
   * The new day is a day of the month, or the last working day. The month
   * before becomes short or long, so that the next month starts on the new
   * day. This change replaces a change that is already planned from that
   * month or later. The engine refuses the change if a live budget model
   * then does not start on its day, because its month will move.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param from - The month that the new day starts from.
   * @param set - The day of the month, or the rule `last_working`.
   * @param today - The date of today.
   * @throws ApiError if the device is offline.
   * @throws Error if the month's day is not set, or if the month already
   *   started. Also if the month before has no days, or if a live budget
   *   model will move.
   * @throws Malformed if a field has an incorrect type.
   */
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
      // The days are given, thus `sched` is a schedule.
      typeof sched === 'number' ? {base: sched, days: [], early: []} : sched;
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

  /**
   * Start next month early (16a).
   *
   * The start can be a maximum of 7 days before the planned start, and it is
   * for that month only. The money of the month is given at the early start.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param today - The date of today.
   * @throws ApiError if the device is offline.
   * @throws Error if next month starts in more than 7 days.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * Undo an early start (4b, PR 4).
   *
   * The undo is possible only on the day of the early start, and only if no
   * money was spent since.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param today - The date of today.
   * @throws ApiError if the device is offline.
   * @throws Error if the early start was not today, or if money was spent.
   * @throws Malformed if a field has an incorrect type.
   */
  async undoEarly(hex: string, today = localDay()): Promise<void> {
    this.needOnline();
    const ws = await this.open(hex);
    const w = ws.record() ?? {};
    const list = readers.listOf(w.early ?? [], readEarly);
    const e = list.find(x => x.on === today);
    if (!e) throw new Error('Only on the day that it started');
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

  /**
   * Show the month's day as the menu of the Budget shows it.
   *
   * The result has these parts:
   * - The setting now, and each change that is planned.
   * - If next month can start early, and its planned start.
   * - An early start that the user can undo today.
   *
   * @param ws - The workspace.
   * @param today - The date of today.
   * @returns `now`, `planned`, `early` and `undo`.
   */
  private dayView(ws: Workspace, today: string) {
    const w = ws.record() ?? {};
    const day = monthDays(w);
    const start = monthStart(today, day);
    const name = monthName(start, day);
    const s = typeof day === 'number' ? null : day;
    /**
     * Get the month's day that applies to a month.
     *
     * @param ym - The month.
     * @returns The day, or the rule `last_working`.
     */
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

  /**
   * Tell if the stickers are on for the user (PR 8, version 13).
   *
   * The switch is on the record of the personal workspace of the user. Thus
   * it gets to all the devices of the user (1a).
   *
   * @returns True if the stickers are on, or if there is no personal
   *   workspace.
   */
  async stickersOn(): Promise<boolean> {
    const ps = this.personalHex();
    return !ps || (await this.open(ps)).record()?.stickers !== false;
  }

  /**
   * Set the stickers on or off for the user.
   *
   * @param on - True to show the stickers.
   * @throws Error if the user has no personal workspace.
   */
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
    ); // There is no record until the workspace has a main currency.
  }

  /**
   * Get the stickers for each screen, from the records (2a).
   *
   * There are no stickers when the switch is off. Each sticker shows until
   * the end of its month.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param today - The date of today.
   * @returns `on`, the stickers of the budget heads and the loans, and the
   *   other stickers.
   * @throws Malformed if a field has an incorrect type.
   */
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
    // Find the first spend of the workspace: the earliest that is still
    // recorded. A spend that is not sent is the newest (8a, 8b).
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
    // Do one pass through the entries, not one for each loan (review C.3.4).
    const byLoan = new Map<string, Array<{date: string; n: number}>>();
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
      // An export of all the workspace this month, after its reminder on the
      // first day of the month (`design.md`, 10b).
      backedUp: exportedSince(ws, start, today),
    };
  }

  /**
   * Set the expected income, one time (build.md, Income).
   *
   * The expected income is an amount in the main currency for each month,
   * from the first day of a month.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param from - The first day of the month that it starts from.
   * @param amount - The amount for each month.
   * @throws ApiError if the device is offline.
   */
  async setExpected(hex: string, from: string, amount: number): Promise<void> {
    this.needOnline();
    const ws = await this.open(hex);
    await this.write(hex, 'workspace', ws.id, 'update', {
      expected: [{from, amount}],
    });
  }

  /**
   * Record which account holds the leftover of each month that ended.
   *
   * This works offline, as the answer for a target does. If there are two
   * answers for one month, the first answer that the server gets counts.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param answers - The answers, as [{month, account}].
   * @param today - The date of today.
   * @throws Error if a month does not wait for an answer now.
   */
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

  /**
   * Set the ratio of Home from a day. The screen gives today.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param from - The day that the ratio starts from.
   * @param shares - The shares as [{member, part}], for all the members. The
   *   parts add up to 10,000.
   * @throws ApiError if the device is offline.
   */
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

  /**
   * Set new shares after a member joins or leaves (answers 6c, 11).
   *
   * First, the engine sets the ratio of Home from next month, if the user
   * asks for it. Then it sets each budget head that has its own shares. These
   * changes go into the draft for next month (18b). If there is no draft, the
   * engine starts one for them.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param shares - The new ratio of Home, as in `setRatio`, or null.
   * @param heads - The budget heads, as [{id, shares}]. The shares are as in
   *   `setRatio`.
   * @param reason - The reason for a new draft.
   * @param today - The date of today.
   * @returns The ID of the draft, as hex.
   */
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

  // --- budget models and drafts (step 5, part 1, version 20) -----------------

  /**
   * Get the budget models of a workspace.
   *
   * Each model starts from the first day of its month as that day is now. A
   * month that started early takes its model with it (16a, PR 4).
   *
   * @param ws - The workspace.
   * @returns The budget models.
   */
  private modelsIn(ws: Workspace): Model[] {
    const day = monthDays(ws.record());
    const list = modelsOf(
      ws.entities('model').map(e => ({id: wire.hex(e.id), fields: e.fields}))
    );
    return typeof day === 'number'
      ? list
      : list.map(m => ({...m, from: monthStart(m.from, day)}));
  }

  /**
   * Get the record of the workspace as the budget models make it (models.ts).
   *
   * @param ws - The workspace.
   * @param models - The budget models.
   * @returns The fields of the record.
   */
  private wsFields(ws: Workspace, models = this.modelsIn(ws)): wire.Fields {
    return workspaceWithModels(ws.record() ?? {}, models);
  }

  /**
   * Get the budget heads as the budget models make them (models.ts).
   *
   * @param ws - The workspace.
   * @param models - The budget models.
   * @returns The budget heads, with their fields from the models.
   */
  private modelHeads(
    ws: Workspace,
    models = this.modelsIn(ws)
  ): Array<{id: Bytes; fields: wire.Fields; conflict: boolean}> {
    return ws.entities('head').map(e => ({
      ...e,
      fields: headWithModels(e.fields, wire.hex(e.id), models),
    }));
  }

  /**
   * Get the budget heads that a draft plans.
   *
   * @param ws - The workspace.
   * @param draft - The ID of the draft, as hex.
   * @returns The plan of each budget head, by the ID of the budget head.
   * @throws Malformed if a field has an incorrect type.
   */
  private draftHeads(ws: Workspace, draft: string): Map<string, wire.Fields> {
    const out = new Map<string, wire.Fields>();
    for (const e of ws.entities('draft_head'))
      if (wire.hex(readers.bytes(e.fields.draft)) === draft)
        out.set(wire.hex(readers.bytes(e.fields.head)), e.fields);
    return out;
  }

  /**
   * Find the budget model that the month of a draft uses now, if the draft
   * is behind (13a).
   *
   * The draft is behind if that model is not the model that the draft was
   * planned from.
   *
   * @param models - The budget models.
   * @param d - The fields of the draft.
   * @returns The model, or null if the draft is live or not behind.
   * @throws Malformed if a field has an incorrect type.
   */
  private behind(models: Model[], d: wire.Fields): Model | null {
    if (d.live) return null;
    const m = modelAt(models, readers.str(d.month));
    return m && m.id !== (d.base ? wire.hex(readers.bytes(d.base)) : null)
      ? m
      : null;
  }

  /**
   * Find the target answer for each budget head that a draft holds.
   *
   * This is 1a in the checklist.
   *
   * @param ws - The workspace.
   * @returns For each budget head: the draft, its month and its reason.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * List the drafts of a workspace (3a).
   *
   * The drafts that are not live come first, in the sequence of their months.
   * Then come the drafts that are live, the newest first.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param today - The date of today.
   * @returns The drafts, next month, the name of next month, and the names
   *   of the members.
   */
  async drafts(hex: string, today = localDay()): Promise<DraftsView> {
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

  /**
   * Find what a draft changes from the live budget for its month.
   *
   * The page of the draft counts with the same rules (review A.2).
   *
   * @param ws - The workspace.
   * @param id - The ID of the draft, as hex.
   * @param d - The fields of the draft.
   * @param models - The budget models.
   * @returns The IDs of the changed budget heads, then `expected` and
   *   `ratio` if they changed.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * Show a draft as its screen shows it (round 2).
   *
   * The result has these parts:
   * - All the budget heads, by group.
   * - The live plan for its month, next to the plan of the draft.
   * - The check: what the budget heads get each month, against the expected
   *   income.
   *
   * A draft that is live compares with the budget as it was before the
   * draft.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the draft, as hex.
   * @param against - The ID of another draft to compare with (12a), or null.
   * @param today - The date of today.
   * @returns The draft, its groups and budget heads, and the check.
   * @throws Error if the draft is not there.
   * @throws Malformed if a field has an incorrect type.
   */
  async draft(
    hex: string,
    id: string,
    against: string | null = null,
    today = localDay()
  ): Promise<DraftView> {
    const ws = await this.open(hex);
    const all = this.modelsIn(ws);
    const d = ws.entity('draft', wire.fromHex(id));
    if (!d || d.deleted) throw new Error('That draft is not here any more');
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
    /**
     * Calculate what a budget head gets each month with a plan.
     *
     * @param h - The fields of the budget head.
     * @param p - The plan.
     * @param hid - The ID of the budget head, as hex.
     * @returns The amount for each month, in the currency of the budget head.
     * @throws Malformed if a field has an incorrect type.
     */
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
    /**
     * Change an amount of a budget head into the main currency.
     *
     * @param h - The fields of the budget head.
     * @param p - The plan.
     * @param n - The amount.
     * @returns The amount in the main currency.
     */
    const asMain = (h: wire.Fields, p: wire.Fields, n: number) =>
      h.currency === main ? n : headInMain({...h, ...p}, n);
    const total = {live: 0, draft: 0};
    let changes = 0;
    /**
     * Get a plan as the screen reads it, with the shares as hex.
     *
     * @param p - The plan.
     * @returns The plan.
     */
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
              return null; // The budget head stopped already.
            // The budget head is added for a later month.
            if (monthStart(readers.str(h.from), day) > month) return null;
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
            const stop = stopOf(own); // This is version 21.
            const wasStop = stopOf(theirs?.get(hid) ?? {});
            const changed = headChanged(was, headDraft, own, wasStop);
            if (changed) changes++;
            /**
             * Calculate what a budget head gets each month.
             *
             * @param p - The plan.
             * @param s - The stop, or null.
             * @returns The amount, or 0 if the budget head stops or pauses.
             */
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
    // Add your share of each household, as given this month. It is the same
    // in the two totals, because the draft does not plan the budget heads of
    // Home.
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
      // Its day does not start a month now, because the day changed (6b,
      // PR 4). The draft moves before it is made live.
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

  /**
   * Start a new draft for a month that did not start yet (13a).
   *
   * The draft is a copy of the live budget for that month. It holds only
   * what it changes.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param month - The month of the draft.
   * @param reason - The reason for the draft.
   * @param today - The date of today.
   * @returns The ID of the new draft, as hex.
   * @throws Error if the month already started.
   */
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

  /**
   * Change the reason, the month, the expected income or the ratio of Home of
   * a draft.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the draft, as hex.
   * @param x - The changes. An expected income of 0 keeps the live value. A
   *   ratio of [] keeps the live ratio. The ratio is [{member, part}].
   * @param today - The date of today.
   * @throws Error if the draft is not there or is live, or if the month
   *   already started.
   */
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
    if (!d || d.live) throw new Error('You cannot change that draft now');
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

  /**
   * Set what a draft plans for a budget head.
   *
   * Each value replaces the value that is there. To go back to the live plan,
   * give the live values, with no note and no answer.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param draft - The ID of the draft, as hex.
   * @param head - The ID of the budget head, as hex.
   * @param headPlan - The plan: {amount?, every?, target?, by?, shares?,
   *   amount_main?, note?, answer?}.
   * @throws Error if the draft is not there or is live.
   */
  async planHead(
    hex: string,
    draft: string,
    head: string,
    headPlan: wire.Fields
  ): Promise<void> {
    const ws = await this.open(hex);
    const d = ws.entity('draft', wire.fromHex(draft))?.fields;
    if (!d || d.live) throw new Error('You cannot change that draft now');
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

  /**
   * Split a budget head in a draft (6a, 2a in PR 2).
   *
   * The engine adds the new budget heads now, in the group and the currency
   * of the budget head. Each new budget head has its amount for each month,
   * from the month of the draft (17a). The stop of the budget head gives each
   * new budget head its part of the remaining money. The parts are of SHARES.
   * If there is one part, all the money goes to it.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param draft - The ID of the draft, as hex.
   * @param head - The ID of the budget head, as hex.
   * @param parts - The new budget heads: name, amount and part.
   * @returns The IDs of the new budget heads, as hex.
   * @throws Error if the draft or the budget head is not there, or if the
   *   draft is live. Also if the parts do not add up to `SHARES`.
   * @throws Malformed if a field has an incorrect type.
   */
  async splitHead(
    hex: string,
    draft: string,
    head: string,
    parts: Array<{name: string; amount: number; part: number}>
  ): Promise<string[]> {
    const ws = await this.open(hex);
    const d = ws.entity('draft', wire.fromHex(draft))?.fields;
    const h = ws.entity('head', wire.fromHex(head))?.fields;
    if (!d || d.live || !h) throw new Error('You cannot change that draft now');
    if (!parts.length || parts.reduce((t, x) => t + x.part, 0) !== SHARES)
      throw new Error('The parts need to add up to 100%');
    const base =
      (readers.opt(readers.num)(h.amount) ||
        readers.opt(readers.num)(h.target)) ??
      0; // A target that was monthly keeps amount 0 (review A.7).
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
    }); // If all goes to one, the others get none.
    return ids;
  }

  /**
   * Find the month when the current pause of a budget head started.
   *
   * The budget models before `month` give the pause.
   *
   * @param models - The budget models.
   * @param hid - The ID of the budget head, as hex.
   * @param month - The month.
   * @param day - The month's day.
   * @returns The name of the month, or null if the budget head is not paused
   *   then.
   */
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

  /**
   * Set a budget head in a draft back to the live plan.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param draft - The ID of the draft, as hex.
   * @param head - The ID of the budget head, as hex.
   * @throws Error if the draft is live.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * Bring a draft up to date after another draft is made live for its month
   * (13a).
   *
   * The draft is then planned from that other draft. It keeps its own
   * changes.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the draft, as hex.
   */
  async bringUpToDate(hex: string, id: string): Promise<void> {
    const ws = await this.open(hex);
    const d = ws.entity('draft', wire.fromHex(id))?.fields;
    const m = d && this.behind(this.modelsIn(ws), d);
    if (m)
      await this.write(hex, 'draft', wire.fromHex(id), 'update', {
        base: wire.fromHex(m.id),
      });
  }

  /**
   * Delete a draft that is not live yet, and its budget heads (3a).
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the draft, as hex.
   * @throws Error if the draft is not there or is live.
   * @throws Malformed if a field has an incorrect type.
   */
  async deleteDraft(hex: string, id: string): Promise<void> {
    const ws = await this.open(hex);
    const d = ws.entity('draft', wire.fromHex(id))?.fields;
    if (!d || d.live) throw new Error('A draft made live stays');
    for (const e of ws.entities('draft_head'))
      if (wire.hex(readers.bytes(e.fields.draft)) === id)
        await this.write(hex, 'draft_head', e.id, 'delete', {}, false);
    await this.write(hex, 'draft', wire.fromHex(id), 'delete', {});
  }

  /**
   * Make a draft live (2b, 13a).
   *
   * An earner does this online, for a month that did not start yet. The
   * draft must be planned from the live budget of now. The engine saves all
   * the budget from the month of the draft as a budget model. The months
   * before keep their budget models.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the draft, as hex.
   * @param today - The date of today.
   * @throws ApiError if the device is offline.
   * @throws Error if the draft is already live, is behind, has a month that
   *   started or moved, or changes nothing. Also if a stop is not possible.
   * @throws Malformed if a field has an incorrect type.
   */
  async makeLive(hex: string, id: string, today = localDay()): Promise<void> {
    this.needOnline();
    const v = await this.draft(hex, id, null, today);
    if (v.live) throw new Error('It is live already');
    if (v.behind)
      throw new Error(
        `${v.behind.reason} became live after this draft started. Bring this draft up to date first.`
      );
    if (v.started)
      throw new Error(
        'Its month has already started. Move this draft to a later month.'
      );
    if (v.moved)
      throw new Error(
        "The month's day changed after this draft started. Move it first."
      );
    const ws = await this.open(hex);
    const fields = this.modelFields(v, this.draftHeads(ws, id), true);
    if (!readers.listOf(fields.changed, readers.str).length)
      throw new Error('This draft does not change anything yet');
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

  /**
   * Make the fields of a budget model from the view of a draft (`draft()`).
   *
   * @param v - The view of the draft.
   * @param mine - The plan of each budget head in the draft.
   * @param strict - True to refuse a draft that cannot be made live.
   * @returns `from`, `reason`, `heads` and `changed`. Also the expected
   *   income and the ratio of Home, if the draft changes them.
   * @throws Error if `strict` is true and a stop is not possible.
   * @throws Malformed if a field has an incorrect type.
   */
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
        // A close needs the budget head at zero now (8b, 5 in PR 2). A budget
        // head that another stop gives money to must continue.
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
              `${x.name ?? 'A head'} that ${h.name} goes into also stops. Pick another.`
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

  // --- analytics (step 6, part 1) --------------------------------------------

  /**
   * Get the wide view, over and under, and trends, for a range of budget
   * months (round 2: 2b, 7a).
   *
   * Each budget head has its months as the Budget calculates them, by group.
   * The months are in its own currency and in the main currency (7a, 5a in
   * PR 1). A budget head shows only for the months when it was there (6a,
   * PR 1). The engine does not keep this data in the database.
   *
   * The engine keeps the result for each range until a change occurs, as it
   * does for `budget()`. The pivot and the exports ask for it again (review
   * C.4.3).
   *
   * @param hex - The ID of the workspace, as hex.
   * @param range - The range of months, or null for the default range.
   * @param today - The date of today.
   * @returns The analytics.
   */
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

  /**
   * Calculate the analytics for `analytics()`, which keeps the result.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param range - The range of months, or null for the default range.
   * @param today - The date of today.
   * @returns The months, the main currency, the groups, the budget heads
   *   with their cells, and the currencies.
   * @throws Malformed if a field has an incorrect type.
   */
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
        /**
         * Change an amount of the budget head into the main currency.
         *
         * @param n - The amount.
         * @returns The amount in the main currency, or null if there is no
         *   rate.
         */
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
            // Its share tells what it is in the main currency (answer 19b).
            // The money that you handed over goes at that rate.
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
                : null, // This is for the remaining money, in a pivot.
        };
      })
      .filter(h => h !== null);
    const shown = new Set(heads.map(h => h.id));
    // Do not show the months before the first month that any budget head
    // had. The range starts at the first month that has data.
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

  /**
   * Make a function that tells which budget head an entry counts in.
   *
   * An entry on a budget head counts in that budget head. From the month of
   * a stop, it counts in the budget head that took over. The function goes
   * along a chain of stops (A into B, then B into C). This is the only place
   * that calculates it (review A.5, A.11).
   *
   * @param ws - The workspace.
   * @param b - The budget.
   * @param day - The month's day.
   * @returns A function of the ID of a budget head and a date. It gives the
   *   ID of the budget head that the entry counts in.
   */
  private countsIn(
    ws: Workspace,
    b: Budget,
    day: Day
  ): (hid: string, date: string) => string {
    /**
     * Get the first month of a budget head.
     *
     * @param hid - The ID of the budget head, as hex.
     * @returns The start of the first month.
     * @throws Malformed if a field has an incorrect type.
     */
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
        // A cycle cannot occur, but do not trust that.
        const t = takers.get(hid);
        if (!t || flowMonth(date, t.first, day) < t.at) return hid;
        hid = t.to;
      }
      return hid;
    };
  }

  /**
   * Calculate the spends of each budget head, less the refunds, by month, in
   * the main currency.
   *
   * Each entry gives its own amount in the main currency (7a). If an entry
   * has no such amount, it counts as missing. Entries after a budget head
   * stopped count in the budget head that took over (3a, PR 2).
   *
   * @param ws - The workspace.
   * @param b - The budget.
   * @param main - The main currency, or null.
   * @param day - The month's day.
   * @returns For each `head|month`, the amount and the number of missing
   *   amounts.
   * @throws Malformed if a field has an incorrect type.
   */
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
    // All are in the main currency, thus there is nothing to calculate.
    if (!b.heads.some(h => h.currency !== main)) return out;
    for (const e of ws.liveEntries()) {
      if (!['spend', 'refund', 'emi'].includes(e.type)) continue;
      for (const [hb, n] of headEffects(e.type, e.fields)) {
        const h0 = wire.hex(hb);
        if (!heads.has(h0)) continue;
        const hid = countsIn(h0, readers.str(e.fields.date));
        const h = heads.get(hid);
        // Do this check before all lookups (review C.4.3).
        if (!h || h.currency === main) continue;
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

  /**
   * Show the month of a budget head, from a cell of the wide view (17a).
   *
   * @param hex - The ID of the workspace, as hex.
   * @param headId - The ID of the budget head, as hex.
   * @param name - The name of the month.
   * @param today - The date of today.
   * @returns The numbers of the month and the entries that count in it.
   * @throws Error if the month is not there.
   * @throws Malformed if a field has an incorrect type.
   */
  async headMonth(
    hex: string,
    headId: string,
    name: string,
    today = localDay()
  ): Promise<HeadMonthView> {
    const ws = await this.open(hex);
    const b = await this.budget(hex, today);
    const h = b.heads.find(x => x.id === headId);
    const m = h?.months.find(x => x.name === name);
    if (!h || !m) throw new Error('That month is not there any more');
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

  // --- tags, pivots and saved views (step 6, part 2, version 24) -------------

  /**
   * List all the tags in use (9b).
   *
   * Each tag has the number of live entries that have it. The most used tag
   * is first.
   *
   * @param hex - The ID of the workspace, as hex.
   * @returns The tags, each with its count.
   * @throws Malformed if a field has an incorrect type.
   */
  async tags(hex: string): Promise<TagCount[]> {
    const ws = await this.open(hex);
    const out = new Map<string, number>();
    for (const e of ws.liveEntries())
      for (const t of readers.listOf(e.fields.tags ?? [], readers.str))
        out.set(t, (out.get(t) ?? 0) + 1);
    return [...out]
      .map(([tag, count]) => ({tag, count}))
      .toSorted((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  /**
   * Get the data for the page of a tag.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param tag - The tag.
   * @returns The tag, its entries with the newest first, and `mine`. `mine`
   *   is the number of these entries that you can change. A rename changes
   *   only those entries (9b).
   */
  async tagEntries(hex: string, tag: string): Promise<TagEntries> {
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

  /**
   * Tell if you can change the tags of an entry.
   *
   * You can if your role can change that type of entry and its accounts are
   * open.
   *
   * @param ws - The workspace.
   * @param e - The entry.
   * @returns True if you can change the tags.
   */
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

  /**
   * Rename a tag, or remove it, on each entry that you can change.
   *
   * If the new tag is already on an entry, the two tags merge. The other
   * entries keep the tag (9b). The changes go together, as a budget head that
   * the user gives to imported spends does.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param from - The tag to change.
   * @param to - The new tag, or null to remove the tag.
   * @returns `changed`, the number of entries that changed. Also `left`, the
   *   number of entries that keep the tag.
   * @throws ApiError if the device is offline.
   * @throws The error of the sync, if it is not an `offline` ApiError.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * Add the amount in the main currency to a spend or a refund (version 24,
   * 15b).
   *
   * If the account of the entry is not in the main currency, but its budget
   * head is, the entry tells its amount in the main currency. That amount is
   * its amount for the budget head. An entry from an account in the main
   * currency has no such amount.
   *
   * @param ws - The workspace.
   * @param type - The type of the entry.
   * @param fields - The fields that change.
   * @param was - The fields before the change, or null for a new entry.
   * @returns The fields, with `amount_main` if it applies. If the account is
   *   in the main currency and the entry had `amount_main`, the result sets
   *   it to 0.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * Make a pivot (6a).
   *
   * A pivot has rows, columns and a figure, for a range of budget months.
   * It has the same filters as the Log. The amounts are by currency or in the
   * main currency (7a).
   *
   * The figures "spent", "how many", "came in" and "moved" count entries. The
   * figures "got", "left" and "over or under" come from the months of a
   * budget head, as the Budget calculates them. Thus only rows by group or by
   * budget head have them (7b). Also, only the group and the budget head
   * filters apply to them.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param q - The query: rows, cols, fig, in, range and the filters.
   * @param today - The date of today.
   * @returns The tables, the range, the currencies, the count of missing
   *   amounts and the options for the filters.
   * @throws Malformed if a field has an incorrect type.
   */
  async pivot(
    hex: string,
    q: Record<string, string | undefined>,
    today = localDay()
  ): Promise<PivotView> {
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
    /**
     * Get the group of a budget head.
     *
     * @param h - The ID of the budget head, as hex.
     * @returns The ID of the group, or an empty string.
     * @throws Malformed if a field has an incorrect type.
     */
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
    // Find the owner of each account one time only (review C.4.3).
    const owners = new Map<string, string>();
    const facts: Fact[] = [];
    // These are the currencies that the pivot counts, before it adds them up
    // in the main currency.
    const seen = new Set<string>();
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
        // Count as the Budget does (review A.5). An entry with an early date
        // counts in the first month of its budget head. An entry on a stopped
        // budget head counts in the budget head that took over.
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
        /**
         * Get the owner of an account, from `owners` if it is there.
         *
         * @param a - The ID of the account, as hex.
         * @returns The ID of the owner as hex, or `home`.
         */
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
    /**
     * Get the label of a row.
     *
     * @param k - The key of the row.
     * @returns The label.
     * @throws Malformed if a field has an incorrect type.
     */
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
    /**
     * Get the position of a row in the sequence of groups or budget heads.
     *
     * @param k - The key of the row.
     * @returns The position. An empty key goes last. A key that is not in
     *   the sequence gives -1.
     */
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

  /**
   * List the saved views that you can see (8, 18b).
   *
   * These are your saved views, and the saved views that are shared with all
   * persons, with your role or with you.
   *
   * @param hex - The ID of the workspace, as hex.
   * @returns The saved views. `may` is true if you can change or delete the
   *   saved view. Its maker can, and for a shared saved view, each earner can.
   *   `copy` is true if you can keep saved views of your own.
   */
  async views(hex: string): Promise<SavedView[]> {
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
            // Show a custom role by its name (review C.1.22).
            .map(r => this.roleName(ws, r)),
        };
      })
      .filter(v => v !== null)
      .toSorted(
        (a, b) =>
          Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name)
      );
  }

  /**
   * Save a new saved view, or a changed one.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the saved view as hex, or null for a new one.
   * @param v - The saved view. `who` tells who sees it: `me`, `all`, `roles`
   *   (the IDs of the roles) or `members` (the IDs of the users, as hex).
   * @returns The ID of the saved view, as hex.
   * @throws ApiError if the device is offline.
   */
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
        : []; // A member who left goes out of the list (review A.27).
    // If all of them left, only the maker sees the saved view.
    if (v.who === 'members' && !members.length) fields.who = 'me';
    // A field stays after it is set one time.
    if (roles.length || was?.roles) fields.roles = roles;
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

  /**
   * Delete a saved view.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the saved view, as hex.
   * @throws ApiError if the device is offline.
   */
  deleteView(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'view', wire.fromHex(id), 'delete', {});
  }

  // --- the SQL console (step 6, part 4, version 26) --------------------------

  /**
   * Make a read-only copy of the data that you can see, for the SQL console.
   *
   * The copy has the tables of the database export (14a, 1a, 9b). The engine
   * gives it to the web worker of the console as bytes. The copy is only in
   * the memory of that web worker (8a). Each person who sees a saved query
   * gets a copy to run the query on (19a).
   *
   * @param hex - The ID of the workspace, as hex.
   * @param today - The date of today.
   * @returns The bytes, the time of the copy, the tables, the snippets, and
   *   true if the user can use the console.
   */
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

  /**
   * Get only the snippets, after a save of a snippet.
   *
   * This does not make all the copy again (review C.4.9).
   *
   * @param hex - The ID of the workspace, as hex.
   * @returns The snippets.
   */
  async snippets(hex: string): Promise<Snippet[]> {
    return this.snippetsOf(await this.open(hex));
  }

  /**
   * Get the snippets of a workspace, in the sequence of their names.
   *
   * @param ws - The workspace.
   * @returns The snippets.
   */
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

  /**
   * Save a new snippet, or a changed one (12).
   *
   * Each member who has the console can do this.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the snippet as hex, or null for a new one.
   * @param name - The name of the snippet.
   * @param sql - The SQL of the snippet.
   * @returns The ID of the snippet, as hex.
   * @throws ApiError if the device is offline.
   * @throws Refused if another snippet has that name.
   */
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
        'There is already a snippet with that name.',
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

  /**
   * Delete a snippet.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param id - The ID of the snippet, as hex.
   * @throws ApiError if the device is offline.
   */
  deleteSnippet(hex: string, id: string): Promise<void> {
    this.needOnline();
    return this.write(hex, 'snippet', wire.fromHex(id), 'delete', {});
  }

  // --- exports (step 6, part 3, version 25) ----------------------------------
  // This device makes an export from the data that you can see (10a, 11a).
  // Only the record that an export was made goes to the server.

  /**
   * Make the plain tables of a CSV export, a database copy and the console
   * (1a, 3a).
   *
   * The tables hold names, not IDs. An ID column is last. Each amount is in
   * minor units, with its currency (part 4, 1a). CSV changes the amounts into
   * decimals.
   *
   * @param hex - The ID of the workspace, as hex.
   * @param today - The date of today.
   * @returns The tables, and the template of the import.
   * @throws Malformed if a field has an incorrect type.
   */
  private async exportTables(
    hex: string,
    today: string
  ): Promise<{tables: Table[]; template: Table}> {
    const ws = await this.open(hex);
    const ctx = ws.context();
    const members = await this.members(hex);
    /**
     * Get the name of a member.
     *
     * @param u - The ID of the user as hex, or null.
     * @returns The name, "A member" if there is no name, or an empty string
     *   for null.
     * @throws Malformed if a field has an incorrect type.
     */
    const nameOf = (u: string | null) =>
      u
        ? (readers.opt(readers.str)(members.find(m => m.userId === u)?.name) ??
          readers.opt(readers.str)(
            ws.entity('profile', wire.fromHex(u))?.fields.name
          ) ??
          'A member')
        : '';
    /**
     * Get the name, the currency and the minor units of an account.
     *
     * @param id - The ID of the account.
     * @returns The data of the account, empty data if the account is not
     *   there, or null if there is no ID.
     * @throws Malformed if a field has an incorrect type.
     */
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
    // The keys are the columns of the schema (review C.3.1).
    type Row = Record<string, ExportCell>;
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
    // The budget has no main currency of its own.
    const main = readers.opt(readers.str)(ws.record()?.currency);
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
      // Make the template of Import (3b). Each amount has the sign that the
      // account gave it. A transfer has two rows.
      /**
       * Add a row to the template of the import.
       *
       * @param a - The account.
       * @param n - The amount, with its sign.
       * @returns The new length of the template.
       * @throws Malformed if a field has an incorrect type.
       */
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
    ); // Ten years, the maximum that a range holds.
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
    /**
     * Add the currencies of the rows of a table to `used`.
     *
     * @param table - The name of the table.
     * @param rows - The rows.
     */
    const take = (table: string, rows: Row[]) => {
      // Use each currency column: `currency`, or a name that ends in
      // `_currency`.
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
        tableOf('changes', changes), // This is 9b.
      ],
      template: {
        name: 'import',
        columns: ['date', 'amount', 'note', 'kind', 'head', 'account', 'tags'],
        rows: template,
      },
    };
  }

  /**
   * Make the JSON export: each record as you can see it, and its history (4b).
   *
   * The views of other members that the app does not show to you are not in
   * the records, and they are not in the history.
   *
   * @param hex - The workspace ID, as hex.
   * @param today - The day of the export.
   * @returns The export, as an object that JSON can hold.
   * @throws Malformed if a field has an incorrect type.
   */
  private async exportJson(hex: string, today: string) {
    const ws = await this.open(hex);
    const seen = new Set((await this.views(hex)).map(v => readers.str(v.id)));
    /**
     * Tell if a record is a view that the app does not show to you.
     *
     * @param type - The type of the record.
     * @param id - The ID of the record.
     * @returns `true` if the record is a view that you cannot see.
     */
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

  /**
   * Make an export of the full workspace: CSV in a zip, JSON or a copy of the
   * database.
   *
   * The app records the export in the workspace (5a) and in your list (5c),
   * where your role lets you. If it cannot record the export, it makes the
   * file all the same.
   *
   * @param hex - The workspace ID, as hex.
   * @param kind - The format: "csv", "json" or "db".
   * @param today - The day of the export.
   * @returns The file: its name, its type and its bytes.
   * @throws Malformed if a field has an incorrect type.
   */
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
    // If the server does not accept the record, you still get the file.
    await this.recordExport(ws, kind, today).catch(() => {});
    return out;
  }

  /**
   * Make a database file of the plain tables in memory (1a).
   *
   * The copy for the SQL console of part 4 also uses this function.
   *
   * @param tables - The tables.
   * @returns The database file, as bytes.
   */
  private tablesFile(tables: Table[]): Uint8Array {
    return this.storage.fileOf(db => {
      // Use one transaction. Prepare one `insert` for each table, not one for
      // each row (review C.4.9).
      db.exec('begin');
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

  /**
   * Record an export in the workspace and in your list of exports.
   *
   * The record goes in the workspace only if your role lets you make it.
   * Your list is in your personal workspace. If you do not have a personal
   * workspace, the list does not get the record.
   *
   * @param ws - The workspace.
   * @param kind - The format of the export.
   * @param today - The day of the export.
   */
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
    // The app reads only the last export of each workspace. Thus a new export
    // replaces the export before it, and the list stays small (review C.4.13).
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

  /**
   * Make a CSV file of what a view shows (9a).
   *
   * The screens give the table, and this function gives the name of the file.
   * It does not record an export, because a view is not a backup (6a).
   *
   * @param name - The name to put in the name of the file.
   * @param t - The table: its `columns` and its `rows`.
   * @param today - The day of the export.
   * @returns The file: its name, its type and its bytes.
   */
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

  /**
   * Get the export status of a workspace, for Backups and for the reminder.
   *
   * The status has these items:
   * - The last export of this workspace, and the member who made it.
   * - Your last export of this workspace.
   * - Your snooze, or "off".
   * - The on and off setting of the reminder.
   * - The settings of automatic exports: the settings of the workspace and
   *   your settings (11 for the two).
   *
   * @param hex - The workspace ID, as hex.
   * @param today - The day to use as today.
   * @returns The status.
   * @throws Malformed if a column or a field has an incorrect type.
   */
  async exportStatus(hex: string, today = localDay()): Promise<ExportStatus> {
    const ws = await this.open(hex);
    const xs = ws
      .entities('export')
      .map(x => x.fields)
      .toSorted((a, c) => readers.str(a.day).localeCompare(readers.str(c.day)));
    const last = xs.at(-1);
    const ps = this.personalHex();
    const p = ps ? (await this.open(ps)).record() : undefined;
    /**
     * Find the items of a list in your personal workspace that are for this
     * workspace.
     *
     * @param list - The list, or undefined if there is no list.
     * @returns The items for this workspace.
     */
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
      // This is for the sticker. If stickers are off, the app does not do the
      // remaining calculation (review C.1.22).
      backedUp: (await this.stickersOn()) && exportedSince(ws, start, today),
      // The reminder for this month came, if all these conditions apply:
      // - The app sends the reminder for this workspace.
      // - The workspace was there on the first day of the month.
      // - The export is not done.
      // - No snooze continues after now.
      // This is the same test that the reminder uses, so the two agree
      // (review C.2.7).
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

  /**
   * Tell if the app sends you the export reminder of the month for this
   * workspace.
   *
   * The app sends it if all these conditions apply:
   * - The workspace has data for a backup.
   * - You are an earner in the workspace, or the workspace is yours.
   * - The reminder is not off (12a, 8a).
   *
   * The "due" of Backups and the reminders use this test (review C.2.7).
   *
   * @param ws - The workspace.
   * @param off - `true` if you set the reminder off.
   * @returns `true` if the app sends you the reminder.
   */
  private exportReminded(ws: Workspace, off: boolean): boolean {
    if (
      off ||
      (ws.state.kind === 'household' && !rules.isEarner(ws.state, this.userHex))
    )
      return false;
    return ws.entities('account').length > 0 || ws.entities('head').length > 0;
  }

  /**
   * Snooze the reminder of this workspace until a time, or set it off or on.
   *
   * The setting is yours, and it applies on all your devices (7a).
   *
   * @param hex - The workspace ID, as hex.
   * @param v - A time in milliseconds to snooze until, "off" to set the
   *   reminder off, or null to set it on again.
   * @throws ApiError if you are offline.
   * @throws Error if you do not have a personal workspace.
   */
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

  /**
   * Keep the settings of automatic exports, for a subsequent version (13b).
   *
   * These are the settings of the workspace (for earners), or your settings
   * for the workspace.
   *
   * @param hex - The workspace ID, as hex.
   * @param v - How frequently to export, and where to put the export.
   * @param mine - `true` for your settings, `false` for the settings of the
   *   workspace.
   * @throws ApiError if you are offline.
   * @throws Error if `mine` is `true` and you do not have a personal workspace.
   */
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

  // --- The projection and what-if (step 5, part 3, version 22) ---------------

  /**
   * Calculate the projection for the next 12 months (14a).
   *
   * With a draft, it starts at the month of the draft, and it shows live next
   * to the draft. Without a draft, it starts at this month, and it shows only
   * live (1a, PR 3).
   *
   * Monthly heads spend what they get. Long-term heads keep it.
   * For each month, the projection gives these items:
   * - The expected income, what the heads get, and what remains.
   * - The balance of each head at the end of the month.
   * For each target, it gives the month in which the head gets to the target.
   * It looks for this month up to ten years forward.
   *
   * @param hex - The workspace ID, as hex.
   * @param draft - The draft ID, as hex, or null for live only.
   * @param today - The day to use as today.
   * @returns The months, the heads and the targets, for live and the draft.
   * @throws Malformed if a field has an incorrect type.
   */
  async projection(
    hex: string,
    draft: string | null = null,
    today = localDay()
  ): Promise<ProjectionView> {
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
    /**
     * Calculate the rows, the balances and the targets for one list of models.
     *
     * @param models - The models of live, or the models with the draft.
     * @returns The rows, the balances and the targets.
     */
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

  /**
   * Get the scenarios of what-if (15a), and "Now" (5a, PR 3).
   *
   * "Now" has the expected income this month. It also has what each head and
   * each group gets this month, in the main currency (8a).
   * For each scenario, the app calculates the amount of each place from the
   * income of the scenario. It also calculates what remains.
   *
   * @param hex - The workspace ID, as hex.
   * @param today - The day to use as today.
   * @returns The scenarios, "Now", and the heads, groups and accounts that a
   *   place can use.
   * @throws Malformed if a field has an incorrect type.
   */
  async scenarios(hex: string, today = localDay()): Promise<ScenariosView> {
    const ws = await this.open(hex);
    const b = await this.budget(hex, today);
    const w = this.wsFields(ws);
    const main = readers.opt(readers.str)(w.currency) ?? null;
    const now = this.nowPlaces(ws, b, main);
    /**
     * Find the name of a head, a group or an account.
     *
     * @param k - The type of the record.
     * @param id - The ID of the record, as hex.
     * @returns The name, or null if the record has no name.
     * @throws Malformed if a field has an incorrect type.
     */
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

  /**
   * Get this month as it is: the expected income, and what each head and each
   * group gets in the main currency.
   *
   * @param ws - The workspace.
   * @param b - The budget.
   * @param main - The main currency, or null if there is none.
   * @returns The income, and the sums for each head and for each group.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * Make a new scenario (5a, PR 3): a copy of "Now", with a place for each
   * group.
   *
   * A workspace can have a maximum of three scenarios (15a).
   *
   * @param hex - The workspace ID, as hex.
   * @param today - The day to use as today.
   * @returns The ID of the new scenario, as hex.
   * @throws Error if the workspace has three scenarios.
   * @throws Malformed if a field has an incorrect type.
   */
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

  /**
   * Keep the changes to a scenario.
   *
   * @param hex - The workspace ID, as hex.
   * @param id - The scenario ID, as hex.
   * @param x - The name, the income and the places of the scenario. Each place
   *   is `{kind: "head" | "group" | "account", id, amount? | part? | rest?}`.
   */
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

  /**
   * Remove a scenario.
   *
   * @param hex - The workspace ID, as hex.
   * @param id - The scenario ID, as hex.
   */
  async deleteScenario(hex: string, id: string): Promise<void> {
    await this.write(hex, 'scenario', wire.fromHex(id), 'delete', {});
  }

  /**
   * Make a draft from a scenario for "Make a draft from this" (15a, 7a, PR 3).
   *
   * The draft is for the next month, and it has the name of the scenario.
   * The amount of a group goes to its heads in proportion to what they get
   * now.
   * An account is not a budget head. What a target keeps is not an `amount`.
   * Thus the draft does not get these two types of place. The function gives
   * them in `skipped`, for the screen to tell.
   * The expected income of the scenario becomes the expected income of the
   * draft.
   *
   * @param hex - The workspace ID, as hex.
   * @param id - The scenario ID, as hex.
   * @param today - The day to use as today.
   * @returns The draft ID, as hex, and the names of the places that the draft
   *   does not get.
   * @throws Error if the scenario is not there, or if the month's day is not
   *   set.
   * @throws Malformed if a field has an incorrect type.
   */
  async draftFromScenario(
    hex: string,
    id: string,
    today = localDay()
  ): Promise<{draft: string; skipped: string[]}> {
    const ws = await this.open(hex);
    const s = ws.entity('scenario', wire.fromHex(id))?.fields;
    if (!s) throw new Error('That scenario is not here any more');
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
      /**
       * Get what a head gets now.
       *
       * @param h - The head.
       * @returns What the head gets now, or 0.
       */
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

  // The kept budgets, one for each workspace (see `budget`).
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
  >(); // The last range that a caller asked for, one for each workspace.
  /**
   * Get the budget of a workspace.
   *
   * The budget has these items:
   * - The groups with their heads, the oldest first. Each head has its months
   *   (months.ts) and what it has, in the units of its currency.
   * - The sums of the books for each currency: what the accounts hold, the
   *   heads, and what remains. Each loan counts from the day that it was
   *   added (1a).
   * - The targets that wait for an answer: the oldest month first, then in
   *   the order of the Budget.
   *
   * The app keeps the budget until the records or the outbox of an open
   * workspace change. Thus the screen, its question and its stickers share
   * one budget (review C.4.2). Callers in the page get copies, by message.
   *
   * @param hex - The workspace ID, as hex.
   * @param today - The day to use as today.
   * @returns The budget.
   */
  async budget(hex: string, today = localDay()): Promise<Budget> {
    await this.open(hex);
    const key = `${today}|${[...this.workspaces].map(([h, w]) => `${h}:${w.version}:${w.appliedSeq}`).join(',')}`;
    const kept = this.budgets.get(hex);
    if (kept?.key === key) return kept.value;
    const value = this.workBudget(hex, today);
    this.budgets.set(hex, {key, value});
    value.catch(() => this.budgets.delete(hex));
    return value;
  }

  /**
   * Calculate the months of each budget head, with the models applied
   * (version 21).
   *
   * A head that stopped ends before its stop month. What it had then goes to
   * the heads that took its place, by their parts (1a, 2a in PR 2). Its
   * subsequent entries count in the first of these heads (3a). The subsequent
   * entries of a closed head stay there until a user picks a head for them.
   * If a head is not at zero when its close month has started, the close does
   * not occur (5). The head continues.
   *
   * @param ws - The workspace.
   * @param today - The day to use as today.
   * @param ahead - `true` to include the months after this month.
   * @param models - The models to apply.
   * @param until - The last month to include, if there is one.
   * @returns For each head ID: its fields, its months and its stop.
   * @throws Malformed if a field has an incorrect type.
   */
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
    // What a head gets from a stopped head: the carry, and the entries that
    // count in this head.
    const extra = new Map<string, Flow[]>();
    /**
     * Add a flow to the extra flows of a head.
     *
     * @param hid - The head ID, as hex.
     * @param flow - The flow.
     * @returns The map of extra flows.
     */
    const add = (hid: string, flow: Flow) =>
      extra.set(hid, [...(extra.get(hid) ?? []), flow]);
    const out = new Map<
      string,
      {fields: wire.Fields; months: Month[]; stop: HeadStop | null}
    >();
    /**
     * Calculate the months of one head from its flows and its extra flows.
     *
     * @param hid - The head ID, as hex.
     * @param h - The fields of the head.
     * @param stopAt - The stop month, if the head stops.
     * @returns The months of the head.
     */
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
        // The head is not at zero on the first day of its month, so it stays
        // open.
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
      ); // This uses the largest remainder: never a −1 (review A.6).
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
      ]; // What came in to this head also continues, for chains (review A.11).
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

  /**
   * Calculate the budget of a workspace. The `budget` method keeps the result.
   *
   * @param hex - The workspace ID, as hex.
   * @param today - The day to use as today.
   * @returns The budget.
   * @throws Malformed if a field has an incorrect type.
   */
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
    /**
     * Find the name of a head.
     *
     * @param h - The head ID, as hex.
     * @returns The name, or null if the head has no name.
     * @throws Malformed if a field has an incorrect type.
     */
    const nameOf = (h: string) =>
      readers.opt(readers.str)(
        ws.entity('head', wire.fromHex(h))?.fields.name
      ) ?? null;
    const heads = ws.entities('head').map(({id, fields: own}) => {
      const hid = wire.hex(id);
      const {fields, months, stop} = all.get(hid)!;
      const now = months.findLast(m => m.start <= today) ?? months[0] ?? null;
      // Where a stopped head went, and what came in to this head from the heads
      // that stopped into it (version 21).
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
      // The head as the model of this month plans it, and the last model from
      // this month forward that changes it ("From January", 10a).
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
      // The code below sets this: the view of a Home head, and the holding of a
      // long-term head.
      const extra: HeadExtra = {};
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
    /**
     * Get the sums for a currency, and make them if they are not there.
     *
     * @param c - The currency.
     * @returns The sums for the currency.
     */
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
          continue; // This is gone, because its head counts it.
        moved.set(wire.hex(a), (moved.get(wire.hex(a)) ?? 0) + n);
      }
    }
    for (const {id, fields: a} of ws.entities('account')) {
      const loan = LOAN_TYPES.includes(readers.str(a.type));
      sum(readers.str(a.currency)).inAccounts +=
        (loan ? 0 : readers.num(a.opening)) + (moved.get(wire.hex(id)) ?? 0);
      if (loan) sum(readers.str(a.currency)).loans = true;
    }
    // The money of a stopped head moved on to other heads (1a, PR 2).
    for (const h of heads) if (!h.stopped) sum(h.currency).heads += h.balance;
    for (const x of Object.values(sums)) x.notYetGiven = x.inAccounts - x.heads;
    const groups = ws.entities('group').map(({id, fields}) =>
      merged(merged({id: wire.hex(id)}, fields), {
        name: readers.str(fields.name, 'name'),
        heads: heads.filter(h => h.group === wire.hex(id)),
      })
    );
    const order = groups.flatMap(g => g.heads);
    // The app does not ask again about a target that has an answer in a draft
    // for a subsequent month (1a). The month of the question gets nothing (1b).
    const waiting = order
      .flatMap((h, i) =>
        h.months
          .filter(m => m.ask && !((answered.get(h.id)?.month ?? '') > m.start))
          .map(m => ({head: h.id, i, ...m}))
      )
      .toSorted((a, b) => a.start.localeCompare(b.start) || a.i - b.i);
    // The heads of your last spends and refunds, the newest first. Entries that
    // the app did not send yet (no creator yet) are yours, and they are the
    // newest.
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
      ), // The share of your Home head counts as given (8a).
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
      // The budget models from this month forward, for "From January: Salary
      // hike" (10a). Also the drafts that are not live yet (11b).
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

  /**
   * Find where the money of each long-term head is (build.md, Long-term money,
   * version 10).
   *
   * For each head, the function finds these items:
   * - Its accounts, and what each account holds.
   * - Its gap.
   * - The amount to move this month.
   * - The accounts that "Record transfer" fills in (19a, 6a, 7b).
   * It sets these items on each head as `holding`.
   *
   * @param ws - The workspace.
   * @param heads - The heads. The function changes them.
   * @param start - The start of this month, or null if the month's day is not
   *   set.
   * @throws Malformed if a field has an incorrect type.
   */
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
    /**
     * Get the fields of an account.
     *
     * @param id - The account ID.
     * @returns The fields, or undefined if the account is not there.
     */
    const account = (id: Bytes) => ws.entity('account', id)?.fields;
    /**
     * Get the fields of a head.
     *
     * @param id - The head ID.
     * @returns The fields, or undefined if the head is not there.
     */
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
      /**
       * Get the name of an account.
       *
       * @param id - The account ID, as hex.
       * @returns The name.
       * @throws Malformed if a field has an incorrect type.
       */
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

  /**
   * Do the income check of your books (build.md, Income), after the expected
   * income is set.
   *
   * The check gives the numbers of this month. It also gives each month that
   * ended with a leftover above zero and no account for it yet, the oldest
   * first. The leftover is what came in minus what the budget heads got.
   *
   * For a household (answer 7c), the expected income is what the app expects
   * the members to hand over. What came in counts what they handed over, and
   * also the income of the household.
   *
   * @param ws - The workspace.
   * @param heads - The budget heads.
   * @param day - The month's day.
   * @param today - The day to use as today.
   * @param home - The income of the household, for a household.
   * @returns The check, or null if the expected income or the main currency is
   *   not set, or if there are no months.
   * @throws Malformed if a field has an incorrect type.
   */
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
    /**
     * Get an amount in the main currency.
     *
     * @param currency - The currency of the amount.
     * @param x - The fields that have the `amount` and the `amount_main`.
     * @returns The amount in the main currency.
     * @throws Malformed if a field has an incorrect type.
     */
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
      : null; // No months: the expected income starts after this clock's month.
  }

  /**
   * Get the view of your Home head (build.md, Your Home head).
   *
   * The view has the household of the Home head, and your part when each head
   * of the household follows its ratio. It also has the share of this month
   * for each head, and if you left the household.
   *
   * @param ws - The workspace.
   * @param h - The Home head: its ID and its household.
   * @param today - The day to use as today.
   * @returns The view of the Home head.
   * @throws Malformed if a field has an incorrect type.
   */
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
    // `left` tells when you left or when you were removed. Only you get this
    // from the server (answer 24). It is null while you are a member.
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
    // If there is no ratio, the first member has all of it. The first member
    // is not always you. This is how `partsFor()` writes the shares (review
    // C.2.11).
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

  /**
   * Get the interest of a received EMI, in the main currency (7a).
   *
   * @param ws - The workspace.
   * @param e - The fields of the EMI.
   * @param main - The main currency.
   * @returns The interest, in the main currency.
   * @throws Malformed if a field has an incorrect type.
   */
  private emiIncome(ws: Workspace, e: wire.Fields, main: string): number {
    return inMain(
      this.accountCurrency(ws, readers.bytes(e.account)),
      main,
      emiInterest(e),
      e.amount_main
    );
  }

  /**
   * Find what the members handed over to a household (build.md, Home's income
   * check).
   *
   * The sums are in the main currency of the household. A sum that a member
   * gave is positive. These items count:
   * - The transfers from an account that a member lets the household use.
   * - The spends and refunds of the household paid from such an account.
   * - The income of the household that is marked as the income of a member.
   * `kind` tells what each item was.
   *
   * @param ws - The workspace of the household.
   * @param main - The main currency, or null if there is none.
   * @returns For each item: its date, the member, the sum and the kind.
   * @throws Malformed if a field has an incorrect type.
   */
  private handedOver(
    ws: Workspace,
    main: string | null
  ): Array<{date: string; member: string; n: number; kind: string}> {
    const ctx = ws.context();
    // The currency of each account. The app finds each one only once.
    const currencies = new Map<string, string | null>();
    /**
     * Get the currency of an account, and keep it for the next time.
     *
     * @param a - The account ID.
     * @returns The currency, or null.
     */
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
          : undefined; // This also finds a deleted head.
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
        // A received EMI: its interest counts as income.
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

  /**
   * Do the check of a household (answers 7b, 7c, 7d and 12).
   *
   * The check has these items:
   * - The share of each member this month, what each member handed over,
   *   what is carried, and what remains to hand over.
   * - The numbers that the income check of the household uses.
   * - The question about the ratio, when the members changed.
   *
   * @param ws - The workspace of the household.
   * @param today - The day to use as today.
   * @returns The month, the question about the ratio, and the numbers for the
   *   income check.
   */
  private homeCheck(ws: Workspace, today: string) {
    const {shares, day, main, members} = this.homeShares(ws, today);
    const handed = this.handedOver(ws, main);
    const h = handing(shares, handed, members, day, today);
    /**
     * Find the name of a member.
     *
     * @param u - The user ID, as hex.
     * @returns The name, or null if the member has no name.
     * @throws Malformed if a field has an incorrect type.
     */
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
          .map(x => ({date: x.date, n: x.n})), // The income counts already.
      } satisfies HomeIncome,
    };
  }

  /**
   * Make the question about the ratio for the next month (answers 6a, 6b, 6c,
   * 11).
   *
   * The app asks the earners when a member joined or left after the ratio
   * that applies now. The question is about the ratio of Home. It is also
   * about each budget head with its own shares, if these shares do not cover
   * all the members now.
   *
   * @param ws - The workspace of the household.
   * @param today - The day to use as today.
   * @param members - The user IDs of the members now, as hex.
   * @returns The question, or null if there is no question.
   */
  private ratioAsk(ws: Workspace, today: string, members: string[]) {
    const models = this.modelsIn(ws);
    const w = this.wsFields(ws, models);
    const heads = this.modelHeads(ws, models).filter(
      x => x.fields.kind !== HOME_KIND
    );
    if (!heads.length) return null;
    const day = monthDays(w);
    /**
     * Tell if a list has the same members as the members now.
     *
     * @param list - The user IDs, as hex.
     * @returns `true` if the list has the same members.
     */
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
    // The app does not ask again if a draft that is not live yet has the
    // answer (18b).
    const pending = ws.entities('draft').filter(d => !d.fields.live);
    /**
     * Tell if shares cover the same members as the members now.
     *
     * @param shares - The shares, or undefined if there are none.
     * @returns `true` if the shares cover the same members.
     */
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

  /**
   * Get what each live spend, refund and move adds to its heads, on its date,
   * by head.
   *
   * The app keeps the result until something changes, because the budget of a
   * household used it three times (review C.4.14). Callers read the result,
   * and they never change it.
   *
   * @param ws - The workspace.
   * @returns The flows of each head, by head ID.
   */
  private headFlows(ws: Workspace): Map<string, Flow[]> {
    const kept = this.flowsKept.get(ws);
    if (kept?.v === ws.version) return kept.flows;
    const flows = this.workFlows(ws);
    this.flowsKept.set(ws, {v: ws.version, flows});
    return flows;
  }

  /**
   * Calculate the flows of each head. The `headFlows` method keeps the result.
   *
   * @param ws - The workspace.
   * @returns The flows of each head, by head ID.
   * @throws Malformed if a field has an incorrect type.
   */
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
      // The money of a Home head for a month (version 9).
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

  /**
   * Get the entries of an account, the newest first by the date of the entry,
   * with what each entry added to the account.
   *
   * @param hex - The workspace ID, as hex.
   * @param accountId - The account ID, as hex.
   * @returns The rows, with the names of who added and who changed each
   *   entry.
   */
  async accountEntries(
    hex: string,
    accountId: string
  ): Promise<AccountEntry[]> {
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
        // Find the last change of the entry. Thus an entry that changed after
        // the account balanced can tell who changed it, and when.
        // The last change of a live entry is an update, because a delete ends
        // the entry.
        const c = ws.lastChangeAfter(r.type, wire.fromHex(r.id), 0);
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

  /**
   * Get the spends, refunds and moves of a budget head, with what each one
   * added to the head. The newest are first, by the date of the entry.
   *
   * The entries with a date after a head stopped count in the first head that
   * took its place. These entries tell the head that they were in (3a, PR 2).
   *
   * @param hex - The workspace ID, as hex.
   * @param headId - The head ID, as hex.
   * @param today - The day to use as today.
   * @returns The rows, with the names of who added each entry.
   */
  headEntries(
    hex: string,
    headId: string,
    today = localDay()
  ): ReturnType<Engine['headRows']> {
    return this.headRows(hex, headId, today);
  }

  /**
   * Make the rows of a budget head (see `headEntries`).
   *
   * @param hex - The workspace ID, as hex.
   * @param headId - The head ID, as hex.
   * @param today - The day to use as today.
   * @param keep - Tells which entries to make rows of, from their fields
   *   first. Thus the rows of a month do not cost as much as the rows of the
   *   full head (review C.4.4).
   * @returns The rows, with the names of who added each entry.
   */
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

  /**
   * Make an entry as the screens read it: IDs as hex, with who added it and
   * when.
   *
   * A deleted entry keeps its last fields.
   *
   * @param ws - The workspace.
   * @param type - The type of the entry.
   * @param id - The entry ID.
   * @returns The entry for the screens.
   */
  private entryJson(ws: Workspace, type: string, id: Bytes) {
    const e = ws.entity(type, id);
    const made = ws.creator(type, id);
    /**
     * Find the name of the account in a field of the entry.
     *
     * @param k - The name of the field.
     * @returns The name of the account, or undefined if the entry does not
     *   have the field.
     * @throws Malformed if a field has an incorrect type.
     */
    const name = (k: string) =>
      e?.fields[k]
        ? this.accountName(ws, readers.bytes(e.fields[k]))
        : undefined;
    /**
     * Find the name of the head in a field of the entry.
     *
     * @param k - The name of the field.
     * @returns The name of the head, null if the head has no name, or
     *   undefined if the entry does not have the field.
     * @throws Malformed if a field has an incorrect type.
     */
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

  /**
   * Make the Log (build.md, Step 2): each accepted change, the newest first.
   *
   * The Log also has a row when a member joins, leaves or gets a new role.
   * The row of a change has the record as the change left it. It also has the
   * values that the fields of the change had before.
   * The screens give the words for the rows, and filter and search them.
   * ponytail: the app makes all the rows at one time. If logs become larger
   * than a few thousand rows, add pages here.
   *
   * @param hex - The workspace ID, as hex.
   * @param today - The day to use as today.
   * @returns The rows, the names, the roles, the last row seen, and the last
   *   applied seq.
   * @throws Malformed if a column or a field has an incorrect type.
   */
  async log(hex: string, today = localDay()): Promise<LogView> {
    const ws = await this.open(hex);
    const day = monthDays(ws.record());
    // Record key -> the fields of the record up to now.
    const now = new Map<string, wire.Fields>();
    // Record key -> who added the record, and when.
    const made = new Map<string, {by: string; at: number}>();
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
    // The changes that this device did not send yet come next, as if sent.
    // They show "Not sent yet" in place of who made them (build.md, Offline).
    // Get the author once, not for each row (review C.4.10).
    const author = this.me().userId;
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
    // Head -> entry key -> what the entry adds to the head. This is for the
    // "went over" rows (build.md, Months).
    const flows = new Map<string, Map<string, Flow[]>>();
    // The months of each head below zero after the last change that had an
    // effect on the head. The next change uses this as its "before"
    // (review C.4.1).
    const lastUnder = new Map<string, Map<string, number>>();
    // The models up to now, as each month read them at that time.
    const madeLive: Array<{id: string; fields: wire.Fields}> = [];
    let models: Model[] = [];
    // The flows of each head, added by month and kind. The app updates them
    // after each entry. `headMonths` adds them in the same way. Thus a change
    // costs one pass over the months, not over all the entries (review C.4.2).
    const ledger = new Map<string, Map<string, Flow>>();
    const monthOf = new Map<string, string>();
    /**
     * Add flows to the `ledger` of a head, or remove them.
     *
     * @param h - The head ID, as hex.
     * @param list - The flows.
     * @param sign - 1 to add the flows, -1 to remove them.
     */
    const post = (h: string, list: Flow[], sign: 1 | -1) => {
      let l = ledger.get(h);
      if (!l) ledger.set(h, (l = new Map()));
      for (const flow of list) {
        let m = monthOf.get(flow.date);
        if (m === undefined)
          monthOf.set(flow.date, (m = monthStart(flow.date, day)));
        // The sign of a move tells if it goes in or out.
        const k = `${m}|${flow.type}|${flow.type === 'move' && flow.n < 0 ? '-' : '+'}`;
        const x = l.get(k);
        if (x) x.n += sign * flow.n;
        else l.set(k, {date: m, type: flow.type, n: sign * flow.n});
      }
    };
    /**
     * Find the months in which a head ends below zero.
     *
     * The money of each month counts, and the months after this month are
     * included.
     *
     * @param h - The head ID, as hex.
     * @returns The amount below zero, by the start of the month.
     */
    const under = (h: string) => {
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
      // The server accepts a create for a record that exists, but the create
      // has no effect.
      if (c.action === 'create' && now.has(key)) continue;
      const sent = c.payload ? wire.decode(c.payload) : {};
      const before = now.get(key) ?? {};
      if (type === 'profile') {
        // Display names change in Members. A shared account gets a row when a
        // member shares it, stops it or changes its name.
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
        continue; // Earner plans (4a, 15a) and saved views are not for the Log.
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
      // One row for an import, not one row for each entry (2a).
      const folded = c.action === 'create' && after.import !== undefined;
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
      // A change can put a month of a budget head below zero, when the month
      // was not below zero before. Then the change gets a row just above it
      // that no member made. The row has the amount of the first such month.
      // This is the month of the change, or a subsequent month that its
      // carry-over gets to.
      // The amount or the kind of the head can be different now.
      if (type === 'head') lastUnder.delete(wire.hex(c.entity_id));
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
    // A draft that became live tells if a close in it did not occur. The cause
    // is that the head was not at zero on the first day of its month (5, PR 2).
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
    // The deletes of an undo also go into the row of the import. These are the
    // deletes by the member who did the undo.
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
    // Debts recorded together are one row (1a): the row of the newest part,
    // with all the parts.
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
    // The rows of an entry open the entry as it is now, with who added it.
    for (const r of rows) {
      if (!ENTRY_TYPES.includes(r.type) || r.key === undefined) continue;
      Object.assign(r, {
        now: idsOut(now.get(r.key)!),
        gone: gone.has(r.key),
        addedBy: made.get(r.key)?.by ?? null,
        addedAt: made.get(r.key)?.at ?? null,
      });
    }
    // "Recurring" (10a): an entry that a rule made tells so. The rows of the
    // rule also show the rule.
    // Make the summary once for each rule, not for each row (review C.4.7).
    const summaries = new Map<string, RuleSummary | null>();
    /**
     * Get the summary of a rule, and keep it for the next row.
     *
     * @param id - The rule ID, as hex.
     * @returns The summary, or null if the rule is not there.
     */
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
      ) || ws.appliedSeq; // Never shown before: nothing is new.
    return {rows, names, roles, seen, applied: ws.appliedSeq};
  }

  /**
   * Find the name of each member.
   *
   * The name is the name that the member signed in the log. If there is none,
   * it is the username that the server has for the member. The function
   * flags a username, because the server can put one username in place of
   * another.
   *
   * @param hex - The workspace ID, as hex.
   * @param ws - The workspace.
   * @param ids - The user IDs, as hex.
   * @returns For each ID: the name or null, and `true` if it is a username.
   */
  private async nameMap(
    hex: string,
    ws: Workspace,
    ids: Iterable<string>
  ): Promise<Record<string, {name: string | null; username: boolean}>> {
    const names: Record<string, {name: string | null; username: boolean}> = {};
    /**
     * Get the name that a member signed in the log.
     *
     * @param id - The user ID, as hex.
     * @returns The name, or undefined if there is none.
     * @throws Malformed if a field has an incorrect type.
     */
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

  /**
   * Record that the app showed the Log up to a seq.
   *
   * The rows above this seq get the dot the next time.
   *
   * @param hex - The workspace ID, as hex.
   * @param seq - The last seq that the app showed.
   */
  markLogSeen(hex: string, seq: number): void {
    this.db.exec({
      sql: 'update workspaces set log_seen = max(log_seen, ?) where id = ?',
      bind: [seq, wire.fromHex(hex)],
    });
  }

  /**
   * Get the entries in "needs attention".
   *
   * @returns The entries.
   * @throws Malformed if a column has an incorrect type.
   */
  attention(): AttentionItem[] {
    // `fields` tells what the change set. Thus a change to the record of the
    // workspace can tell which setting it was.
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

  /**
   * Remove one entry from "needs attention", or all of them.
   *
   * @param id - The ID of the entry, or undefined for all the entries.
   */
  dismissAttention(id?: number): void {
    if (id === undefined) this.db.exec('delete from attention');
    else this.db.exec({sql: 'delete from attention where id = ?', bind: [id]});
  }

  // --- Control entries -------------------------------------------------------

  /**
   * Post a control entry to the server, and then pull the workspace.
   *
   * Changes to the members are possible only online. If another earner added
   * an entry just before, sync and sign again.
   *
   * @param ws - The workspace.
   * @param build - Makes the entry, or gives null if there is nothing to do.
   * @throws rules.Invalid if the rules refuse the entry.
   * @throws ApiError if the server refuses the entry.
   */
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
      if (!built) return; // Nothing to do now (another device did it).
      const {type, fields, wrapped} = built;
      const entry = ws.control(this.me(), type, fields);
      rules.applyControl(
        ws.state,
        wire.b64d(entry.body),
        wire.b64d(entry.signature),
        ws.appliedSeq + 1
      ); // This throws rules.Invalid. Never post what the rules refuse.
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

  /**
   * Open a workspace that you can change now.
   *
   * @param hex - The workspace ID, as hex.
   * @returns The workspace.
   * @throws Error if you cannot change the workspace now.
   */
  private async ws(hex: string): Promise<Workspace> {
    const ws = await this.open(hex);
    if (this.workspaceStatus(hex) !== 'ok')
      throw new Error('you cannot change this workspace now');
    return ws;
  }

  /**
   * Get the active members of a workspace, with their names, roles and
   * fingerprints.
   *
   * @param hex - The workspace ID, as hex.
   * @returns The members.
   * @throws Malformed if a field has an incorrect type.
   */
  async members(hex: string): Promise<MemberView[]> {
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
      // Offline: the names come only from the workspace.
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
        // A username gets a label, because the server can change usernames.
        nameIsUsername: !shown,
        role: m.role,
        roleName: this.roleName(ws, m.role),
        me: id === this.userHex,
        fingerprint: Engine.fingerprint(m.identityPk, m.exchangePk),
      });
    }
    return out;
  }

  /**
   * Get the roles: the presets, then the custom roles of the workspace.
   *
   * Each role has what it lets a member do, and how many members have it.
   *
   * @param hex - The workspace ID, as hex.
   * @returns The roles.
   */
  async roles(hex: string): Promise<RoleSummary[]> {
    const ws = await this.open(hex);
    /**
     * Count the active members that have a role.
     *
     * @param role - The role ID.
     * @returns The number of members.
     */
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

  /**
   * Get the name of a role.
   *
   * The name of a preset is its ID. If the app cannot decrypt the name of a
   * custom role, the name is "Custom role".
   *
   * @param ws - The workspace.
   * @param role - The role ID.
   * @returns The name of the role.
   */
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

  /**
   * Make an invite to a workspace.
   *
   * @param hex - The workspace ID, as hex.
   * @param role - The role for the new member.
   * @returns The invite link.
   * @throws ApiError if you must confirm your password first (D6).
   * @throws Error if you cannot change the workspace now.
   */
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

  /**
   * Cancel an invite.
   *
   * Its link does not work after this, and a request that waits through it
   * cannot get in. There is no D6 check, because this only removes access.
   *
   * @param hex - The workspace ID, as hex.
   * @param inviteId - The invite ID, as hex.
   * @throws Error if you cannot change the workspace now.
   */
  async cancelInvite(hex: string, inviteId: string): Promise<void> {
    const ws = await this.ws(hex);
    await this.postControl(ws, () =>
      ws.state.invites.get(inviteId)?.used === false
        ? {type: 'cancel-invite', fields: {invite_id: wire.fromHex(inviteId)}}
        : null
    );
  }

  /**
   * Check the workspace of an invite link before the invitee asks to join.
   *
   * The control entries of the workspace must start from the `create` that
   * the link names. They must make a valid chain that has this unused invite
   * in it (protocol.md, Inviting someone).
   *
   * @param link - The invite link.
   * @returns The workspace ID as hex, its kind, and the role with its name.
   * @throws Error if the chain is not valid, or if it is not the workspace of
   *   the link.
   * @throws Refused if the invite was used or canceled.
   * @throws Malformed if a value from the server has an incorrect type.
   */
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
          'cannot verify this workspace. Possibly, a person tampered with the server'
        );
      }
    }
    if (
      !state.createHash ||
      !wire.equal(state.createHash, l.createHash) ||
      !wire.equal(state.workspaceId, l.workspaceId)
    ) {
      throw new Error('this is not the workspace that the invite link was for');
    }
    const invite = state.invites.get(wire.hex(l.inviteId));
    if (!invite || invite.used)
      throw new Refused('this invite was used or canceled', 'invite_unusable');
    return {
      workspaceId: wire.hex(l.workspaceId),
      kind: state.kind,
      role: invite.role,
      roleName: state.roles.has(invite.role) ? 'Custom role' : invite.role,
    };
  }

  /**
   * Ask to join the workspace of an invite link, after a check of the
   * workspace.
   *
   * This device records the request in `joining`.
   *
   * @param link - The invite link.
   * @throws Error or Refused if the check of the invite fails (see
   *   `checkInvite`).
   */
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

  /**
   * Forget a request to join, for example after its invite was canceled.
   *
   * Otherwise, the app removes a request only after you get in.
   *
   * @param hex - The workspace ID, as hex.
   */
  forgetJoin(hex: string): void {
    this.db.exec({
      sql: 'delete from joining where workspace_id = ?',
      bind: [wire.fromHex(hex)],
    });
  }

  /**
   * Get your requests that still wait to get in ("Waiting to be let in").
   *
   * A request that the workspace accepted becomes a workspace at the next
   * sync.
   *
   * @returns The requests, each with its workspace, its times and if it was
   *   canceled.
   * @throws Malformed if a column or a value from the server has an incorrect
   *   type.
   */
  async waitingToJoin(): Promise<JoinRequest[]> {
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

  /**
   * Accept the valid join requests of a workspace (D9).
   *
   * The device of an earner does this, and it does not ask the earner first.
   * The proof shows that the keys came from the link.
   *
   * @param ws - The workspace.
   * @throws The errors that are not a refusal from the rules or the server.
   * @throws Malformed if a value from the server has an incorrect type.
   */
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
      // Do the check at each attempt against the verified log of this device,
      // never against the list of the server. Before a retry, a removal can
      // cancel the invite.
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
          return null; // The proof is not from the link.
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
        // The app skips a request that the rules or the server do not accept,
        // for example from a person who is already in. The other requests can
        // still get in.
        if (
          !(e instanceof rules.Invalid) &&
          !(e instanceof ApiError && e.code === 'entry_rejected')
        )
          throw e;
      });
    }
  }

  /**
   * Get the open invites of a workspace, for Members.
   *
   * Earners see all the open invites. If you stop being an earner, all your
   * open invites are canceled (by the rules, not by this function). The app
   * shows an expired invite only while a person who asked in time waits.
   *
   * @param hex - The workspace ID, as hex.
   * @returns The invites, each with its role, who made it, and when.
   * @throws Malformed if a column or a field has an incorrect type.
   */
  async openInvites(hex: string): Promise<OpenInvite[]> {
    const ws = await this.open(hex);
    const open = rules.isEarner(ws.state, this.userHex)
      ? [...ws.state.invites].filter(([, i]) => inviteOpen(i))
      : [];
    if (!open.length) return [];
    // Who signed the entry of each invite, and when.
    const made = new Map<string, {by: string; at: number}>();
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
    ); // Offline: the app shows no requests.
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

  /**
   * Give a member a different role.
   *
   * @param hex - The workspace ID, as hex.
   * @param userId - The user ID of the member, as hex.
   * @param role - The role ID.
   * @throws Error if you cannot change the workspace now.
   */
  async setRole(hex: string, userId: string, role: string): Promise<void> {
    const ws = await this.ws(hex);
    await this.postControl(ws, () => ({
      type: 'role',
      fields: {member: wire.fromHex(userId), role},
    }));
  }

  /**
   * Make a custom role in a workspace.
   *
   * @param hex - The workspace ID, as hex.
   * @param name - The name of the role. The app seals it with the workspace
   *   key.
   * @param scopes - What the role lets a member do.
   * @returns The role ID, as hex.
   * @throws Error if you cannot change the workspace now.
   */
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

  /**
   * Remove a member from a workspace, and then rotate the workspace key.
   *
   * @param hex - The workspace ID, as hex.
   * @param userId - The user ID of the member, as hex.
   * @throws Error if you cannot change the workspace now.
   */
  async removeMember(hex: string, userId: string): Promise<void> {
    const ws = await this.ws(hex);
    await this.postControl(ws, () => ({
      type: 'remove',
      fields: {member: wire.fromHex(userId)},
    }));
    await this.rotate(hex, true);
  }

  /**
   * Leave a workspace, and then remove it from this device.
   *
   * @param hex - The workspace ID, as hex.
   * @throws Error if you cannot change the workspace now.
   */
  async leave(hex: string): Promise<void> {
    const ws = await this.ws(hex);
    // The entry names the last control entry that it saw. Thus pull the new
    // entries first.
    await this.pull(ws);
    // Make a copy of all that the workspace recorded with your accounts,
    // before you cannot see it.
    await this.copyMoves(ws);
    await this.post(`workspaces/${uuid(ws.id)}/log`, {
      entries: [ws.control(this.me(), 'leave', {})],
    });
    this.dropWorkspace(hex);
  }

  /**
   * Rotate the workspace key: make a new key for a new epoch, and seal it to
   * each remaining member (protocol.md, Key rotation).
   *
   * @param hex - The workspace ID, as hex.
   * @param ifDue - `true` to rotate only if a rotation is still due. The
   *   device of another earner can do the rotation just before.
   * @throws Error if you cannot change the workspace now.
   */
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

  /**
   * Get the problems of a workspace: its status, the problems with the server,
   * and the notes about snapshots.
   *
   * @param hex - The workspace ID, as hex.
   * @returns The status, the problems with the server, and the snapshot notes.
   */
  workspaceProblems(hex: string): WorkspaceProblems {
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

  /**
   * Get a record from an open workspace.
   *
   * @param hex - The workspace ID, as hex.
   * @param type - The type of the record.
   * @param id - The record ID, as hex.
   * @returns The record, or null if it is not there.
   */
  entity(hex: string, type: string, id: string): EntityView | null {
    return this.workspaces.get(hex)?.entity(type, wire.fromHex(id)) ?? null;
  }

  // --- Live updates ----------------------------------------------------------

  /**
   * Get the live updates from the server while you can see the app.
   *
   * The server tells "workspace X now ends at seq N", and this device syncs
   * that workspace.
   *
   * @param signal - Stops the stream.
   */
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
          // This device does not have this workspace yet.
          void this.syncAll().catch(() => {});
        else if (!ws || last > ws.appliedSeq)
          void this.syncIfBehind(hex, last).catch(() => {});
      })
    );
  }
}

const OFFLINE = ['spend', 'refund'];
const DEBT_TYPES = ['debt', 'settle']; // Version 16.
// A history does not show what no person typed. Examples are the decimals, the
// import that it came from, the first month of a head, and a join.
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
// The devices of earners check each workspace one time each month (6b).
const CHECK_EVERY_MS = 30 * 86_400_000;

/**
 * Calculate a hash of the contents of a database, read in order, to compare
 * two copies.
 *
 * The hash does not include the keys. Each copy opens the keys that it needs,
 * and the app checks them against the commitments of the log in all cases.
 *
 * @param db - The database.
 * @returns The hash, as hex.
 */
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

/**
 * Get the device that a snapshot names, as hex.
 *
 * If the device ID from the server is not valid, the function gives zeros.
 * Thus such an ID never causes a sync to fail.
 *
 * @param latest - The snapshot.
 * @returns The device ID as hex, or zeros.
 */
const snapshotDevice = (latest: {device_id?: string}): string => {
  const id = (latest.device_id ?? '').replaceAll('-', '').toLowerCase();
  return /^[0-9a-f]{32}$/.test(id) ? id : '00'.repeat(16);
};
/**
 * Make the name of a member for a push notification.
 *
 * The function cuts the name at its first punctuation, and puts it in quotes.
 * Thus the name cannot look like the words of the app (review A.15).
 *
 * @param name - The name of the member.
 * @returns The name in quotes, or "A member" if no name remains.
 */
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
/**
 * Get the amount of a spend, a refund or a transfer in the main currency.
 *
 * This is the one rule for this amount (review A.10). The amount is 0
 * when no field gives it. The amount of a transfer is the amount of its
 * `from` side.
 *
 * @param type - The type of the entry.
 * @param x - The fields of the entry.
 * @param cur - The currency of the entry.
 * @param main - The main currency, or null if there is none.
 * @param other - The other currency: of the `to` account, or of the head.
 * @returns The amount in the main currency, or 0.
 * @throws Malformed if a field has an incorrect type.
 */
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
/**
 * Get the stop of a head in a draft, if it has one (version 21).
 *
 * @param p - The plan of the head in the draft.
 * @returns The stop, or null if there is none.
 */
const stopOf = (p: wire.Fields): wire.Fields | null =>
  wire.isFields(p.stop) && p.stop.how ? p.stop : null;
/**
 * Tell if a draft changes a head: its plan, an answer to a question, or a stop
 * (review A.2).
 *
 * @param was - The plan of the head before the draft.
 * @param drafted - The plan of the head in the draft.
 * @param own - The fields of the head in the draft.
 * @param wasStop - The stop before the draft, or null if there was none.
 * @returns `true` if the draft changes the head.
 */
const headChanged = (
  was: wire.Fields,
  drafted: wire.Fields,
  own: wire.Fields,
  wasStop: wire.Fields | null
): boolean =>
  !samePlan(was, drafted) ||
  !!(wire.isFields(own.answer) && own.answer.choice) ||
  !wire.same(stopOf(own) ?? undefined, wasStop ?? undefined);
/**
 * Get the expected income and the ratio to compare a draft with.
 *
 * These are the live values for the month of the draft. If another draft has
 * them, they are the values of the other draft.
 *
 * @param w - The fields of the workspace.
 * @param month - The month of the draft.
 * @param day - The month's day.
 * @param other - The fields of the other draft, or null if there is none.
 * @returns The expected income, and the ratio.
 * @throws Malformed if a field has an incorrect type.
 */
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
/**
 * Get what a draft or a model holds for the money of a head, without its note
 * or its answer.
 *
 * @param p - The plan of the head.
 * @returns Only the fields of the plan.
 */
const planOnly = (p: wire.Fields): wire.Fields =>
  Object.fromEntries(
    PLAN_KEYS.filter(k => p[k] !== undefined).map(k => [k, p[k]])
  );
/**
 * Get the member who has all of it while a household has no ratio: its first
 * member (home.ts, partsFor).
 *
 * @param ws - The workspace of the household.
 * @returns The user ID of the first member as hex, or null if there are no
 *   members.
 */
const firstMember = (ws: Workspace): string | null =>
  [...ws.state.members.keys()][0] ?? null;

// The ID fields of entries: hex from the screens, bytes in the log.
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
// A request with one of these refusals can pass after this device reads the
// log again. The cause is a device change, or the changes of this device
// (review A.17).
const AFTER_PULL = ['device_not_current', 'device_seq_gap'];
type HomeIncome = {
  expected: Array<{from: string; amount: number}>;
  came: Array<{date: string; n: number}>;
};
/**
 * Change shares from the screens for the log: member IDs from hex to bytes.
 *
 * @param x - The shares.
 * @returns The shares for the log.
 */
const sharesIn = (x: wire.Fields[]) =>
  x.map(s => ({member: wire.fromHex(readers.str(s.member)), part: s.part}));
/**
 * Change shares from the log for the screens: member IDs as hex, and parts as
 * numbers.
 *
 * @param x - The shares.
 * @returns The shares for the screens.
 */
const sharesOut = (x: wire.Fields[]) =>
  x.map(s => ({
    member: wire.hex(readers.bytes(s.member)),
    part: readers.num(s.part),
  }));
/**
 * Change a head from the screens for the log: ID fields from hex to bytes.
 *
 * The `from` of a head is the day that it was added, not the head of a move.
 * Thus `from` stays as it is.
 *
 * @param h - The fields of the head.
 * @returns The fields for the log.
 */
const headIn = ({from, ...h}: wire.Fields): wire.Fields => ({
  ...idsIn(h),
  ...(from === undefined ? {} : {from}),
  ...(h.shares ? {shares: sharesIn(wire.fieldsList(h.shares))} : {}),
});
/**
 * Change a head from the log for the screens: IDs as hex, and its shares.
 *
 * @param h - The fields of the head.
 * @returns The head for the screens.
 */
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
 * Merge two objects, and keep the two types.
 *
 * If the two objects have the same key, the value of the second object
 * stays. If you use a spread, it removes the index signature of the first
 * object.
 *
 * @param a - The first object, for example the fields of a record.
 * @param b - The second object, for example what the app calculates from
 *   these fields.
 * @returns A new object with the keys of the two objects.
 */
function merged<T extends object, U extends object>(a: T, b: U): T & U {
  return {...a, ...b};
}

/**
 * Compare two rows to put the newest first: by the dates in the rows, then by
 * when they were added.
 *
 * @param a - One row.
 * @param b - The other row.
 * @returns A number below zero if `a` comes first.
 * @throws `Malformed` if the date of a row is not a string.
 */
function byDateDesc(
  a: {date?: unknown; seq: number},
  b: {date?: unknown; seq: number}
): number {
  return (
    readers.str(b.date).localeCompare(readers.str(a.date)) || b.seq - a.seq
  );
}
const REMIND_AT = '09:00'; // Until a user picks a time in Settings (10b).
/**
 * Change a day and "HH:MM" to a time, in the time zone of this device (7a).
 *
 * @param day - The day.
 * @param hm - The time of the day, as "HH:MM".
 * @returns The time, in milliseconds.
 */
const localTime = (day: string, hm: string): number =>
  new Date(
    +day.slice(0, 4),
    +day.slice(5, 7) - 1,
    +day.slice(8, 10),
    +hm.slice(0, 2),
    +hm.slice(3, 5)
  ).getTime();
/**
 * Add days to a day.
 *
 * @param day - The day.
 * @param n - The number of days to add.
 * @returns The new day.
 */
const addDays = (day: string, n: number): string =>
  new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
/**
 * Get the time zone of this device.
 *
 * @returns The name of the time zone, or "UTC" if the device does not give
 *   one.
 */
const zone = (): string =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
/**
 * Make the ID of a push notification from a change and the user who gets it.
 *
 * The same change and the same user always give the same ID.
 *
 * @param change - The ID of the change.
 * @param to - The user ID of the person who gets the notification.
 * @returns The ID, as a UUID.
 */
const alertId = (change: Bytes, to: Bytes): string =>
  uuid(sodium.crypto_generichash(16, wire.concat(change, to), null));
/**
 * Change the ID fields from hex to bytes, for the log.
 *
 * @param x - The fields from the screens.
 * @returns The fields, with the ID fields as bytes.
 */
const idsIn = (x: wire.Fields): wire.Fields =>
  Object.fromEntries(
    Object.entries(x).map(([k, v]) => [
      k,
      ID_FIELDS.includes(k) ? wire.fromHex(readers.str(v)) : v,
    ])
  );
// A value for the page: bytes as hex, at all levels.
export type Plain =
  | boolean
  | number
  | string
  | Plain[]
  | {[key: string]: Plain};
// The fields of a record for the page. The bytes at the top level are hex.
// The values in them are as the log has them.
export type FieldsOut = {[key: string]: Exclude<wire.Value, Uint8Array>};
/**
 * Change a value for JSON: bytes as hex, at all levels.
 *
 * @param v - The value.
 * @returns The value for JSON.
 */
const jsonOut = (v: wire.Value): Plain =>
  v instanceof Uint8Array
    ? wire.hex(v)
    : Array.isArray(v)
      ? v.map(jsonOut)
      : typeof v === 'object'
        ? fieldsJson(v)
        : v;
/**
 * Change fields for JSON: bytes as hex, at all levels.
 *
 * @param x - The fields.
 * @returns The fields for JSON.
 */
const fieldsJson = (x: wire.Fields): {[key: string]: Plain} =>
  Object.fromEntries(Object.entries(x).map(([k, v]) => [k, jsonOut(v)]));
/**
 * Change fields for the page: the bytes at the top level as hex.
 *
 * @param x - The fields.
 * @returns The fields for the page.
 */
const idsOut = (x: wire.Fields): FieldsOut =>
  Object.fromEntries(
    Object.entries(x).map(([k, v]) => [
      k,
      v instanceof Uint8Array ? wire.hex(v) : v,
    ])
  );
/**
 * Check that a type is an entry type.
 *
 * @param type - The type.
 * @returns The same type.
 * @throws Error if the type is not an entry type.
 */
function entryType(type: string): string {
  if (!ENTRY_TYPES.includes(type)) throw new Error('not an entry');
  return type;
}

/**
 * Tell if the workspace has an export on or after a day, and up to another
 * day.
 *
 * The reminder, Backups and the sticker use this test (review C.2.7).
 *
 * @param ws - The workspace.
 * @param start - The first day.
 * @param until - The last day. Without it, all the days after `start` count.
 * @returns `true` if the workspace has an export in these days.
 */
const exportedSince = (ws: Workspace, start: string, until = '9999'): boolean =>
  ws
    .entities('export')
    .some(
      x =>
        readers.str(x.fields.day) >= start && readers.str(x.fields.day) <= until
    );
