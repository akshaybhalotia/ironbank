// What the screens say and check, as plain functions with no page or engine behind them, so unit tests can run them
// in Node: wording for codes and dates, the recovery-code check, role descriptions, and device names.
import {currencyName, formatAmount} from '../money.ts';
import {
  fixedMonth,
  localDay,
  monthIndex,
  monthStart,
  targetMonth,
} from '../months.ts';
import {LONG_KINDS} from '../limits.ts';
import {paidFromText} from '../alerts.ts';
import * as readers from '../check.ts';
import type {Notification} from '../engine.ts';
import type {Day, Month} from '../months.ts';
export {matchRank} from '../palette.ts'; // where it lives: palette.ts is pure (review C.1.22)

const optStr = readers.opt(readers.str);
const optNum = readers.opt(readers.num);

// An engine or server message as a sentence.
export function sentence(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  const s = m.charAt(0).toUpperCase() + m.slice(1);
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

// "7 Dec", or "7 Dec 2025" when it isn't this year.
const DAY = new Intl.DateTimeFormat('en-GB', {day: 'numeric', month: 'short'});
const DAY_YEAR = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
export function day(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  return (
    d.getFullYear() !== new Date(now).getFullYear() ? DAY_YEAR : DAY
  ).format(d);
}

// --- accounts and codes ----------------------------------------------------------------------------------------

const USERNAME = /^[a-z0-9][a-z0-9_.-]{2,39}$/;

// Usernames as the server takes them (accounts/views.py): what's wrong with one, or "".
export const usernameProblem = (name: string): string =>
  USERNAME.test(name)
    ? ''
    : "A username is 3 to 40 characters: letters, digits, '.', '_' or '-', starting with a letter or digit";

export const codeGroups = (code: string): string[] => code.split('-');

// Crockford base32 forgives case, spaces and dashes, I and L for 1, and O for 0.
export const plainCode = (s: string): string =>
  s
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');

// Sign-up's check that the code was saved: each picked group (0-based) typed as shown.
export const groupsMatch = (
  code: string,
  picks: number[],
  typed: string[]
): boolean =>
  picks.every((g, i) => plainCode(typed[i] ?? '') === codeGroups(code)[g]);

// Two different groups of eight, in order.
export function pickGroups(random = Math.random): number[] {
  const first = Math.floor(random() * 8);
  const second = (first + 1 + Math.floor(random() * 7)) % 8;
  return [first, second].toSorted((a, b) => a - b);
}

// --- workspaces ------------------------------------------------------------------------------------------------

/** A workspace, as far as its name goes. */
export type WorkspaceName = {name?: string | null; kind?: string};

export const wsName = (w: WorkspaceName | undefined): string =>
  w?.name ?? (w?.kind === 'personal' ? 'Personal' : 'A household');
export const initial = (name: string): string =>
  name.trim().charAt(0).toUpperCase() || '?';

// --- roles -----------------------------------------------------------------------------------------------------

export const PRESETS: Record<string, string> = {
  earner: 'Everything, including members, roles and income',
  spender:
    'Adds, edits and deletes spends, refunds, transfers and EMIs, and imports them; records and settles debts between members',
  viewer: 'Sees everything, changes nothing',
};
export const KINDS: Array<[entity: string, label: string]> = [
  ['spend', 'Spends'],
  ['refund', 'Refunds'],
  ['transfer', 'Transfers'],
  ['emi', 'EMIs'],
  ['debt', 'Debts'],
  ['settle', 'Settlings'],
];
export const ACTIONS: Array<[action: string, label: string]> = [
  ['create', 'Add'],
  ['update', 'Edit'],
  ['delete', 'Delete'],
];

export const isPreset = (role: string): boolean => Object.hasOwn(PRESETS, role);
/** A role, as far as its label goes. */
export type RoleName = {preset?: boolean; name: string};
/** A role, as far as what it may do goes. */
export type RoleScopes = {
  id?: string;
  preset?: boolean;
  scopes?: readonly string[];
};

export const roleLabel = (r: RoleName): string =>
  r.preset ? r.name.charAt(0).toUpperCase() + r.name.slice(1) : r.name;

// What a role may do, in words: a preset's line, or a custom role's scopes.
export function describeRole(r: RoleScopes): string {
  if (r.preset) return PRESETS[r.id ?? ''];
  const scopes = r.scopes ?? [];
  const parts = KINDS.map(([entity, label]) => {
    const can = ACTIONS.filter(([action]) =>
      scopes.includes(`${entity}:${action}`)
    ).map(([, l]) => l.toLowerCase());
    return can.length
      ? `${can.join(', ')} ${label === 'EMIs' ? label : label.toLowerCase()}`
      : '';
  }).filter(Boolean);
  if (scopes.includes('console:create')) parts.push('the SQL console');
  return parts.length
    ? `Your own role: ${parts.join('; ')}`
    : 'Your own role: sees everything, changes nothing';
}

// --- devices ---------------------------------------------------------------------------------------------------

export const deviceIcon = (name: string): string =>
  /phone/i.test(name)
    ? 'phone'
    : /tablet|ipad/i.test(name)
      ? 'tablet'
      : 'laptop';

export function since(iso: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes === 1) return '1 minute ago';
  if (minutes < 60) return `${minutes} minutes ago`;
  return `at ${new Date(iso).toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'})}`;
}

export function lastUsed(iso: string, now = Date.now()): string {
  const days = Math.floor((now - Date.parse(iso)) / 86400000);
  if (days < 1) return 'Last used today';
  if (days < 30) return `Last used ${day(Date.parse(iso), now)}`;
  if (days < 60) return 'Last used a month ago';
  return `Last used ${Math.floor(days / 30)} months ago`;
}

// --- when something's off ------------------------------------------------------------------------------------------

// The server stored a change it should have refused (rules 1-3): what each check means, in plain words.
const PROBLEMS: Record<string, string> = {
  malformed: "isn't in a format ironbank reads",
  unknown_version: "uses a format this app doesn't know",
  wrong_workspace: 'belongs to another workspace',
  device_not_current: 'came from a device that had been signed out',
  bad_signature: 'was altered after it was signed',
  not_allowed: "was made by someone whose role doesn't allow it",
  seen_seq_ahead: 'claims to have seen changes that came after it',
  stale_epoch: 'was locked with an old key',
  device_seq_gap: "follows a change from the same device that's missing",
  replayed: 'is a copy of one already applied',
};

export const problemLine = (seq: number, verdict: string): string =>
  `Change ${seq} ${PROBLEMS[verdict] ?? `was refused (${verdict})`}.`;

// One of your changes that didn't count: what it was, and why.
const ENTITIES: Record<string, string> = {
  workspace: 'the name',
  leftover: "a month's leftover",
  profile: 'your name',
  account: 'an account',
  spend: 'a spend',
  refund: 'a refund',
  transfer: 'a transfer',
  income: 'income',
  correction: 'a correction',
  reconcile: 'a reconcile',
  moved: 'a copy from a household',
  group: 'a group',
  head: 'a budget head',
  move: 'a move',
  emi: 'an EMI',
  held: 'where long-term money is held',
  import: 'an import',
  columns: "how a bank's file is read",
  share: "a month's share of a household",
  rule: 'a recurring entry',
  due: 'an entry waiting for a yes',
  draft: 'a draft budget',
  draft_head: "a draft's budget head",
  model: 'a budget model',
  scenario: 'a what-if',
  statement: "a card's statement",
  debt: 'a debt',
  settle: 'a settling-up',
  view: 'a saved view',
  snippet: 'a SQL snippet',
  export: 'an export',
}; // every content type (review C.3.5)
const WHY: Record<string, string> = {
  not_allowed: 'Your role no longer allows this',
  no_such_entity: 'It was deleted on another device first',
  not_deletable: "That can't be deleted",
  not_zero: "Its balance wasn't zero by then",
  account_closed: 'Its account was closed by then',
  no_account: 'Its account was gone by then',
  has_entries: 'That account had entries by then',
  same_account: 'Both sides were the same account',
  not_member: "It named someone who wasn't a member",
  before_start: 'It was dated before its account starts',
  member_account:
    "A member's account can only take transfers with the household's own accounts",
  bad_tick: "It ticked an entry that wasn't on that account",
  no_head: 'Its budget head was gone by then',
  head_used: 'That budget head had been used by then',
  has_heads: 'That group still had budget heads by then',
  no_group: 'Its group was gone by then',
  same_head: 'Both sides were the same budget head',
  bad_shares: "Its shares didn't match who was in the household by then",
  already_set: 'It was already set on another device first',
  not_restorable: "That can't be restored",
  not_deleted: "It wasn't deleted: it was restored on another device first",
  already_answered: 'Someone had already answered that by then',
  stale_epoch: "The household's keys changed before it synced",
  unreadable: "It couldn't be read",
  // Versions 15 to 27, and the malformed (review C.3.5).
  bad_field: "Something in it wasn't valid",
  missing_field: 'Something it needs was missing',
  fixed_field: "It changed something that can't be changed",
  wrong_entity_id: "It couldn't be read",
  unknown_entity_type: 'It needs a newer version of the app',
  not_due: "It wasn't due on that day",
  skipped: 'That day had been skipped by then',
  no_rule: 'Its recurring entry was gone by then',
  not_as_rule: "It didn't match its recurring entry",
  settles_debt: 'That transfer settles a debt',
  same_member: 'Both sides were the same member',
  nothing_to_change: 'There was nothing to change',
  no_transfer: 'Its transfer was gone by then',
  no_ratio: 'The household had no ratio to share it by',
  no_month_day: "The month's day wasn't set by then",
  no_import: 'Its import was gone or undone by then',
  holds_money: 'That account still held long-term money by then',
};

// A change to the workspace's record is named by the setting it changed.
const SETTINGS: Array<[field: string, name: (workspace: string) => string]> = [
  ['expected', () => 'your expected income'],
  ['ratio', w => `${w}'s ratio`],
  ['month_day', () => "the month's day"],
  ['currency', () => 'the main currency'],
  ['name', () => 'the name'],
  ['stickers', () => 'the stickers setting'],
  ['days', () => "the month's day"],
  ['early', () => "a month's early start"],
  ['remind_at', () => "your reminders' time"],
  ['remind_off', () => 'which reminders you get'],
  ['my_exports', () => 'your exports'],
  ['export_remind', () => 'the export reminder'],
  ['my_auto_export', () => 'your automated exports'],
  ['auto_export', () => 'automated exports'],
];

/** A change of yours that didn't count, as far as its title goes. */
export type ChangeWords = {
  entity_type?: string | null;
  action?: string | null;
  fields?: readonly string[] | null;
};

export function changeTitle(a: ChangeWords, workspace: string): string {
  const setting =
    a.entity_type === 'workspace'
      ? SETTINGS.find(([k]) => (a.fields ?? []).includes(k))
      : undefined;
  if (setting) return `An edit to ${setting[1](workspace)} in ${workspace}`;
  const thing =
    ENTITIES[a.entity_type ?? ''] ?? `a ${a.entity_type ?? 'change'}`;
  const how =
    a.action === 'update'
      ? `An edit to ${thing}`
      : a.action === 'delete'
        ? `Deleting ${thing}`
        : a.action === 'restore'
          ? `Restoring ${thing}`
          : thing.charAt(0).toUpperCase() + thing.slice(1);
  return `${how} in ${workspace}`;
}

export const changeWhy = (code: string): string =>
  WHY[code] ?? "It wasn't allowed any more";
// What has words of its own, for the coverage test.
export const worded = {
  type: (t: string) => Object.hasOwn(ENTITIES, t),
  code: (c: string) => Object.hasOwn(WHY, c),
  setting: (k: string) => SETTINGS.some(([f]) => f === k),
};

// --- snapshots (step 7) -------------------------------------------------------------------------------------------

const mb = (n: number) => (n / 1_000_000).toFixed(1);
// While a new device, or a viewer's, starts from a snapshot (7a).
export const downloadLine = (
  name: string,
  d: {got: number; size: number}
): string =>
  `Downloading a saved copy of ${name}: ${mb(d.got)} of ${mb(d.size)} MB`;
// While a check replays the log (6a).
export const checkWords = (
  name: string,
  c: {done: number; total: number}
): string =>
  `Checking ${name}: ${c.done.toLocaleString('en-GB')} of ${c.total.toLocaleString('en-GB')} changes replayed`;
// At the top of every screen until dismissed, when a check found a difference (13a; 4a, round 2).
/** A difference that a check found between a saved copy and the log. */
export type DifferedNotice = {
  seq?: number;
  madeAt?: number | null;
  maker?: string | null;
  mine?: boolean;
  replaced?: boolean;
};

export function differedLine(
  name: string,
  n: DifferedNotice,
  device: string
): string {
  const made =
    (n.madeAt ? ` of ${day(n.madeAt)}` : '') +
    (n.maker ? `, made by ${n.maker},` : '');
  if (!n.seq)
    return `${name}'s copy on this ${device} didn't match the log. It now uses a copy rebuilt from the log.`;
  const did =
    n.mine && n.replaced
      ? 'now uses a copy rebuilt from the log, and uploaded it in its place'
      : n.replaced
        ? 'uploaded a new one, rebuilt from the log'
        : 'now uses a copy rebuilt from the log';
  return `${name}'s saved copy${made} didn't match the log. This ${device} ${did}.`;
}
// In Status' details: a snapshot that didn't check out (Q4), didn't match the log (13), or this device's too big (Q3).
/** A saved copy's problem, as Status lists it. */
export type SnapshotProblem = {
  kind: string;
  seq?: number | null;
  at?: number;
  why?: string | null;
  size?: number | null;
  maker?: string | null;
};

export function snapshotLine(n: SnapshotProblem): string {
  if (n.kind === 'differed')
    return n.seq
      ? `The saved copy up to change ${n.seq.toLocaleString('en-GB')}${n.maker ? `, made by ${n.maker},` : ''} didn't match the log when this device checked it on ${day(n.at ?? 0)}.`
      : `This device's copy didn't match the log when it checked on ${day(n.at ?? 0)}, and was rebuilt.`;
  if (n.kind === 'too_big')
    return `This device's saved copy, ${mb(n.size ?? 0)} MB, is over the server's 200 MB, so it wasn't uploaded. It tries again in 7 days; new devices replay the log meanwhile.`;
  return `The saved copy up to change ${(n.seq ?? 0).toLocaleString('en-GB')}${n.maker ? `, made by ${n.maker},` : ''} didn't check out: ${n.why ?? ''}. This device replayed the log instead.`;
}

// --- notifications -------------------------------------------------------------------------------------------------

// "Today", "Yesterday", or the day.
export function dayLabel(ms: number, now = Date.now()): string {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (ms >= midnight) return 'Today';
  if (ms >= new Date(midnight).setDate(new Date(midnight).getDate() - 1))
    return 'Yesterday';
  return day(ms, now);
}

const roleWord = (name: string): string =>
  roleLabel({preset: isPreset(name), name});

// One notification: what it says, a second line, where tapping it goes, and that place's name.
export type NoteRow = {
  what: string;
  meta: string;
  path: string;
  label: string;
  personal?: boolean;
}; // personal: opens in your own books

/** A notification, as far as its row goes. */
export type NoteIn = Partial<Notification>;

export function noteRow(n: NoteIn, household: string): NoteRow {
  switch (n.kind) {
    case 'joined':
      return {
        what: `${n.who ?? 'Someone new'} joined ${household}${n.roleName ? ` as ${roleWord(n.roleName)}` : ''}`,
        meta: 'Check their role and fingerprint',
        path: `/members/${n.member}`,
        label: 'Members',
      };
    case 'let-in':
      return {
        what: `You were let in to ${household}`,
        meta: '',
        path: '/',
        label: 'Open',
      };
    case 'cancelled':
      return {
        what: 'The invite you used was cancelled',
        meta: 'Ask whoever sent it for a new one',
        path: `/waiting/${n.workspaceId}`,
        label: 'Details',
      };
    case 'device-waiting':
      return {
        what: `A new device is waiting: ${n.name ?? 'unnamed'}`,
        meta: 'Approve it with the code it shows',
        path: '/settings/devices',
        label: 'Devices',
      };
    case 'device-revoked':
      return {
        what: `${n.name ?? 'One of your devices'} was ${n.lost ? 'reported lost' : 'signed out'}`,
        meta: "It can't sync any more",
        path: '/settings/devices',
        label: 'Devices',
      };
    case 'role':
      return {
        what: `Your role in ${household} is now ${roleWord(n.roleName ?? n.role ?? '')}`,
        meta: n.byName ? `Changed by ${n.byName}` : '',
        path: '/members',
        label: 'Members',
      };
    case 'gone':
      return {
        what: `You're no longer a member of ${household}`,
        meta: 'You left on another device, were removed, or the server lost it. Your copy is kept',
        path: '/workspace',
        label: 'Details',
      };
    case 'didnt-count':
      return {
        what: "A change you made didn't count",
        meta: `In ${household}. ${changeWhy(n.code ?? '')}`,
        path: '/changes',
        label: 'Review',
      };
    case 'entry-changed':
    case 'entry-deleted':
    case 'entry-restored':
      return {
        what: `${n.byName ?? 'Someone'} ${n.kind === 'entry-deleted' ? 'deleted' : n.kind === 'entry-restored' ? 'restored' : 'changed'} your ${n.entityType === 'emi' ? 'EMI' : n.entityType !== undefined && ['income', 'spend', 'refund'].includes(n.entityType) ? n.entityType : 'transfer'}`,
        meta: n.entry
          ? `In ${household}: ${entrySummary(n.entry)}.`
          : `In ${household}.`,
        path: n.seq ? `/#log-${n.seq}` : '/',
        label: 'Log',
      };
    case 'paid-from': {
      // a spend, refund or transfer with your account (10, 22, 23); it opens your copy
      const y = n.yours;
      const by = n.byName ?? 'Someone';
      if (!y)
        return {
          what: `${by} recorded something with one of your accounts`,
          meta: `In ${household}.`,
          path: '/books',
          label: 'Books',
        };
      const what = paidFromText({
        by,
        type: n.entityType ?? '',
        action: n.action ?? '',
        yours: `your ${y.name}`,
        amount: formatAmount(y.amount, y.currency, y.minor),
        head: y.head ?? undefined,
        side: y.side === 'from' || y.side === 'to' ? y.side : undefined,
        other: y.other ?? undefined,
      });
      const date = optStr(n.entry?.date, 'date');
      return {
        what,
        meta: `${date ? `${isoDay(date)}. ` : ''}In ${household}`,
        path: `/books/${y.id}`,
        label: 'Books',
        personal: true,
      };
    }
    case 'reminder': // your own, in words from your copy as it is now (step 4, part 4; 3a)
      return {
        what: n.text ?? 'A reminder',
        meta: `In ${household}.`,
        path: n.path ?? '/',
        label: 'Open',
      };
    case 'model': // a draft made live by another earner (step 5; 2a, round 2)
      return {
        what: n.text ?? `${n.byName ?? 'Someone'} changed the budget`,
        meta: `In ${household}.`,
        path: '/budget',
        label: 'Budget',
      };
    case 'debt': // a debt or settling that names you (step 4, part 2; 9a)
      return {
        what: n.text ?? `${n.byName ?? 'Someone'} recorded a debt with you`,
        meta: `In ${household}.`,
        path: '/books',
        label: 'Books',
      };
    case 'snapshot-bad': // a snapshot another member's device found wrong (step 7, Q4 b)
      return {
        what: `${household}'s saved copy ${n.differed ? "didn't match its log" : "didn't check out"}`,
        meta: `Made by ${n.maker ?? "a member's device"}${n.madeAt ? ` on ${day(n.madeAt)}` : ''}. Your devices use the log`,
        path: '/settings/backups',
        label: 'Backups',
      };
    case 'server-problem':
      return {
        what: `The server stored ${n.count === 1 ? 'a change' : `${n.count} changes`} to ${household} that ${n.count === 1 ? "doesn't" : "don't"} check out`,
        meta: '',
        path: '/workspace',
        label: 'Details',
      };
    default:
      return {what: 'Something changed', meta: '', path: '/', label: ''}; // a kind from a newer version
  }
}

// --- accounts (build.md, Step 2) -------------------------------------------------------------------------------------

// An account's types as Add an account offers them: key, label, icon.
export const ACCOUNT_TYPES: Array<[key: string, label: string, icon: string]> =
  [
    ['savings', 'Savings', 'bank'],
    ['current', 'Current', 'bank'],
    ['card', 'Credit card', 'card'],
    ['cash', 'Cash', 'cash'],
    ['wallet', 'Wallet', 'wallet'],
    ['deposit', 'Deposit', 'bank'],
    ['pf', 'Provident fund', 'bank'],
    ['mf', 'Mutual fund', 'bank'],
    ['loan_taken', 'Loan taken', 'loan'],
    ['loan_given', 'Loan given', 'loan'],
    ['own', 'Your own type', 'bank'],
  ];
/** An account, as far as its type's words go; own_type is the account's own name for its type. */
export type AccountType = {type: string; own_type?: unknown};

export const typeLabel = (a: AccountType): string =>
  a.type === 'own'
    ? (optStr(a.own_type, 'own_type') ?? 'Other')
    : (ACCOUNT_TYPES.find(t => t[0] === a.type)?.[1] ?? a.type);
export const typeIcon = (a: AccountType): string =>
  ACCOUNT_TYPES.find(t => t[0] === a.type)?.[2] ?? 'bank';
export {owes} from '../content.ts';
// A copy of a household's transfer, by which way it moved this account's money.
export const movedTitle = (amount: number, where: string): string =>
  `${amount < 0 ? 'Moved to' : 'Moved from'} ${where}`;
// A copy: "Moved to Home" for a transfer, "Cabs, paid for Home" for a spend (version 9).
/** A copy of a household's entry in your books, as far as its words go. */
export type CopyWords = {
  kind?: unknown;
  spent_on?: unknown;
  where?: unknown;
  moved?: unknown;
  head?: unknown;
};

export const copyTitle = (e: CopyWords): string =>
  e.kind === 'spend'
    ? `${readers.str(e.spent_on, 'spent_on')}, paid for ${readers.str(e.where, 'where')}`
    : e.kind === 'refund'
      ? `${readers.str(e.spent_on, 'spent_on')}, refunded in ${readers.str(e.where, 'where')}`
      : movedTitle(
          readers.num(e.moved, 'moved'),
          readers.str(e.where, 'where')
        );
// Where a copy comes from or goes into in your books, when it names your Home head.
export const copyHead = (e: CopyWords): string =>
  e.head
    ? `${readers.num(e.moved, 'moved') < 0 ? 'Out of' : 'Back into'} your budget head for ${readers.str(e.where, 'where')}. `
    : '';
// What turns an account's balance (signed as held) into what Books shows: owed accounts show what's owed.
export const owedSign = (a: {side?: string}): 1 | -1 =>
  a.side === 'owed' ? -1 : 1;

// "2026-12-01", a day without a time, as "1 Dec".
export const isoDay = (iso: string, now = Date.now()): string =>
  day(
    new Date(
      +iso.slice(0, 4),
      +iso.slice(5, 7) - 1,
      +iso.slice(8, 10)
    ).getTime(),
    now
  );
export {localDay};

/**
 * The part of a day's words after its number: " Dec" in "1 Dec".
 *
 * @param s - The day, in words.
 * @returns What follows the day's number.
 */
const tail = (s: string): string => s.slice(s.indexOf(' '));

// The days something came in: "1 and 15 Dec", or "28 Dec and 3 Jan" across two calendar months.
const LIST = new Intl.ListFormat('en-GB', {type: 'conjunction'});
export function daysWord(days: string[], now = Date.now()): string {
  const said = days.map(d => isoDay(d, now));
  return said.every(s => tail(s) === tail(said[0]))
    ? LIST.format(said.map(s => s.slice(0, s.indexOf(' ')))) + tail(said[0])
    : LIST.format(said);
}

// A second amount's label, for something in another currency than the workspace's main one: "In Indian rupees".
export const inMain = (main: string): string =>
  `In ${currencyName(main, true)}`;

// --- entries (build.md, Step 2) -------------------------------------------------------------------------------------

export const INCOME_KINDS: Array<[key: string, label: string]> = [
  ['salary', 'Salary'],
  ['interest', 'Interest'],
  ['gain', 'Investment gain'],
  ['other', 'Other'],
];
export const incomeKind = (key: string): string =>
  INCOME_KINDS.find(k => k[0] === key)?.[1] ?? 'Income';

// "Joint savings to Travel card, dated 12 Dec", or "Interest into Joint savings, dated 11 Dec".
/** An entry, as far as its one-line summary goes. */
export type EntrySummaryIn = {
  type?: string;
  kind?: unknown;
  date?: unknown;
  accountName?: string | null;
  fromName?: string | null;
  toName?: string | null;
};

export function entrySummary(e: EntrySummaryIn): string {
  const what =
    e.type === 'income'
      ? `${incomeKind(optStr(e.kind, 'kind') ?? '')} into ${e.accountName ?? 'an account'}`
      : `${e.fromName ?? 'An account'} to ${e.toName ?? 'an account'}`;
  const date = optStr(e.date, 'date');
  return date ? `${what}, dated ${isoDay(date)}` : what;
}

// --- reconciling (build.md, Step 2) ------------------------------------------------------------------------------

// An account's line: "Balanced 7 Dec", "Changed since it balanced" (shown in the accent), or not yet.
/** An account, as far as reconciling goes. */
export type ReconcileState = {
  type?: string;
  changedSince?: boolean;
  balancedOn?: string | null;
};

export const reconcileStatus = (
  a: ReconcileState
): 'changed' | 'balanced' | 'never' =>
  a.changedSince ? 'changed' : a.balancedOn ? 'balanced' : 'never';

// Books' reconcile line (build.md, Books): of the accounts with a statement (all but cash), those that haven't balanced
// or changed since, and the latest day one balanced, for the stamp once none is left. Null with no such account.
export function toReconcile<A extends ReconcileState>(
  open: A[]
): {left: A[]; last: string} | null {
  const statement = open.filter(a => a.type !== 'cash');
  if (!statement.length) return null;
  return {
    left: statement.filter(a => reconcileStatus(a) !== 'balanced'),
    last: statement
      .map(a => a.balancedOn ?? '')
      .toSorted()
      .at(-1)!,
  };
}

// --- budget heads ------------------------------------------------------------------------------------------------

export const monthOf = (iso: string) =>
  new Date(+iso.slice(0, 4), +iso.slice(5, 7) - 1, 1).toLocaleDateString(
    'en-GB',
    {month: 'long', year: 'numeric'}
  );

// A head's month for now, as months.ts gives it (review C.1.4): a target's from what was put in before this month (or with
// refill, left), so the head form's "a month" is what the month gets. h.months: the head's months so far, if any.
/** A budget head, as far as its words go; the head's own fields (amount and the rest) are read where used. */
export type HeadWords = {
  kind: string;
  currency: string;
  minor: number;
  amount?: unknown;
  every?: unknown;
  target?: unknown;
  by?: unknown;
  refill?: unknown;
  balance?: number;
  months?: ReadonlyArray<{start: string; left: number; put: number}>;
  month?: Partial<Month> | null;
};

export function perMonth(
  h: HeadWords,
  today = localDay(),
  monthDay: Day = 1
): number {
  if (h.kind !== 'target')
    return (
      fixedMonth(
        h.kind,
        optNum(h.amount, 'amount') ?? 0,
        optNum(h.every, 'every')
      ) ?? 0
    );
  const start = monthStart(today, monthDay);
  const before = (h.months ?? []).filter(m => m.start < start).at(-1);
  return targetMonth(
    readers.num(h.target, 'target'),
    readers.str(h.by, 'by').slice(0, 7),
    before ? (h.refill ? before.left : before.put) : 0,
    start,
    monthDay
  );
}

// A month, "YYYY-MM", as its name: "December", with its year when it's a year or more away ("December 2025").
export function monthWord(ym: string, today = localDay()): string {
  const away = Math.abs(monthIndex(ym) - monthIndex(today));
  return away >= 12
    ? monthOf(ym)
    : new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 1).toLocaleDateString(
        'en-GB',
        {month: 'long'}
      );
}

const LONG = LONG_KINDS;
export const isLongTerm = (h: {kind: string}) => LONG.includes(h.kind);
// Counting what's been put in, with something spent from it: it shows what it holds as left, and what's been put in under it.
export const spentEarly = (h: HeadWords) =>
  h.kind === 'target' && !h.refill && h.balance !== h.month?.put;

// A target as its choices left it, this month: "Target by March 2029, ₹7,500.00 a month", reached, stopped, or waiting.
function targetLine(h: HeadWords, saved = true): string {
  const m: Partial<Month> = h.month ?? {};
  if (m.state === 'waiting') return 'Waiting for a choice';
  const by = `Target by ${monthOf(m.by ?? readers.str(h.by, 'by'))}`;
  if (m.state === 'stopped' || m.state === 'reached')
    return `${by}, ${m.state}`;
  const line = `${by}, ${formatAmount(m.given ?? 0, h.currency, h.minor)} a month`;
  return saved && spentEarly(h)
    ? `${line}. ${formatAmount(m.put ?? 0, h.currency, h.minor)} of ${formatAmount(m.target ?? readers.num(h.target, 'target'), h.currency, h.minor)} put in`
    : line;
}

// A Budget row's second line, with what repays it when it's over: "Monthly. January's money repays this first".
export function headLine(h: HeadWords, next: string): string {
  const line =
    h.kind === 'monthly'
      ? 'Monthly'
      : h.kind === 'target'
        ? targetLine(h)
        : `${h.kind === 'yearly' ? 'Yearly' : `Every ${optNum(h.every, 'every')} years`}, ${formatAmount(h.month?.given ?? perMonth(h), h.currency, h.minor)} a month`;
  return (h.balance ?? 0) < 0 &&
    h.month?.state !== 'stopped' &&
    h.month?.state !== 'waiting'
    ? `${line}. ${monthWord(next)}'s money repays this first`
    : line;
}

// Under a head's name on its page, after its group: "Monthly, ₹3,500.00", or a target's line.
export const headLede = (h: HeadWords): string =>
  h.kind === 'target' ? targetLine(h, false) : kindLine(h);

export function kindLine(h: HeadWords): string {
  if (h.kind === 'monthly')
    return `Monthly, ${formatAmount(readers.num(h.amount, 'amount'), h.currency, h.minor)}`;
  if (h.kind === 'yearly')
    return `Yearly, ${formatAmount(readers.num(h.amount, 'amount'), h.currency, h.minor)}`;
  if (h.kind === 'years')
    return `Every ${readers.num(h.every, 'every')} years, ${formatAmount(readers.num(h.amount, 'amount'), h.currency, h.minor)}`;
  return `Save ${formatAmount(readers.num(h.target, 'target'), h.currency, h.minor)} by ${monthOf(readers.str(h.by, 'by'))}`;
}

/** An entry, as far as its title goes; a copy of a household's entry is titled as copyTitle words it. */
export type EntryTitleIn = CopyWords & {
  type: string;
  headName?: string | null;
  loanName?: string | null;
  toName?: string | null;
  fromName?: string | null;
};

// What an entry is called in a reconcile or on an account's page.
export function entryTitle(e: EntryTitleIn): string {
  if (e.type === 'income') return incomeKind(optStr(e.kind, 'kind') ?? '');
  if (e.type === 'moved') return copyTitle(e); // a copy of a household's entry
  if (e.type === 'correction') return 'Correction';
  if (e.type === 'spend' || e.type === 'refund')
    return e.headName ?? 'A budget head';
  if (e.type === 'emi') return `EMI, ${e.loanName ?? 'a loan'}`;
  return readers.num(e.moved, 'moved') < 0
    ? `To ${e.toName ?? 'an account'}`
    : `From ${e.fromName ?? 'an account'}`;
}
