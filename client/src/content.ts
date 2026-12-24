// Content rules (protocol.md, Validity rule 4): checked by devices on every change, after decrypting it.
// The server can't read content, so it never checks these. RULES_VERSION goes into every change's envelope;
// raise it whenever these rules change (and MIN_RULES_VERSION on the server when old apps must stop writing).

import {
  fields,
  fieldsList,
  list,
  same,
  type Fields,
  type Value,
} from './wire.ts';
import {MAX_EMIS, UNITS, type Loan} from './loan.ts';
import {
  EMI_RULE_KEYS,
  EVERY_MAX,
  REPEAT_KINDS,
  WEEKENDS,
  datesOf,
  makes,
  onceFor,
  ruleEntry,
  ruleLoan,
  shift,
  weekendsOf,
} from './repeat.ts';
import {cardDays, isStatementDate} from './card.ts';
import {
  afterChoice,
  monthDays,
  monthEnd,
  monthStart,
  namedStart,
  scheduleProblem,
  targetNow,
} from './months.ts';
import {
  HOME_KIND,
  LOAN_TYPES,
  LONG_KINDS,
  MEMBER_ACCOUNT_TYPES,
  NAME_MAX,
  NOTE_MAX,
  SHARES,
} from './limits.ts';
import * as readers from './check.ts';
export {
  HOME_KIND,
  LOAN_TYPES,
  LONG_KINDS,
  MEMBER_ACCOUNT_TYPES,
  NAME_MAX,
  NOTE_MAX,
  SHARES,
};

export const RULES_VERSION = 27;

type Bytes = Uint8Array;
type FieldRule = (v: Value, rules: number) => boolean; // rules: the version the change carries
export const TYPE_MAX = 30;
// How long an invite link works, as the engine writes it and the invite sheet shows it.
export const INVITE_DAYS = 7;

const text =
  (max: number): FieldRule =>
  v =>
    typeof v === 'string' && v.trim().length > 0 && Array.from(v).length <= max;
const note: FieldRule = v =>
  typeof v === 'string' && Array.from(v).length <= NOTE_MAX; // "" clears it
const bool: FieldRule = v => typeof v === 'boolean';
const currency: FieldRule = v => typeof v === 'string' && /^[A-Z]{3}$/.test(v);
const minor: FieldRule = v =>
  Number.isInteger(v) && readers.num(v) >= 0 && readers.num(v) <= 3;
const amount: FieldRule = v => Number.isSafeInteger(v); // in the currency's smallest unit
const positive: FieldRule = v => Number.isSafeInteger(v) && readers.num(v) > 0;
const ref: FieldRule = v => v instanceof Uint8Array && v.length === 16; // another entity's id, or a user's
const oneOf =
  (keys: string[]): FieldRule =>
  v =>
    typeof v === 'string' && keys.includes(v);
const nonZero: FieldRule = v => Number.isSafeInteger(v) && v !== 0;
const refs: FieldRule = v =>
  Array.isArray(v) && v.length <= 100000 && v.every(ref);
// Version 24 (step 6, part 2): tags, lower-case words joined by hyphens (1a), up to TAG_MAX each and TAGS_MAX an entry (12b).
export const TAG_MAX = 50;
export const TAGS_MAX = 30;
// Tags' alphabet, one place for the rule and the typing (review C.2.9).
const TAG_WORD = '[\\p{Ll}\\p{Lo}\\p{Lm}\\p{M}\\p{N}]';
const TAG_RE = new RegExp(`^${TAG_WORD}+(-${TAG_WORD}+)*$`, 'u');
const NOT_TAG = new RegExp(`[^${TAG_WORD.slice(1, -1)}-]`, 'gu');
export const isTag = (v: unknown): v is string =>
  typeof v === 'string' && Array.from(v).length <= TAG_MAX && TAG_RE.test(v);
// A tag as typed (1a): lower case, spaces as hyphens, other marks dropped, at most TAG_MAX characters; "" if none's left.
export function normTag(s: string): string {
  const t = s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(NOT_TAG, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return Array.from(t).slice(0, TAG_MAX).join('').replace(/-$/, '');
}
// Typed tags, split on commas, semicolons or spaces after a "#": each normalised, once, in order (an import's column too).
export const splitTags = (s: string): string[] => [
  ...new Set(
    s
      .split(/[;,]|\s+#|^#/)
      .map(x => normTag(x))
      .filter(Boolean)
  ),
];
const tagList: FieldRule = v =>
  Array.isArray(v) &&
  v.length <= TAGS_MAX &&
  v.every(isTag) &&
  new Set(v).size === v.length;
const date: FieldRule = v => {
  const m = typeof v === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return (
    d.getUTCFullYear() === +m[1] &&
    d.getUTCMonth() === +m[2] - 1 &&
    d.getUTCDate() === +m[3]
  );
};

// An account's fixed types; "own" is one the user named (own_type), held or owed (owed). A new type needs a new version.
export const ACCOUNT_TYPES = [
  'savings',
  'current',
  'card',
  'cash',
  'wallet',
  'deposit',
  'pf',
  'mf',
  'own',
];
// Accounts Books counts as owed: cards, loans taken, and your own type when marked owed.
export const owes = (type: string, owed: boolean): boolean =>
  type === 'card' || type === 'loan_taken' || (type === 'own' && owed);
const accountType: FieldRule = (v, rules) =>
  typeof v === 'string' &&
  (ACCOUNT_TYPES.includes(v) || (rules >= 5 && LOAN_TYPES.includes(v)));
const whole =
  (min: number, max: number): FieldRule =>
  v =>
    Number.isInteger(v) && readers.num(v) >= min && readers.num(v) <= max;
const unit = oneOf(UNITS);
// A loan's terms (loan.ts, Segment): one set from each EMI it changed at, the first from EMI 1. Shape and ranges only:
// the plan copes with anything these allow.
const SEGMENT: Record<string, FieldRule> = {
  from: whole(1, MAX_EMIS),
  rate: whole(0, 100_000_000),
  rate_per: unit,
  every: whole(1, 1000),
  every_unit: unit,
  split: oneOf(['p', 'c']),
  emi: positive,
  emis: whole(1, MAX_EMIS),
};
const segment = (v: Value, rules: number): boolean => {
  if (!isMap(v)) return false;
  const keys = Object.keys(v);
  const compound = v.split === 'c';
  if (keys.length !== Object.keys(SEGMENT).length + (compound ? 1 : 0))
    return false;
  if (compound && !whole(0, 1e14)(v.period_rate, rules)) return false;
  return keys.every(k =>
    k === 'period_rate'
      ? compound
      : Object.hasOwn(SEGMENT, k) && SEGMENT[k](v[k], rules)
  );
};
const terms: FieldRule = (v, rules) => {
  if (!Array.isArray(v) || v.length > 100 || !v.every(s => segment(s, rules)))
    return false;
  const t = v.map(s => ({
    from: readers.num(fields(s).from),
    emis: readers.num(fields(s).emis),
  }));
  return t.every((s, i) =>
    i === 0
      ? s.from === 1
      : s.from > t[i - 1].from && s.from < t[i - 1].from + t[i - 1].emis
  );
};
export const INCOME_KINDS = ['salary', 'interest', 'gain', 'other'];
// A bank's file (version 12): amounts in two columns (out, in), one signed column, or one column with Dr/Cr beside it.
export const AMOUNT_LAYOUTS = ['two', 'signed', 'drcr'];
export const COLUMN_KEYS = [
  'date',
  'out',
  'in',
  'amount',
  'drcr',
  'note',
  'tags',
]; // tags: version 24 (14a)
export const COLUMNS_NEEDED: Record<string, string[]> = {
  two: ['out', 'in'],
  signed: ['amount'],
  drcr: ['amount', 'drcr'],
};
export const DATE_FORMATS = ['dmy', 'mdy', 'ymd'];
// A budget group's colours (version 7): neutral and design.md's 24. Kept here, since a new one needs a new version.
export const GROUP_COLOURS = [
  'neutral',
  'crimson',
  'red',
  'tomato',
  'orange',
  'amber',
  'gold',
  'yellow',
  'lime',
  'leaf',
  'green',
  'emerald',
  'jade',
  'teal',
  'cyan',
  'sky',
  'azure',
  'blue',
  'cobalt',
  'indigo',
  'violet',
  'purple',
  'plum',
  'magenta',
  'pink',
];
export const HEAD_KINDS = ['monthly', 'yearly', 'years', 'target'];
const isMap = (x: Value): x is Fields =>
  typeof x === 'object' &&
  x !== null &&
  !Array.isArray(x) &&
  !(x instanceof Uint8Array);
const count: FieldRule = v => Number.isSafeInteger(v) && readers.num(v) >= 0; // 0: none (a field stays once set)
// Members' parts, each member once, adding up to SHARES ([]: none).
const shares: FieldRule = (v, rules) =>
  Array.isArray(v) &&
  v.length <= 100 &&
  v.every(
    x =>
      isMap(x) &&
      Object.keys(x).length === 2 &&
      ref(x.member, rules) &&
      whole(1, SHARES)(x.part, rules)
  ) &&
  (v.length === 0 ||
    fieldsList(v).reduce((sum, x) => sum + readers.num(x.part), 0) ===
      SHARES) &&
  new Set(v.map(x => hexOf(readers.bytes(fields(x).member)))).size === v.length;
// A head's own shares when members change (version 9): from a day on, as Home's ratio is.
const reshared: FieldRule = (v, rules) =>
  Array.isArray(v) &&
  v.length <= 100 &&
  v.every(
    x =>
      isMap(x) &&
      Object.keys(x).length === 2 &&
      date(x.from, rules) &&
      shares(x.shares, rules) &&
      list(x.shares).length > 0
  );
// A month's share (version 9): each of the household's heads by name, and your part of it.
const shareHeads: FieldRule = (v, rules) =>
  Array.isArray(v) &&
  v.length <= 100 &&
  v.every(
    x =>
      isMap(x) &&
      Object.keys(x).length === 2 &&
      text(NAME_MAX)(x.name, rules) &&
      count(x.amount, rules)
  );

// Home's ratio: members' parts from a day on, the days in order. Only ever added to; a race for the same day loses as already set.
const ratio: FieldRule = (v, rules) =>
  Array.isArray(v) &&
  v.length <= 100 &&
  v.every(
    x =>
      isMap(x) &&
      Object.keys(x).length === 2 &&
      date(x.from, rules) &&
      shares(x.shares, rules) &&
      list(x.shares).length > 0
  ) &&
  v.every(
    (x, i) =>
      i === 0 ||
      readers.str(fields(x).from) > readers.str(fields(v[i - 1]).from)
  );
// Expected income (version 8): an amount in the main currency each month from a month's first day, the days in order. Only added to.
const expected: FieldRule = (v, rules) =>
  Array.isArray(v) &&
  v.length <= 100 &&
  v.every(
    x =>
      isMap(x) &&
      Object.keys(x).length === 2 &&
      date(x.from, rules) &&
      positive(x.amount, rules)
  ) &&
  v.every(
    (x, i) =>
      i === 0 ||
      readers.str(fields(x).from) > readers.str(fields(v[i - 1]).from)
  );
// Version 20: what a draft or model holds for a budget head; a draft's may also hold a target's answer and a note (10a).
const answer: FieldRule = (v, rules) =>
  (isMap(v) && !Object.keys(v).length) ||
  (isMap(v) &&
    CHOICES.includes(readers.str(v.choice)) &&
    (v.choice === 'raise' ? positive(v.target, rules) : !('target' in v)) &&
    (v.choice === 'more_time' || (v.choice === 'raise' && 'by' in v)
      ? date(v.by, rules)
      : !('by' in v)) &&
    Object.keys(v).length === 1 + +('target' in v) + +('by' in v));
const PLAN: Record<string, FieldRule> = {
  amount: (v, r) => count(v, r),
  every: (v, r) => v === 0 || whole(2, 50)(v, r),
  target: (v, r) => count(v, r),
  by: (v, r) => v === '' || date(v, r),
  shares: (v, r) => shares(v, r),
  amount_main: (v, r) => count(v, r),
  note: (v, r) => note(v, r),
  answer,
  paused: (v, r) => r >= 21 && bool(v, r),
  stop: (v, r) => r >= 21 && stopRule(v, r), // version 21 (step 5, part 2)
};
// The values a plan holds, which drafts and models carry, from PLAN (review C.2.4); each one's empty value.
export const PLAN_KEYS = Object.keys(PLAN).filter(
  k => !['note', 'answer', 'stop'].includes(k)
);
export const PLAN_EMPTY: Fields = {
  amount: 0,
  every: 0,
  target: 0,
  by: '',
  shares: [],
  amount_main: 0,
  paused: false,
};
function planFields(
  optional: boolean
): Record<string, {rule: FieldRule; optional: boolean}> {
  return Object.fromEntries(
    Object.entries(PLAN).map(([k, rule]) => [k, {rule, optional}])
  );
}
const plan: FieldRule = (v, rules) =>
  isMap(v) &&
  Object.entries(v).every(
    ([k, x]) => Object.hasOwn(PLAN, k) && PLAN[k](x, rules)
  );
const planHeads: FieldRule = (v, rules) =>
  isMap(v) &&
  Object.keys(v).length <= 2000 &&
  Object.entries(v).every(
    ([k, x]) => /^[0-9a-f]{32}$/.test(k) && plan(x, rules)
  );
// Version 21: a head stopping from a model's month (5a, 6a, 8b): merged into one head, split among others by parts of
// SHARES (2a, PR 2), or closed.
export const STOPS = ['merge', 'split', 'close'];
const stopRule: FieldRule = (v, rules) =>
  (isMap(v) && !Object.keys(v).length) ||
  (isMap(v) &&
    STOPS.includes(readers.str(v.how)) &&
    Object.keys(v).length === (v.how === 'close' ? 1 : 2) &&
    (v.how === 'close' ||
      (Array.isArray(v.into) &&
        v.into.length >= 1 &&
        v.into.length <= 20 &&
        (v.how === 'split' || v.into.length === 1) &&
        v.into.every(
          x =>
            isMap(x) &&
            Object.keys(x).length === 2 &&
            ref(x.head, rules) &&
            whole(1, SHARES)(x.part, rules)
        ) &&
        fieldsList(v.into).reduce((t, x) => t + readers.num(x.part), 0) ===
          SHARES &&
        new Set(v.into.map(x => hexOf(readers.bytes(fields(x).head)))).size ===
          v.into.length)));
// Version 22 (step 5, part 3): a what-if scenario's places (15a): each a head, group or account, with an amount (in the
// main currency: 8a), a part of the income in SHARES, or the rest (6a, PR 3); one place each, the rest at most once.
const PLACE_REFS = ['head', 'group', 'account'];
const isPlace = (x: Value, rules: number) =>
  isMap(x) &&
  Object.keys(x).length === 2 &&
  PLACE_REFS.filter(k => k in x).length === 1 &&
  PLACE_REFS.every(k => !(k in x) || ref(x[k], rules)) &&
  (('amount' in x && count(x.amount, rules)) ||
    ('part' in x && whole(1, SHARES)(x.part, rules)) ||
    ('rest' in x && x.rest === true));
const places: FieldRule = (v, rules) =>
  Array.isArray(v) &&
  v.length <= 60 &&
  v.every(x => isPlace(x, rules)) &&
  v.filter(x => fields(x).rest).length <= 1 &&
  new Set(
    v.map(x =>
      PLACE_REFS.map(k =>
        fields(x)[k] ? `${k}:${hexOf(readers.bytes(fields(x)[k]))}` : ''
      ).join('')
    )
  ).size === v.length;
function placeProblem(items: Fields[], ctx: Context): string | null {
  for (const x of items) {
    if (x.head) {
      const h = ctx.head(readers.bytes(x.head));
      if (!h || h.deleted || h.fields.kind === HOME_KIND) return 'no_head';
    } else if (x.group) {
      const g = ctx.group(readers.bytes(x.group));
      if (!g || g.deleted) return 'no_group';
    } else {
      const a = ctx.account(readers.bytes(x.account));
      if (!a || a.deleted) return 'no_account';
    }
  }
  return null;
}

// The heads a stop names: live, not Home, not itself, in its currency.
function stopProblem(
  stop: Fields | undefined,
  head: Bytes,
  ctx: Context
): string | null {
  if (!stop?.into) return null;
  const from = ctx.head(head);
  for (const x of fieldsList(stop.into)) {
    const h = ctx.head(readers.bytes(x.head));
    if (
      !h ||
      h.deleted ||
      h.fields.kind === HOME_KIND ||
      sameId(readers.bytes(x.head), head)
    )
      return 'no_head';
    if (h.fields.currency !== from?.fields.currency) return 'bad_field';
  }
  return null;
}
// Version 23 (step 5, part 4): the month's day from a month on ("YYYY-MM"), a day or the last working day; and months
// started early, each on a day before its planned start. Oldest first, a month once.
const ym = (v: Value) =>
  typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const ascending = (items: Fields[], k: string) =>
  items.every(
    (x, i) => i === 0 || readers.str(items[i - 1][k]) < readers.str(x[k])
  );
const daySets: FieldRule = (v, rules) =>
  Array.isArray(v) &&
  v.length <= 120 &&
  ascending(fieldsList(v), 'from') &&
  v.every(
    x =>
      isMap(x) &&
      Object.keys(x).length === 2 &&
      ym(x.from) &&
      (x.rule === 'last_working' || ('day' in x && whole(1, 31)(x.day, rules)))
  );
const earlyStarts: FieldRule = (v, rules) =>
  Array.isArray(v) &&
  v.length <= 400 &&
  ascending(fieldsList(v), 'month') &&
  v.every(
    x =>
      isMap(x) &&
      Object.keys(x).length === 2 &&
      ym(x.month) &&
      date(x.on, rules)
  );
const changedList: FieldRule = v =>
  Array.isArray(v) &&
  v.length <= 2000 &&
  v.every(
    x => typeof x === 'string' && /^([0-9a-f]{32}|expected|ratio)$/.test(x)
  );
const fromHexId = (h: string): Bytes =>
  Uint8Array.from(h.match(/../g)!.map(b => parseInt(b, 16)));
const isMonthStart = (d: string, ctx: Context): boolean => {
  const w = ctx.workspace();
  return w?.month_day !== undefined && monthStart(d, monthDays(w)) === d;
};

// A target's choices, when it's reached or its month passes short (build.md, Targets' choices): month is the first day of the month
// each was asked for; raise has a new target, and may have a new month; more_time has a new month.
export const CHOICES = ['pause', 'raise', 'stop', 'rest', 'more_time'];
const choices: FieldRule = (v, rules) =>
  Array.isArray(v) &&
  v.length <= 500 &&
  v.every(
    x =>
      isMap(x) &&
      date(x.month, rules) &&
      CHOICES.includes(readers.str(x.choice)) &&
      (x.choice === 'raise' ? positive(x.target, rules) : !('target' in x)) &&
      (x.choice === 'more_time' || (x.choice === 'raise' && 'by' in x)
        ? date(x.by, rules)
        : !('by' in x)) &&
      Object.keys(x).length === 2 + +('target' in x) + +('by' in x)
  );
// The accounts a member lets a household use (version 6), on their profile: each id is their personal account's.
const SHARED: Record<string, FieldRule> = {
  id: ref,
  name: text(NAME_MAX),
  currency,
  minor,
  opened: date,
  stopped: bool,
};
const shared: FieldRule = (v, rules) =>
  Array.isArray(v) &&
  v.length <= 100 &&
  v.every(
    x =>
      isMap(x) &&
      Object.keys(x).length === Object.keys(SHARED).length &&
      Object.keys(x).every(
        k => Object.hasOwn(SHARED, k) && SHARED[k](x[k], rules)
      )
  ) &&
  new Set(v.map(x => hexOf(readers.bytes(fields(x).id)))).size === v.length;

// A saved view's pages, and who sees it (version 24).
const VIEW_PATH = /^\/(|analytics\/(wide|over|pivot|trends(\/[0-9a-f]{32})?))$/;
export const SQL_PATH = '/analytics/sql'; // version 26: a saved query, its SQL in query (step 6, part 4)
export const SQL_MAX = 8000;
export const VAR_TYPES = ['text', 'number', 'date'];
const VAR_SPEC: Record<string, FieldRule> = {
  name: v => typeof v === 'string' && /^[a-z_][a-z0-9_]{0,39}$/.test(v),
  type: oneOf(VAR_TYPES),
  default: v => typeof v === 'string' && v.length <= 200,
};
const sqlVars: FieldRule = (v, rules) =>
  Array.isArray(v) &&
  v.length <= 20 &&
  v.every(
    x =>
      isMap(x) &&
      'name' in x &&
      'type' in x &&
      Object.keys(x).every(
        k => Object.hasOwn(VAR_SPEC, k) && VAR_SPEC[k](x[k], rules)
      )
  ) &&
  new Set(v.map(x => fields(x).name)).size === v.length;
export const VIEW_WHO = ['me', 'all', 'roles', 'members'];

// Version 25 (step 6, part 3): exports, the reminder's snoozes, and automated exports' settings (kept, not run).
export const EXPORT_KINDS = ['csv', 'json', 'db'];
export const AUTO_EVERY = ['off', 'week', 'month'];
export const AUTO_TO = ['download', 'folder', 'bucket'];
export const MY_EXPORTS_MAX = 400;
const fieldsOf =
  (spec: Record<string, FieldRule>, need: string[]): FieldRule =>
  (v, rules) =>
    isMap(v) &&
    need.every(k => k in v) &&
    Object.keys(v).every(k => Object.hasOwn(spec, k) && spec[k](v[k], rules));
const listOf =
  (item: FieldRule, max: number, key?: string): FieldRule =>
  (v, rules) =>
    Array.isArray(v) &&
    v.length <= max &&
    v.every(x => item(x, rules)) &&
    (!key ||
      new Set(v.map(x => hexOf(readers.bytes(fields(x)[key])))).size ===
        v.length);
const autoExport = fieldsOf({every: oneOf(AUTO_EVERY), to: oneOf(AUTO_TO)}, [
  'every',
  'to',
]);
// Yours, in your personal workspace: your exports of any workspace, newest last; each workspace's reminder snoozed or off;
// and your own automated exports' settings for each.
const myExports = listOf(
  fieldsOf({workspace: ref, kind: oneOf(EXPORT_KINDS), day: date}, [
    'workspace',
    'kind',
    'day',
  ]),
  MY_EXPORTS_MAX
);
const exportRemind = listOf(
  (x, r) =>
    fieldsOf({workspace: ref, until: count, off: v => v === true}, [
      'workspace',
    ])(x, r) && 'until' in fields(x) !== 'off' in fields(x),
  1000,
  'workspace'
);
const myAuto = listOf(
  (x, r) =>
    fieldsOf({workspace: ref, every: oneOf(AUTO_EVERY), to: oneOf(AUTO_TO)}, [
      'workspace',
      'every',
      'to',
    ])(x, r),
  1000,
  'workspace'
);

// since: the rules version that brought it. optional: a create may leave it out (a number: from that version on).
// fixed: set at create, never changed. once: may be added later, then never changed.
type Field = {
  rule: FieldRule;
  since?: number;
  optional?: boolean | number;
  fixed?: boolean;
  once?: boolean;
};

// The rest of the workspace as this change finds it (the log applies in seq order), for rules across entities.
export type Context = {
  account(id: Bytes): {fields: Fields; deleted: boolean} | null;
  moved(account: Bytes): number; // what its live entries add to its starting balance
  firstEntry(account: Bytes): string | null; // the earliest date of its live entries
  isMember(user: Bytes): boolean;
  entry(id: Bytes): {type: string; fields: Fields} | null; // a live entry, of any entry type
  member(id: Bytes): {owner: Bytes; fields: Fields} | null; // a member's account the household can use (version 6)
  members(): Bytes[]; // current members' user ids
  workspace(): Fields | null; // the workspace's own record
  group(id: Bytes): {fields: Fields; deleted: boolean} | null; // version 7
  head(id: Bytes): {fields: Fields; deleted: boolean} | null;
  headUsed(id: Bytes): boolean; // a live spend, refund or move names it
  groupHasHeads(id: Bytes): boolean; // a live budget head is in it
  leftover(month: string): boolean; // version 8: a month's leftover already has its account
  homeHead(household: Bytes, currency: string): Bytes | null; // version 9: your live Home head for a household and currency
  share(head: Bytes, month: string): boolean; // version 9: a month's share for that Home head is already written
  held(head: Bytes, account: Bytes): boolean; // version 10: a live starting amount for that head and account
  holds(account: Bytes, rules: number): boolean; // version 10: it holds, or is owed, something for some head (foldHoldings)
  headNamed(head: Bytes): boolean; // version 10: a live transfer or starting amount names it
  emiFor(loan: Bytes, due: string): Bytes | null; // version 11: the live EMI paying that loan's EMI due that day
  importRec(id: Bytes): Fields | null; // version 12: an import's record
  columnsFor(account: Bytes): Bytes | null; // version 12: the record of how an account's bank files are read
  author: Bytes | null; // version 16: who wrote the change (null: not known, such as before writing)
  isEarner(user: Bytes): boolean; // version 16: a current member with the earner role
  settles(transfer: Bytes): boolean; // version 16: a live settling names that transfer
  may(user: Bytes, type: string): boolean; // version 17: the member's role may add that type
  rule(id: Bytes): {fields: Fields; deleted: boolean} | null; // version 17: a recurring rule
  due(id: Bytes): Fields | null; // version 17: an occurrence waiting for a yes
  occurrenceId(rule: Bytes, due: string, tag: 'entry' | 'due'): Bytes; // version 17: derived from the rule and the date
  statementId(account: Bytes, date: string): Bytes; // version 19: a card's statement, derived from the card and its date
  draftHeadId(draft: Bytes, head: Bytes): Bytes; // version 20: a budget head's plan in a draft, derived from both
};

type EntityRule = {
  since: number;
  fields: Record<string, Field>;
  deletable: boolean;
  entityIdIs?: 'workspace'; // the entity id must be the workspace's own id
  // On the entity as a change leaves it (now; null once deleted) and as it found it (was; null on create).
  check?: (
    now: Fields | null,
    was: Fields | null,
    id: Bytes,
    ctx: Context,
    sent: Fields,
    rules: number,
    restoring?: boolean
  ) => string | null;
};

// Entries: what moves an account's balance, each one covered by effects(). Of them, those a member adds by hand: someone
// else changing one tells whoever added it, the server's alert too (protocol.md, Push notifications; the rule vectors).
export const ENTRY_TYPES = [
  'transfer',
  'income',
  'correction',
  'moved',
  'spend',
  'refund',
  'emi',
];
export const ALERTED_ENTRY_TYPES = [
  'transfer',
  'income',
  'spend',
  'refund',
  'emi',
];
// Version 15: what a `restore` can bring back once deleted (step 4, part 1).
// Version 18: the reminders each person can turn off (step 4, part 4); cards come with their dates.
export const REMIND_KINDS = ['waiting', 'day_before', 'emi', 'card', 'export']; // card: version 19; export: 25
export const RESTORABLE = [
  'transfer',
  'income',
  'spend',
  'refund',
  'emi',
  'head',
  'group',
  'debt',
  'settle',
  'rule',
]; // debts: 16; rules: 17

// The accounts an entry touches, and what it adds to each.
export function effects(type: string, e: Fields): Array<[Bytes, number]> {
  if (type === 'transfer')
    return [
      [readers.bytes(e.from), -sideAmount(e, 'from')],
      [readers.bytes(e.to), sideAmount(e, 'to')],
    ];
  if (
    type === 'income' ||
    type === 'correction' ||
    type === 'moved' ||
    type === 'refund'
  )
    return [[readers.bytes(e.account), readers.num(e.amount)]];
  if (type === 'spend')
    return [[readers.bytes(e.account), -readers.num(e.amount)]];
  if (type === 'emi')
    return emiPaid(e)
      ? [
          [readers.bytes(e.account), -readers.num(e.amount)],
          [readers.bytes(e.loan), readers.num(e.principal)],
        ]
      : [
          [readers.bytes(e.account), readers.num(e.amount)],
          [readers.bytes(e.loan), -readers.num(e.principal)],
        ];
  return [];
}
// The accounts an entry names, for the types effects() covers; a field not set yet (a change replayed from the
// start) is left out.
export function accountsNamed(type: string, e: Fields): Bytes[] {
  const keys =
    type === 'transfer'
      ? ['from', 'to']
      : type === 'emi'
        ? ['account', 'loan']
        : ['income', 'correction', 'moved', 'refund', 'spend'].includes(type)
          ? ['account']
          : [];
  return keys.map(k => e[k]).filter(v => v instanceof Uint8Array);
}
// An EMI (version 11) on a loan taken is paid, and names a budget head; one on a loan given is received, and names none.
export const emiPaid = (e: Fields): boolean => e.head !== undefined;
export const emiInterest = (e: Fields): number =>
  readers.num(e.amount) - readers.num(e.principal);

// The budget heads a spend, refund or move touches, and what it adds to each, in each head's currency (version 7).
export function headEffects(type: string, e: Fields): Array<[Bytes, number]> {
  if (type === 'moved')
    return e.head
      ? [
          [
            readers.bytes(e.head),
            e.amount_head
              ? Math.sign(readers.num(e.amount)) * readers.num(e.amount_head)
              : readers.num(e.amount),
          ],
        ]
      : [];
  if (type === 'spend' && e.head === undefined) return []; // imported, no budget head yet (version 12)
  if (!['spend', 'emi', 'refund', 'move'].includes(type)) return [];
  if (type === 'emi' && !emiPaid(e)) return [];
  const n = readers.num(e.amount_head || e.amount);
  if (type === 'spend' || (type === 'emi' && emiPaid(e)))
    return [[readers.bytes(e.head), -n]];
  if (type === 'refund') return [[readers.bytes(e.head), n]];
  if (type !== 'move') return [];
  const out: Array<[Bytes, number]> = [];
  if (e.from) out.push([readers.bytes(e.from), -n]);
  if (e.to) out.push([readers.bytes(e.to), n]);
  return out;
}
// What an entry adds to what an account holds for a long-term head (version 10), on accounts that can hold one: the
// workspace's own, in the head's currency, not owing (canHold). A transfer naming a head moves it; a spend or refund on one
// from such an account takes it out or puts it back; a starting amount puts it there.
export const canHold = (
  a: Fields | undefined,
  head: Fields | undefined
): boolean =>
  !!a &&
  !!head &&
  a.currency === head.currency &&
  !owes(readers.str(a.type), a.owed === true) &&
  !LOAN_TYPES.includes(readers.str(a.type));
export function heldEffects(
  type: string,
  e: Fields,
  account: (id: Bytes) => Fields | undefined,
  head: (id: Bytes) => Fields | undefined
): Array<[Bytes, Bytes, number]> {
  const h = readers.opt(readers.bytes)(e.head);
  const hf = h && head(h);
  if (!h || !hf || !LONG_KINDS.includes(readers.str(hf.kind))) return [];
  const sides: Array<[Bytes, number]> =
    type === 'held'
      ? [[readers.bytes(e.account), readers.num(e.amount)]]
      : type === 'spend' ||
          type === 'refund' ||
          type === 'emi' ||
          type === 'transfer'
        ? effects(type, e)
        : [];
  return sides
    .filter(([a]) => canHold(account(a), hf))
    .map(([a, n]) => [a, h, n]);
}
const sameId = (a: Bytes, b: Bytes) =>
  a.length === b.length && a.every((x, i) => x === b[i]);
const hexOf = (b: Bytes) =>
  Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

// What each account holds for each long-term head (version 10; protocol.md), keyed account hex + head hex; below zero, the
// head owes it. By date, `held` first: a transfer takes from an account at most what it holds for the head, the rest not
// having been anywhere yet; a spend may take more (13b). Same-day entries: from version 14 by their place in the log (seq;
// unsent last), before that by kind in HELD_ORDER (review A.4). `applied` is each entry's effect as counted.
export const HELD_ORDER = ['held', 'transfer', 'spend', 'refund', 'emi'];
export type HeldItem = {type: string; fields: Fields; seq: number};
/**
 * A kind's place among same-day entries before version 14.
 * @param t - The entry's type.
 * @returns Its index in HELD_ORDER.
 */
const rank = (t: string) => HELD_ORDER.indexOf(t);
export type Holdings = Map<string, number> & {
  applied: Array<{date: string; type: string; head: string; n: number}>;
};
export function foldHoldings(
  items: HeldItem[],
  account: (id: Bytes) => Fields | undefined,
  head: (id: Bytes) => Fields | undefined,
  rules: number
): Holdings {
  const out: Holdings = Object.assign(new Map<string, number>(), {
    applied: [],
  });
  const dated = items.map(x => ({
    ...x,
    date: x.type === 'held' ? '' : readers.str(x.fields.date),
  }));
  dated.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (rules >= 14 ? a.seq - b.seq : rank(a.type) - rank(b.type))
  );
  for (const {type, fields: entryFields, date: day} of dated)
    for (const [a, h, n] of heldEffects(type, entryFields, account, head)) {
      const k = hexOf(a) + hexOf(h);
      const was = out.get(k) ?? 0;
      const m =
        type === 'transfer' && n < 0 ? -Math.min(-n, Math.max(0, was)) : n;
      out.set(k, was + m);
      out.applied.push({date: day, type, head: hexOf(h), n: m});
    }
  return out;
}

// A member's account is closed to the household once they stop sharing it, or aren't a member.
export const memberAccountClosed = (
  accountFields: Fields,
  ownerIsMember: boolean
): boolean => accountFields.stopped === true || !ownerIsMember;

// An account an entry names: the workspace's own, or a member's.
function find(
  ctx: Context,
  id: Bytes
): {fields: Fields; deleted: boolean; member?: true} | null {
  const m = ctx.member(id);
  if (!m) return ctx.account(id);
  return {
    fields: {
      ...m.fields,
      closed: memberAccountClosed(m.fields, ctx.isMember(m.owner)),
    },
    deleted: false,
    member: true,
  };
}

// Entries on open accounts only, dated from each account's starting day.
// Stricter account rules depend on entries, which only version 3 apps make, so they hold whatever version a change carries.
const entry =
  (type: string) =>
  (
    now: Fields | null,
    was: Fields | null,
    id: Bytes,
    ctx: Context,
    sent: Fields,
    rules: number
  ): string | null => {
    // A transfer that settles a debt (version 16) keeps its money and accounts until the settling goes; settlings exist only
    // from version 16, so this holds whatever version a change carries.
    if (
      type === 'transfer' &&
      was &&
      (!now || ['from', 'to', 'amount', 'amount_to'].some(k => k in sent)) &&
      ctx.settles(id)
    )
      return 'settles_debt';
    for (const [a] of was ? effects(type, was) : [])
      if (find(ctx, a)?.fields.closed === true) return 'account_closed'; // its balance would change
    if (!now) return null;
    if (
      type === 'transfer' &&
      sameId(readers.bytes(now.from), readers.bytes(now.to))
    )
      return 'same_account';
    const accounts = effects(type, now).map(([a]) => find(ctx, a));
    for (const a of accounts) {
      if (!a || a.deleted) return 'no_account';
      if (a.fields.closed === true) return 'account_closed';
      if (readers.str(now.date) < readers.str(a.fields.opened))
        return 'before_start';
    }
    // A member's account takes transfers, with one of the household's own accounts on the other side, and from version 9
    // the household's spends and refunds.
    const takes =
      type === 'transfer'
        ? !accounts.every(a => a!.member)
        : rules >= 9 && (type === 'spend' || type === 'refund');
    if (accounts.some(a => a!.member) && !takes) return 'member_account';
    if (type === 'transfer') {
      const p = pair(
        needsSecond(accounts[0]!.fields.currency, accounts[1]!.fields.currency),
        now.amount_to
      ); // one currency, one amount
      if (p) return p;
    }
    if (
      type === 'income' &&
      (!was || 'whose' in sent) &&
      !ctx.isMember(readers.bytes(now.whose))
    )
      return 'not_member';
    if (!was && now.import !== undefined) {
      // version 12: added by an import that isn't undone, into one of its accounts
      const i = ctx.importRec(readers.bytes(now.import));
      if (!i || i.undone !== undefined) return 'no_import';
      if (
        !effects(type, now).some(([a]) =>
          readers.listOf(i.accounts, readers.bytes).some(b => sameId(a, b))
        )
      )
        return 'bad_field';
    }
    return null;
  };

// Two currencies, two amounts (review C.1.2): the screens ask these, so they ask for what the rules want.
export const needsSecond = (entryCurrency: unknown, other: unknown): boolean =>
  entryCurrency !== other;
export const needsMain = (
  entryCurrency: unknown,
  main: unknown
): main is string =>
  typeof main === 'string' && main !== '' && entryCurrency !== main;
// A second amount that's needed is there, and one that isn't needed isn't (0: none). One rule, written once (C.2.5).
const pair = (need: boolean, second: Value | undefined): string | null => {
  const has = (readers.opt(readers.num)(second) ?? 0) > 0;
  return need && !has ? 'missing_field' : !need && has ? 'bad_field' : null;
};

// What an entry moves on one of its sides: a transfer's "to" side in to's currency when they differ (review C.2.13).
export const sideAmount = (e: Fields, side: string): number =>
  side === 'to'
    ? readers.opt(readers.num)(e.amount_to) || readers.num(e.amount)
    : readers.num(e.amount);

// Debts between members (version 16). paid_by paid for paid_for, who owes it; a settling is paid_by paying paid_to back.
const DEBT: Record<string, Field> = {
  paid_by: {rule: ref, fixed: true},
  paid_for: {rule: ref, fixed: true},
  amount: {rule: positive},
  currency: {rule: currency, fixed: true},
  minor: {rule: minor, fixed: true},
  date: {rule: date},
  note: {rule: note, optional: true},
  batch: {rule: ref, optional: true, fixed: true},
  recorded_by: {rule: ref, fixed: true},
};
const SETTLE: Record<string, Field> = {
  paid_by: {rule: ref, fixed: true},
  paid_to: {rule: ref, fixed: true},
  amount: {rule: positive},
  currency: {rule: currency, fixed: true},
  minor: {rule: minor, fixed: true},
  date: {rule: date},
  note: {rule: note, optional: true},
  transfer: {rule: ref, optional: true, fixed: true},
  recorded_by: {rule: ref, fixed: true},
};
// Two different people; a new debt names current members only. Anyone who may add one records a debt between any two
// members (10a); whoever recorded it, either person, or an earner changes or deletes it (5a); a settling is made by one
// of its two people or an earner (4a).
const between =
  (other: string) =>
  (
    now: Fields | null,
    was: Fields | null,
    id: Bytes,
    ctx: Context,
    sent: Fields,
    rules: number,
    restoring = false
  ): string | null => {
    const x = (now ?? was)!;
    const by = ctx.author;
    const party = (u: Bytes | null) =>
      !!u &&
      [x.paid_by, x[other], ...(was || restoring ? [x.recorded_by] : [])].some(
        y => sameId(readers.bytes(y), u)
      );
    const limited = other === 'paid_to' || was !== null; // a new or restored debt: anyone who may add one
    if (limited && by && !party(by) && !ctx.isEarner(by)) return 'not_allowed';
    if (!now) return null;
    if (!was) {
      if (by && !restoring && !sameId(readers.bytes(now.recorded_by), by))
        return 'bad_field'; // a restore keeps who recorded it
      if (sameId(readers.bytes(now.paid_by), readers.bytes(now[other])))
        return 'same_member';
      if (
        other === 'paid_for' &&
        (!ctx.isMember(readers.bytes(now.paid_by)) ||
          !ctx.isMember(readers.bytes(now.paid_for)))
      )
        return 'not_member';
    }
    if (other === 'paid_to' && now.transfer !== undefined) {
      // as much as the transfer moved, in its currency
      const t = ctx.entry(readers.bytes(now.transfer));
      if (!t || t.type !== 'transfer') return 'no_transfer';
      const from = find(ctx, readers.bytes(t.fields.from));
      if (
        t.fields.amount !== now.amount ||
        from?.fields.currency !== now.currency
      )
        return 'bad_field';
    }
    return null;
  };

// Version 24 (16a): a transfer with neither side in the main currency says what it is in it.
function transferMain(
  now: Fields,
  was: Fields | null,
  ctx: Context,
  sent: Fields,
  rules: number,
  restoring: boolean
): string | null {
  if (
    !asksMain(now, was, sent, rules, restoring, ['from', 'to', 'amount_main'])
  )
    return null;
  const main = ctx.workspace()?.currency;
  const [a, b] = [now.from, now.to].map(
    x => find(ctx, readers.bytes(x))!.fields.currency
  );
  return pair(needsMain(a, main) && needsMain(b, main), now.amount_main);
}

// A spend or refund (version 7): an entry on one account, against one live budget head, with both amounts when their currencies differ.
const onHead =
  (type: string) =>
  (
    now: Fields | null,
    was: Fields | null,
    id: Bytes,
    ctx: Context,
    sent: Fields,
    rules: number,
    restoring = false
  ): string | null => {
    const problem = entry(type)(now, was, id, ctx, sent, rules);
    if (problem || !now) return problem;
    if (now.head === undefined) {
      // version 12: only an imported spend waits for its budget head
      if (type !== 'spend' || now.import === undefined) return 'missing_field';
      return now.amount_head !== undefined || now.amount_main !== undefined
        ? 'bad_field'
        : null;
    }
    const h = ctx.head(readers.bytes(now.head));
    if (!h || h.deleted) return 'no_head';
    const accountCurrency = find(ctx, readers.bytes(now.account))!.fields
      .currency;
    const second = pair(
      needsSecond(accountCurrency, h.fields.currency),
      now.amount_head
    );
    if (
      second ||
      !asksMain(now, was, sent, rules, restoring, [
        'account',
        'head',
        'amount_head',
        'amount_main',
      ])
    )
      return second;
    // Version 24 (15b): from an account not in the main currency, its amount in it; the head's amount when that's in it.
    const main = ctx.workspace()?.currency;
    const p = pair(needsMain(accountCurrency, main), now.amount_main);
    if (p) return p;
    return h.fields.currency === main &&
      (readers.opt(readers.num)(now.amount_main) ?? 0) > 0 &&
      now.amount_main !== now.amount_head
      ? 'bad_field'
      : null;
  };
// Version 24: when a spend's, refund's or transfer's main-currency amount is checked: a new one, or one whose accounts,
// head or amounts in other currencies change. Not a restore, a rule's entry (its rule was checked when it was made), an
// import's, nor an imported spend given its first head: those without one are left out of main-currency sums, and counted.
const asksMain = (
  now: Fields,
  was: Fields | null,
  sent: Fields,
  rules: number,
  restoring: boolean,
  keys: string[]
): boolean =>
  rules >= 24 &&
  !restoring &&
  (was
    ? keys.some(k => k in sent) &&
      !(
        was.head === undefined &&
        was.import !== undefined &&
        'head' in sent &&
        !('amount_main' in sent)
      )
    : now.rule === undefined && now.import === undefined);

// Version 8: an amount in another currency than the workspace's main one also says what it is in the main one (0: none).
const mainAmount = (
  accountCurrency: Value,
  now: Fields,
  ctx: Context,
  rules: number
): string | null => {
  if (rules < 8) return null;
  return pair(
    needsMain(accountCurrency, ctx.workspace()?.currency),
    now.amount_main
  );
};

// A head's plan, by kind, each field with its "none" (a field can't be removed once set). One list (review C.2.7).
export const PLAN_NONE: Fields = {
  amount: 0,
  every: 0,
  target: 0,
  by: '',
  refill: false,
  amount_main: 0,
};

const IMPORT: Field = {rule: ref, since: 12, optional: true, fixed: true}; // the import that added it
// Version 17: the recurring rule that made it, and the date it was due (before any weekend move).
const RULE: Field = {rule: ref, since: 17, optional: true, fixed: true};
const RULE_DUE: Field = {rule: date, since: 17, optional: true, fixed: true};
const TAGS: Field = {rule: tagList, since: 24, optional: true}; // [] once there were some
const ON_HEAD: Record<string, Field> = {
  account: {rule: ref},
  head: {rule: ref, optional: 12},
  amount: {rule: positive}, // in the account's currency
  amount_head: {rule: count, optional: true}, // in the head's, only when the two differ; 0: none
  amount_main: {rule: count, since: 24, optional: true}, // in the main currency, when the account's differs; 0: none
  tags: TAGS,
  date: {rule: date},
  note: {rule: note, optional: true},
  import: IMPORT,
  rule: RULE,
  rule_due: RULE_DUE,
};

// Members' parts over exactly the current members.
const sharedByAll = (parts: Fields[], ctx: Context): boolean => {
  const want = new Set(ctx.members().map(hexOf));
  return (
    parts.length === want.size &&
    parts.every(x => want.has(hexOf(readers.bytes(x.member))))
  );
};

// Version 17: recurring rules.
const ONCE_FIELDS = [
  'amount',
  'amount_head',
  'amount_to',
  'amount_main',
  'date',
  'note',
];
const isOnce = (v: Value): boolean => {
  if (!isMap(v)) return false;
  const o = v;
  if (
    !date(o.due, 0) ||
    Object.keys(o).some(k => !['due', 'skip', 'fields'].includes(k))
  )
    return false;
  if (o.skip !== undefined && o.skip !== true) return false;
  return (
    o.fields === undefined ||
    (isMap(o.fields) &&
      Object.keys(fields(o.fields)).every(k => ONCE_FIELDS.includes(k)))
  );
};

// An EMI rule's loan, with its schedule, or null.
const ctxLoan = (r: Fields, ctx: Context): Loan | null =>
  ruleLoan(r, id => ctx.account(id));

// The rule makes this date, and it isn't skipped.
function dueProblem(r: Fields, due: string, ctx: Context): string | null {
  const loan = ctxLoan(r, ctx);
  if (r.kind === 'emi' && !loan) return 'not_due';
  if (!makes(datesOf(r), due, loan)) return 'not_due';
  return onceFor(r, due)?.skip ? 'skipped' : null;
}

// What a rule's entry would be as a new entry of its kind: its fields, then its own checks.
function asEntry(
  type: string,
  e: Fields,
  ctx: Context,
  rules: number
): string | null {
  const rule = ENTITIES[type];
  for (const [k, v] of Object.entries(e)) {
    const f = rule.fields[k];
    if (!f || ['import', 'rule', 'rule_due'].includes(k) || !f.rule(v, rules))
      return 'bad_field';
  }
  const optional = (f: Field) =>
    f.optional === true ||
    (typeof f.optional === 'number' && rules >= f.optional);
  if (
    Object.entries(rule.fields).some(
      ([n, f]) => (f.since ?? rule.since) <= rules && !optional(f) && !(n in e)
    )
  )
    return 'missing_field';
  return rule.check?.(e, null, new Uint8Array(16), ctx, e, rules) ?? null;
}

// Version 17: an entry a rule made is the one its rule makes on that date, under the ID derived from both (3a). A rule
// that asks first takes what the person confirmed, once its occurrence is waiting (or on its first date).
function occurrenceProblem(
  type: string,
  now: Fields,
  id: Bytes,
  ctx: Context
): string | null {
  if (now.rule_due === undefined) return 'missing_field';
  const r = ctx.rule(readers.bytes(now.rule));
  if (!r || r.deleted) return 'no_rule';
  const R = r.fields;
  const due = readers.str(now.rule_due);
  if (R.kind !== type) return 'bad_field';
  if (!sameId(id, ctx.occurrenceId(readers.bytes(now.rule), due, 'entry')))
    return 'wrong_entity_id';
  const problem = dueProblem(R, due, ctx);
  if (problem) return problem;
  if (type === 'emi' && now.due !== due) return 'bad_field';
  if (R.ask === true) {
    if (due === R.start) return null;
    const d = ctx.due(ctx.occurrenceId(readers.bytes(now.rule), due, 'due'));
    return !d ? 'not_due' : d.skipped ? 'skipped' : null;
  }
  const {rule: _r, rule_due: _d, ...got} = now;
  const want = ruleEntry(R, due); // the engine's own (review A.4)
  const keys = new Set([...Object.keys(got), ...Object.keys(want)]);
  return [...keys].every(k => k in got && k in want && same(got[k], want[k]))
    ? null
    : 'not_as_rule';
}

// Who may write each type is rule 2 (scopes; profile: only its member).
const ENTITIES: Record<string, EntityRule> = {
  workspace: {
    since: 1,
    // From version 2 a workspace's record can be made with just its main currency: a personal workspace has no name.
    fields: {
      name: {rule: text(NAME_MAX), optional: 2},
      currency: {rule: currency, since: 2, optional: true},
      month_day: {rule: whole(1, 31), since: 7, optional: true, once: true}, // a month without it starts on its last day
      days: {rule: daySets, since: 23, optional: true}, // the day from a month on (step 5, part 4)
      early: {rule: earlyStarts, since: 23, optional: true}, // months started early
      ratio: {rule: ratio, since: 7, optional: true},
      expected: {rule: expected, since: 8, optional: true},
      stickers: {rule: bool, since: 13, optional: true}, // the user's, on all their devices: only in their personal workspace
      // Version 18: when your reminders come, and the kinds you've turned off; yours, so only in your personal workspace.
      remind_at: {
        rule: v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
        since: 18,
        optional: true,
      },
      remind_off: {
        rule: (v, rules) =>
          Array.isArray(v) &&
          v.every(
            k =>
              REMIND_KINDS.includes(readers.str(k)) &&
              (k !== 'card' || rules >= 19) &&
              (k !== 'export' || rules >= 25)
          ) &&
          new Set(v).size === v.length,
        since: 18,
        optional: true,
      },
      my_exports: {rule: myExports, since: 25, optional: true},
      export_remind: {rule: exportRemind, since: 25, optional: true},
      my_auto_export: {rule: myAuto, since: 25, optional: true},
      auto_export: {rule: autoExport, since: 25, optional: true}, // the workspace's, set by earners (13b: kept, not run)
    },
    deletable: false,
    entityIdIs: 'workspace',
    // The ratio's earlier days stay as they were; a new one is shared by everyone who's a member. From version 8 the main
    // currency stays once set, and expected income is set once, from a month's first day, once the month's day and currency are.
    check: (w, was, id, ctx, sent, rules) => {
      if (!w) return null;
      if (
        [
          'stickers',
          'remind_at',
          'remind_off',
          'my_exports',
          'export_remind',
          'my_auto_export',
        ].some(k => k in sent) &&
        w.name !== undefined
      )
        return 'bad_field';
      if (
        rules >= 8 &&
        'currency' in sent &&
        was?.currency !== undefined &&
        sent.currency !== was.currency
      )
        return 'already_set';
      if ('expected' in sent) {
        const [before, now] = [
          fieldsList(was?.expected ?? []),
          fieldsList(w.expected),
        ];
        if (now.length !== 1 || before.length) return 'already_set';
        if (w.month_day === undefined || w.currency === undefined)
          return 'missing_field';
        if (monthStart(readers.str(now[0].from), monthDays(w)) !== now[0].from)
          return 'bad_field';
      }
      if ('days' in sent || 'early' in sent) {
        // version 23: from the day as set, each month after the one before (16a)
        if (w.month_day === undefined) return 'missing_field';
        const d = monthDays(w);
        const problem = typeof d === 'number' ? null : scheduleProblem(d); // none left: the one day again
        if (problem) return problem;
      }
      if (!('ratio' in sent)) return null;
      const before = fieldsList(was?.ratio ?? []);
      const now = fieldsList(w.ratio);
      if (now.length < before.length || before.some((x, i) => !same(x, now[i])))
        return 'already_set';
      return now
        .slice(before.length)
        .every(x => sharedByAll(fieldsList(x.shares), ctx))
        ? null
        : 'bad_shares';
    },
  },
  profile: {
    since: 1,
    fields: {
      name: {rule: text(NAME_MAX)},
      accounts: {rule: shared, since: 6, optional: true},
    },
    deletable: false,
    // A shared account stays listed (stopped, not removed) in its currency; its starting day stays on or before Home's first entry with it.
    check: (p, was, id, ctx) => {
      const items = fieldsList(p?.accounts ?? []);
      const before = new Map(
        fieldsList(was?.accounts ?? []).map(x => [
          hexOf(readers.bytes(x.id)),
          x,
        ])
      );
      const now = new Map(items.map(x => [hexOf(readers.bytes(x.id)), x]));
      for (const [k, x] of before)
        if (
          now.get(k)?.currency !== x.currency ||
          now.get(k)?.minor !== x.minor
        )
          return 'fixed_field';
      for (const x of items) {
        const theirs = ctx.member(readers.bytes(x.id));
        if (
          !before.has(hexOf(readers.bytes(x.id))) &&
          (ctx.account(readers.bytes(x.id)) ||
            (theirs && !sameId(theirs.owner, id)))
        )
          return 'bad_field';
        const first = ctx.firstEntry(readers.bytes(x.id));
        if (first && readers.str(x.opened) > first) return 'has_entries';
      }
      return null;
    },
  },
  account: {
    since: 2,
    fields: {
      name: {rule: text(NAME_MAX)},
      type: {rule: accountType},
      own_type: {rule: text(TYPE_MAX), optional: true},
      owed: {rule: bool, optional: true},
      currency: {rule: currency, fixed: true},
      minor: {rule: minor, fixed: true},
      opening: {rule: amount}, // signed as held: a card owing 100 is -100
      opened: {rule: date},
      closed: {rule: bool, optional: true},
      // A loan's (version 5): who it was lent to (a loan given), the amount borrowed or lent, the first EMI's day, and its
      // terms ([]: no schedule).
      lent_to: {rule: text(NAME_MAX), since: 5, optional: true},
      principal: {rule: positive, since: 5, optional: true},
      first_emi: {rule: date, since: 5, optional: true},
      terms: {rule: terms, since: 5, optional: true},
      emi_base: {rule: positive, since: 5, optional: true}, // what was left when the EMIs were added, if they're worked out on it (12b)
      emi_base_on: {rule: date, since: 5, optional: true},
      // A card's (version 19): the day of the month its statement is made, and the day it's due (step 4, part 5).
      statement_day: {rule: whole(1, 31), since: 19, optional: true},
      due_day: {rule: whole(1, 31), since: 19, optional: true},
    },
    deletable: true, // only while it has no entries
    // Closed only at a zero balance, and kept there; its starting day stays on or before its first entry.
    check: (a, was, id, ctx, sent, rules) => {
      if (!a) return ctx.firstEntry(id) ? 'has_entries' : null;
      if (a.type === 'own' && a.own_type === undefined) return 'missing_field';
      const loan = typeof a.type === 'string' && LOAN_TYPES.includes(a.type);
      if (
        was &&
        a.type !== was.type &&
        (loan || LOAN_TYPES.includes(readers.str(was.type)))
      )
        return 'bad_field'; // a loan stays the loan it was
      if (
        !loan &&
        [
          'lent_to',
          'principal',
          'first_emi',
          'terms',
          'emi_base',
          'emi_base_on',
        ].some(k => k in a)
      )
        return 'bad_field';
      if (a.lent_to !== undefined && a.type !== 'loan_given')
        return 'bad_field';
      if ((a.statement_day === undefined) !== (a.due_day === undefined))
        return 'missing_field'; // both or neither
      if (a.statement_day !== undefined && a.type !== 'card')
        return 'bad_field';
      if (
        loan &&
        (a.principal === undefined ||
          (list(a.terms ?? []).length && a.first_emi === undefined))
      )
        return 'missing_field';
      if (loan && (a.emi_base === undefined) !== (a.emi_base_on === undefined))
        return 'missing_field';
      if (a.closed === true && readers.num(a.opening) + ctx.moved(id) !== 0)
        return 'not_zero';
      if (
        rules >= 10 &&
        a.closed === true &&
        was?.closed !== true &&
        ctx.holds(id, rules)
      )
        return 'holds_money'; // version 10, answer 9b
      const first = ctx.firstEntry(id);
      return first && readers.str(a.opened) > first ? 'has_entries' : null;
    },
  },
  transfer: {
    since: 3,
    fields: {
      from: {rule: ref},
      to: {rule: ref},
      amount: {rule: positive}, // in from's currency
      amount_to: {rule: (v, r) => v === 0 || positive(v, r), optional: true}, // in to's, only when the two differ; 0: none (a field stays once set)
      date: {rule: date},
      note: {rule: note, optional: true},
      head: {rule: ref, since: 10, optional: true}, // the long-term head it's for; an account on either side holds it
      amount_main: {rule: count, since: 24, optional: true}, // in the main currency, when neither side is in it (16a)
      tags: TAGS,
      import: IMPORT,
      rule: RULE,
      rule_due: RULE_DUE,
    },
    deletable: true,
    check: (now, was, id, ctx, sent, rules, restoring = false) => {
      const problem =
        entry('transfer')(now, was, id, ctx, sent, rules) ??
        (now ? transferMain(now, was, ctx, sent, rules, restoring) : null);
      if (
        problem ||
        !now ||
        now.head === undefined ||
        !(!was || 'head' in sent || 'from' in sent || 'to' in sent)
      )
        return problem;
      const h = ctx.head(readers.bytes(now.head));
      if (!h || h.deleted || !LONG_KINDS.includes(readers.str(h.fields.kind)))
        return 'no_head';
      return [now.from, now.to].some(
        a =>
          !ctx.member(readers.bytes(a)) &&
          canHold(ctx.account(readers.bytes(a))?.fields, h.fields)
      )
        ? null
        : 'bad_field';
    },
  },
  income: {
    since: 3,
    fields: {
      account: {rule: ref},
      amount: {rule: positive},
      kind: {rule: oneOf(INCOME_KINDS)},
      whose: {rule: ref}, // a member's user id
      date: {rule: date},
      note: {rule: note, optional: true},
      amount_main: {rule: count, since: 8, optional: true}, // in the main currency, when the account's differs
      tags: TAGS,
      import: IMPORT,
      rule: RULE,
      rule_due: RULE_DUE,
    },
    deletable: true,
    check: (now, was, id, ctx, sent, rules) =>
      entry('income')(now, was, id, ctx, sent, rules) ??
      (now && (!was || 'account' in sent || 'amount_main' in sent)
        ? mainAmount(
            find(ctx, readers.bytes(now.account))!.fields.currency,
            now,
            ctx,
            rules
          )
        : null),
  },
  // A difference nobody could find, recorded while reconciling: signed as held, never changed, deleted if the cause turns up.
  correction: {
    since: 4,
    fields: {
      account: {rule: ref, fixed: true},
      amount: {rule: nonZero, fixed: true},
      date: {rule: date, fixed: true},
      note: {rule: note, optional: true, fixed: true},
    },
    deletable: true,
    check: entry('correction'),
  },
  // A member's copy, in their personal workspace, of a household transfer with their account (version 6; protocol.md, D2).
  // Signed as held; where, other and recorded_by_name say what the household called things then.
  moved: {
    since: 6,
    fields: {
      account: {rule: ref, fixed: true},
      amount: {rule: nonZero},
      date: {rule: date},
      household: {rule: ref, fixed: true},
      entry: {rule: ref, fixed: true},
      where: {rule: text(NAME_MAX)},
      other: {rule: text(NAME_MAX)},
      recorded_by: {rule: ref},
      recorded_by_name: {rule: text(NAME_MAX), optional: true},
      // Version 9: what it copies, and the Home head it comes out of, with its amount in that head's currency when they differ.
      kind: {
        rule: oneOf(MEMBER_ACCOUNT_TYPES),
        since: 9,
        optional: true,
        fixed: true,
      },
      spent_on: {rule: text(NAME_MAX), since: 9, optional: true}, // the household's budget head, for a spend or refund
      head: {rule: ref, since: 9, optional: true},
      amount_head: {rule: count, since: 9, optional: true}, // 0: none
    },
    deletable: true,
    check: (now, was, id, ctx, sent, rules) => {
      const problem = entry('moved')(now, was, id, ctx, sent, rules);
      if (problem || !now) return problem;
      if (
        now.spent_on !== undefined &&
        now.kind !== 'spend' &&
        now.kind !== 'refund'
      )
        return 'bad_field';
      const second = (readers.opt(readers.num)(now.amount_head) ?? 0) > 0;
      if (now.head === undefined) return second ? 'bad_field' : null;
      const h = ctx.head(readers.bytes(now.head));
      if (!h || h.deleted || h.fields.kind !== HOME_KIND) return 'no_head';
      return pair(
        needsSecond(
          find(ctx, readers.bytes(now.account))!.fields.currency,
          h.fields.currency
        ),
        now.amount_head
      );
    },
  },
  // A budget group (version 7): a name and a colour, which can change any time. It goes only once it's empty.
  group: {
    since: 7,
    fields: {
      name: {rule: text(NAME_MAX)},
      colour: {rule: oneOf(GROUP_COLOURS)},
    },
    deletable: true,
    check: (g, was, id, ctx) =>
      !g && ctx.groupHasHeads(id) ? 'has_heads' : null,
  },
  // A budget head (version 7): an amount a month, a year, or every few years, or a target by a day. Its own shares, if any, override
  // Home's ratio. Once a spend, refund or move names it, only its group can change until step 5, and it stays.
  head: {
    since: 7,
    fields: {
      name: {rule: text(NAME_MAX)},
      group: {rule: ref},
      currency: {rule: currency, fixed: true},
      minor: {rule: minor, fixed: true},
      kind: {
        rule: (v, r) => oneOf(HEAD_KINDS)(v, r) || (r >= 9 && v === HOME_KIND),
      },
      amount: {rule: count, optional: true}, // a month's, a year's, or every few years'
      every: {rule: (v, r) => v === 0 || whole(2, 50)(v, r), optional: true}, // years, for "years"
      target: {rule: count, optional: true},
      by: {rule: (v, r) => v === '' || date(v, r), optional: true},
      shares: {rule: shares, optional: true},
      from: {rule: date, fixed: true}, // the day it was added, so every device knows its first month
      refill: {rule: bool, optional: true}, // targets only: what's spent early is saved again, or what's been put in counts
      choices: {rule: choices, optional: true}, // targets only; only grows, and may grow once the head is used
      amount_main: {rule: count, since: 8, optional: true}, // its amount or target in the main currency, when its own differs
      household: {rule: ref, since: 9, optional: true, fixed: true}, // a Home head's household
      reshared: {rule: reshared, since: 9, optional: true}, // its own shares from a later day; only grows, even once used
    },
    deletable: true,
    check: (h, was, id, ctx, sent, rules) => {
      // Each scan only when its answer matters, in the same order as before (review C.4.6).
      const used = () => was !== null && ctx.headUsed(id);
      const named = () => rules >= 10 && was !== null && ctx.headNamed(id); // a transfer or starting amount is for it
      if (!h)
        return was?.kind === HOME_KIND
          ? 'not_deletable'
          : used() || named()
            ? 'head_used'
            : null;
      if (
        'kind' in sent &&
        !LONG_KINDS.includes(readers.str(h.kind)) &&
        named()
      )
        return 'head_used';
      const free =
        rules >= 20
          ? ['group', 'choices', 'reshared', 'name']
          : ['group', 'choices', 'reshared']; // a used head's name, from 20 (17a)
      if (Object.keys(sent).some(k => !free.includes(k)) && used())
        return 'head_used';
      if (was && (was.kind === HOME_KIND) !== (h.kind === HOME_KIND))
        return 'bad_field'; // never to or from a Home head
      if ('choices' in sent) {
        const before = fieldsList(was?.choices ?? []);
        const now = fieldsList(sent.choices);
        if (!was || h.kind !== 'target') return 'bad_field';
        if (
          now.length <= before.length ||
          before.some((x, i) => !same(x, now[i]))
        )
          return 'already_answered';
        let x = targetNow({target: was.target, by: was.by});
        for (const c of now) {
          if (c.choice === 'raise' && readers.num(c.target) <= x.target)
            return 'bad_field';
          if (c.by !== undefined && readers.str(c.by) <= x.by)
            return 'bad_field';
          x = afterChoice(x, c);
        }
      }
      if (!was || 'group' in sent) {
        const g = ctx.group(readers.bytes(h.group));
        if (!g || g.deleted) return 'no_group';
      }
      // A Home head (version 9): its household and currency, nothing else to plan, one per household and currency.
      if (h.kind === HOME_KIND || h.household !== undefined) {
        if (h.kind !== HOME_KIND) return 'bad_field';
        if (h.household === undefined) return 'missing_field';
        if (
          [...Object.keys(PLAN_NONE), 'shares', 'choices', 'reshared'].some(
            k => k in h
          )
        )
          return 'bad_field';
        const other = was
          ? null
          : ctx.homeHead(readers.bytes(h.household), readers.str(h.currency));
        return other && !sameId(other, id) ? 'already_set' : null;
      }
      if ('reshared' in sent) {
        const [before, now] = [
          fieldsList(was?.reshared ?? []),
          fieldsList(h.reshared),
        ];
        if (!was || !list(h.shares ?? []).length) return 'bad_field'; // only a head with its own shares, once added
        if (
          now.length <= before.length ||
          before.some((x, i) => !same(x, now[i]))
        )
          return 'already_set';
        let last = readers.str(h.from);
        for (const x of now.slice(before.length)) {
          if (readers.str(x.from) <= last) return 'bad_field';
          if (!sharedByAll(fieldsList(x.shares), ctx)) return 'bad_shares';
          last = readers.str(x.from);
        }
        if (
          before.length &&
          readers.str(now[before.length].from) <=
            readers.str(before.at(-1)!.from)
        )
          return 'bad_field';
      }
      // Made after the day the month starts, and with more than one member, after Home's ratio unless it has its own shares.
      const w = ctx.workspace() ?? {};
      if (!was && w.month_day === undefined) return 'no_month_day';
      if (
        !was &&
        ctx.members().length > 1 &&
        w.ratio === undefined &&
        !list(h.shares ?? []).length
      )
        return 'no_ratio';
      const [planAmount, every, target, by] = [
        h.amount ?? 0,
        h.every ?? 0,
        h.target ?? 0,
        h.by ?? '',
      ];
      const isTarget = h.kind === 'target';
      if (
        isTarget
          ? !readers.opt(readers.num)(target) || !by || h.refill === undefined
          : !readers.opt(readers.num)(planAmount) ||
            (h.kind === 'years' && !every)
      )
        return 'missing_field';
      if (
        isTarget
          ? planAmount || every
          : target ||
            by ||
            h.refill ||
            h.choices ||
            (h.kind !== 'years' && every)
      )
        return 'bad_field';
      // A target's month is the month it's added in, or later.
      if (
        isTarget &&
        namedStart(readers.str(by).slice(0, 7), monthDays(w)) <
          monthStart(readers.str(h.from), monthDays(w))
      )
        return 'bad_field';
      const parts = fieldsList(h.shares ?? []);
      if (
        (!was || 'shares' in sent) &&
        parts.length &&
        !sharedByAll(parts, ctx)
      )
        return 'bad_shares';
      return !was ||
        ['amount_main', 'amount', 'target', 'kind'].some(k => k in sent)
        ? mainAmount(h.currency, h, ctx, rules)
        : null;
    },
  },
  spend: {since: 7, fields: ON_HEAD, deletable: true, check: onHead('spend')},
  refund: {since: 7, fields: ON_HEAD, deletable: true, check: onHead('refund')},
  // Version 17: a recurring rule (step 4, part 3). What it posts, how often and from when are fixed: a change from now on
  // ends it and starts another that `follows` it. One-off changes by date (`once`), its end, why it stopped and its time
  // zone may change.
  rule: {
    since: 17,
    fields: {
      kind: {rule: oneOf(REPEAT_KINDS), fixed: true},
      entry: {rule: v => isMap(v), fixed: true}, // the entry's fields, as Add saves them, without its date
      every: {
        rule: v =>
          Number.isInteger(v) &&
          readers.num(v) >= 1 &&
          readers.num(v) <= EVERY_MAX,
        optional: true,
        fixed: true,
      },
      unit: {rule: oneOf(UNITS), optional: true, fixed: true},
      start: {rule: date, fixed: true}, // its first date
      last_day: {rule: bool, optional: true, fixed: true}, // the month's last day, whatever its length
      weekends: {rule: oneOf(WEEKENDS), fixed: true},
      ask: {rule: bool, fixed: true}, // waits for a yes on its day
      tz: {rule: text(64)}, // when its day starts (6a)
      once: {
        rule: v => Array.isArray(v) && v.length <= 400 && v.every(isOnce),
        optional: true,
      }, // one-offs by date: skipped, or other fields
      ends: {rule: date, optional: true}, // no date on or after it
      failed: {
        rule: v =>
          isMap(v) && typeof v.due === 'string' && typeof v.code === 'string',
        optional: true,
      },
      follows: {rule: ref, optional: true, fixed: true}, // the rule it carries on from (answer 1)
    },
    deletable: true,
    check: (r, was, id, ctx, sent, rules) => {
      if (!r) return null;
      const kind = readers.str(r.kind);
      if (ctx.author && !ctx.may(ctx.author, kind)) return 'not_allowed';
      if (!was) {
        if (kind === 'emi') {
          if (
            r.ask !== true ||
            r.every !== undefined ||
            r.unit !== undefined ||
            r.last_day !== undefined
          )
            return 'bad_field'; // 7b
          const e = fields(r.entry);
          if (Object.keys(e).some(k => !EMI_RULE_KEYS.includes(k)))
            return 'bad_field';
          if (!ctxLoan(r, ctx)) return 'bad_field';
        } else {
          if (r.every === undefined || r.unit === undefined)
            return 'missing_field';
          if (r.last_day !== undefined && r.unit !== 'm' && r.unit !== 'y')
            return 'bad_field';
          if (
            rules >= 27 &&
            r.last_day === true &&
            monthEnd(readers.str(r.start)) !== r.start
          )
            return 'bad_field'; // the month's last day only from one (review A.23)
          const problem = asEntry(
            kind,
            {
              ...fields(r.entry),
              date: shift(readers.str(r.start), weekendsOf(r.weekends)),
            },
            ctx,
            rules
          );
          if (problem) return problem;
        }
        if (
          r.follows !== undefined &&
          ctx.rule(readers.bytes(r.follows))?.fields.kind !== kind
        )
          return 'bad_field';
      }
      if ((!was || 'once' in sent) && r.once !== undefined) {
        for (const o of fieldsList(r.once)) {
          if (!makes(datesOf(r), readers.str(o.due), ctxLoan(r, ctx)))
            return 'bad_field';
          if (o.fields !== undefined && r.ask === true) return 'bad_field'; // asked on the day instead
        }
      }
      if ('ends' in sent && readers.str(r.ends) < readers.str(r.start))
        return 'bad_field';
      return null;
    },
  },
  // Version 17: an occurrence of a rule that asks first, released on its day. Confirming it adds the entry; skipping marks it.
  due: {
    since: 17,
    fields: {
      rule: {rule: ref, fixed: true},
      rule_due: {rule: date, fixed: true},
      skipped: {rule: v => v === true, optional: true},
    },
    deletable: false,
    check: (d, was, id, ctx) => {
      if (!d || was) return null;
      const r = ctx.rule(readers.bytes(d.rule));
      if (!r || r.deleted) return 'no_rule';
      if (ctx.author && !ctx.may(ctx.author, readers.str(r.fields.kind)))
        return 'not_allowed';
      if (r.fields.ask !== true) return 'bad_field';
      if (
        !sameId(
          id,
          ctx.occurrenceId(
            readers.bytes(d.rule),
            readers.str(d.rule_due),
            'due'
          )
        )
      )
        return 'wrong_entity_id';
      return dueProblem(r.fields, readers.str(d.rule_due), ctx);
    },
  },
  // Version 20 (step 5): budget models. A draft for a month, its reason, the model it started from, and expected income and
  // Home's ratio if it changes them; each head it changes is a draft_head of its own. Made live, it's a model: the whole budget
  // from its month (2b), never changed. Earners' (the control rules).
  draft: {
    since: 20,
    fields: {
      month: {rule: date},
      reason: {rule: text(NAME_MAX)},
      base: {rule: ref, optional: true},
      expected: {rule: count, optional: true},
      ratio: {rule: shares, optional: true},
      live: {rule: ref, optional: true},
    },
    deletable: true,
    check: (d, was, id, ctx) => {
      if (!d) return was?.live ? 'not_deletable' : null; // one made live stays, read-only (3a)
      if (was?.live) return 'already_set';
      return isMonthStart(readers.str(d.month), ctx) ? null : 'bad_field';
    },
  },
  draft_head: {
    since: 20,
    fields: {
      draft: {rule: ref, fixed: true},
      head: {rule: ref, fixed: true},
      ...planFields(true),
    },
    deletable: true, // back to what's live
    check: (p, was, id, ctx, sent) => {
      if (!p) return null;
      if ('stop' in sent) {
        const problem = stopProblem(
          p.stop === undefined ? undefined : fields(p.stop),
          readers.bytes(p.head),
          ctx
        );
        if (problem) return problem;
      }
      if (was) return null;
      if (
        !sameId(
          id,
          ctx.draftHeadId(readers.bytes(p.draft), readers.bytes(p.head))
        )
      )
        return 'wrong_entity_id';
      const h = ctx.head(readers.bytes(p.head));
      return !h || h.deleted || h.fields.kind === HOME_KIND ? 'no_head' : null;
    },
  },
  model: {
    since: 20,
    fields: {
      from: {rule: date, fixed: true},
      reason: {rule: text(NAME_MAX), fixed: true},
      draft: {rule: ref, fixed: true},
      heads: {rule: planHeads, fixed: true},
      ratio: {rule: shares, optional: true, fixed: true},
      expected: {rule: count, optional: true, fixed: true},
      base: {rule: ref, optional: true, fixed: true}, // the model it was planned from, if any
      changed: {rule: changedList, fixed: true}, // what it changed: heads by id, and "expected" or "ratio"
    },
    deletable: false,
    check: (m, was, id, ctx) => {
      if (!m || was) return was ? 'already_set' : null;
      if (!isMonthStart(readers.str(m.from), ctx)) return 'bad_field';
      for (const [k, p] of Object.entries(fields(m.heads))) {
        const h = ctx.head(fromHexId(k));
        if (!h || h.fields.kind === HOME_KIND) return 'no_head';
        const stop = fields(p).stop;
        const problem = stopProblem(
          stop === undefined ? undefined : fields(stop),
          fromHexId(k),
          ctx
        );
        if (problem) return problem;
      }
      return null;
    },
  },
  // Version 22 (step 5, part 3): a what-if scenario, kept with the drafts for earners (15a): a name, an income in the main
  // currency, and where it goes. Changed or deleted freely; never in the Log.
  scenario: {
    since: 22,
    fields: {
      name: {rule: text(NAME_MAX)},
      income: {rule: count},
      places: {rule: places},
    },
    deletable: true,
    check: (s, was, id, ctx, sent) =>
      s && 'places' in sent ? placeProblem(fieldsList(s.places), ctx) : null,
  },
  // Version 19: a card's statement, one per card and statement date (2b): the minimum due as typed from it (0: none).
  statement: {
    since: 19,
    fields: {
      account: {rule: ref, fixed: true},
      date: {rule: date, fixed: true},
      minimum: {rule: count},
    },
    deletable: false,
    check: (s, was, id, ctx) => {
      if (!s || was) return null;
      const a = ctx.account(readers.bytes(s.account));
      if (
        !a ||
        a.deleted ||
        a.fields.type !== 'card' ||
        a.fields.statement_day === undefined
      )
        return 'bad_field';
      if (
        !sameId(
          id,
          ctx.statementId(readers.bytes(s.account), readers.str(s.date))
        )
      )
        return 'wrong_entity_id';
      return isStatementDate(cardDays(a.fields), readers.str(s.date))
        ? null
        : 'not_due';
    },
  },
  // Version 16: what one member paid for another, outside the budget (build.md, Step 4, Debts). One record per person's part.
  debt: {since: 16, fields: DEBT, deletable: true, check: between('paid_for')},
  // Paying back: outside ironbank, or with a transfer recorded first, which it names.
  settle: {
    since: 16,
    fields: SETTLE,
    deletable: true,
    check: between('paid_to'),
  },
  // Moving money between two budget heads, or between one and what's not yet given to a head (from or to left out). Never changed:
  // deleted and made again.
  move: {
    since: 7,
    fields: {
      from: {rule: ref, optional: true, fixed: true},
      to: {rule: ref, optional: true, fixed: true},
      amount: {rule: positive, fixed: true}, // in the heads' currency
      date: {rule: date, fixed: true},
      note: {rule: note, optional: true, fixed: true},
      amount_main: {rule: count, since: 8, optional: true, fixed: true}, // in the main currency, to or from what's not given yet
    },
    deletable: true,
    check: (m, was, id, ctx, sent, rules) => {
      if (!m) return null;
      const ends = readers.listOf(
        [m.from, m.to].filter(x => x !== undefined),
        readers.bytes
      );
      if (!ends.length) return 'missing_field';
      if (ends.length === 2 && sameId(ends[0], ends[1])) return 'same_head';
      const heads = ends.map(x => ctx.head(x));
      if (heads.some(h => !h || h.deleted)) return 'no_head';
      if (heads.length === 2)
        return heads[0]!.fields.currency !== heads[1]!.fields.currency ||
          (readers.opt(readers.num)(m.amount_main) ?? 0) > 0
          ? 'bad_field'
          : null;
      return mainAmount(heads[0]!.fields.currency, m, ctx, rules);
    },
  },
  // Which account holds a month's leftover (version 8): month is its first day. One per month, kept as it is.
  leftover: {
    since: 8,
    fields: {
      month: {rule: date, fixed: true},
      account: {rule: ref, fixed: true},
    },
    deletable: false,
    check: (l, was, id, ctx, sent, rules) => {
      if (!l) return null;
      const w = ctx.workspace() ?? {};
      if (
        w.month_day === undefined ||
        monthStart(readers.str(l.month), monthDays(w)) !== l.month
      )
        return 'bad_field';
      const a = ctx.account(readers.bytes(l.account));
      if (!a || a.deleted) return 'no_account';
      if (a.fields.closed === true) return 'account_closed';
      if (
        a.fields.currency !== w.currency ||
        ['card', ...LOAN_TYPES].includes(readers.str(a.fields.type))
      )
        return 'bad_field';
      if (
        rules >= 14 &&
        owes(readers.str(a.fields.type), a.fields.owed === true)
      )
        return 'bad_field'; // nothing owed, as canHold (review C.1.5)
      return ctx.leftover(readers.str(l.month)) ? 'already_answered' : null;
    },
  },
  // An import (version 12): the accounts it went into and how many rows it saved. Its entries name it. Undone: how many of them
  // undoing it deleted, set once. The file's name isn't kept.
  import: {
    since: 12,
    fields: {
      accounts: {
        rule: (v, r) =>
          refs(v, r) &&
          readers.listOf(v, readers.bytes).length > 0 &&
          readers.listOf(v, readers.bytes).length <= 100,
        fixed: true,
      },
      rows: {rule: positive, fixed: true},
      undone: {rule: count, optional: true, once: true},
    },
    deletable: false,
    check: (now, was, entityId, ctx) => {
      if (!now) return null;
      if (!was) {
        const ids = readers.listOf(now.accounts, readers.bytes);
        if (
          now.undone !== undefined ||
          new Set(ids.map(hexOf)).size !== ids.length
        )
          return 'bad_field';
        for (const id of ids) {
          const a = ctx.account(id);
          if (!a || a.deleted) return 'no_account';
          if (a.fields.closed === true) return 'account_closed';
          if (LOAN_TYPES.includes(readers.str(a.fields.type)))
            return 'bad_field';
        }
      }
      return (readers.opt(readers.num)(now.undone) ?? 0) > readers.num(now.rows)
        ? 'bad_field'
        : null;
    },
  },
  // How an account's bank files are read (version 12), one record per account, shared by every member's devices: how
  // amounts are written, each column's heading, and how dates are written. Changed whole when the bank's file changes.
  columns: {
    since: 12,
    fields: {
      account: {rule: ref, fixed: true},
      amounts: {rule: oneOf(AMOUNT_LAYOUTS)},
      names: {
        rule: (v, r) =>
          isMap(v) &&
          Object.keys(v).length <= COLUMN_KEYS.length &&
          Object.entries(v).every(
            ([k, x]) =>
              COLUMN_KEYS.includes(k) &&
              (k !== 'tags' || r >= 24) &&
              text(NAME_MAX)(x, 12)
          ),
      },
      date_format: {rule: oneOf(DATE_FORMATS)},
      decimal: {rule: oneOf(['dot', 'comma']), since: 14, optional: true}, // how amounts mark decimals; absent: dot (review A.14)
    },
    deletable: false,
    check: (now, was, id, ctx) => {
      if (!now) return null;
      if (!was) {
        const a = ctx.account(readers.bytes(now.account));
        if (!a || a.deleted) return 'no_account';
        if (LOAN_TYPES.includes(readers.str(a.fields.type))) return 'bad_field';
        const other = ctx.columnsFor(readers.bytes(now.account));
        if (other && !sameId(other, id)) return 'already_set';
      }
      const names = fields(now.names);
      const need = COLUMNS_NEEDED[readers.str(now.amounts)];
      const has = Object.keys(names).filter(
        k => k !== 'date' && k !== 'note' && k !== 'tags'
      );
      if (names.date === undefined || need.some(k => !has.includes(k)))
        return 'missing_field';
      return has.some(k => !need.includes(k)) ? 'bad_field' : null;
    },
  },
  // An EMI (version 11): one entry, as the bank shows it. Paid on a loan taken, from one of the workspace's own accounts in
  // the loan's currency, on one budget head (amount_head when the head's currency differs); received on a loan given, the
  // interest being income (whose; amount_main when the account isn't in the main currency). principal: the part that
  // lowers what's owed, worked out when it's saved; the rest is interest. due: the EMI it pays, on a loan with a schedule.
  emi: {
    since: 11,
    fields: {
      loan: {rule: ref, fixed: true},
      account: {rule: ref},
      amount: {rule: positive},
      principal: {rule: count},
      due: {rule: date, optional: true, fixed: true},
      head: {rule: ref, optional: true},
      amount_head: {rule: count, optional: true}, // 0: none
      whose: {rule: ref, optional: true},
      amount_main: {rule: count, optional: true}, // 0: none
      date: {rule: date},
      note: {rule: note, optional: true},
      rule: RULE,
      rule_due: RULE_DUE,
    },
    deletable: true,
    check: (now, was, id, ctx, sent, rules) => {
      const problem = entry('emi')(now, was, id, ctx, sent, rules);
      if (problem || !now) return problem;
      const loan = ctx.account(readers.bytes(now.loan))!.fields;
      const acct = ctx.account(readers.bytes(now.account))!.fields;
      if (!LOAN_TYPES.includes(readers.str(loan.type))) return 'bad_field';
      if (
        LOAN_TYPES.includes(readers.str(acct.type)) ||
        owes(readers.str(acct.type), acct.owed === true) ||
        acct.currency !== loan.currency
      )
        return 'bad_field';
      if (readers.num(now.principal) > readers.num(now.amount))
        return 'bad_field';
      const paid = loan.type === 'loan_taken';
      if (
        paid !== emiPaid(now) ||
        (paid
          ? now.whose !== undefined || now.amount_main !== undefined
          : now.amount_head !== undefined)
      )
        return 'bad_field';
      if (
        !was &&
        (list(loan.terms ?? []).length
          ? now.due === undefined
          : now.due !== undefined)
      )
        return now.due === undefined ? 'missing_field' : 'bad_field';
      if (
        !was &&
        now.due !== undefined &&
        ctx.emiFor(readers.bytes(now.loan), readers.str(now.due))
      )
        return 'already_set';
      if (paid) {
        const h = ctx.head(readers.bytes(now.head));
        if (!h || h.deleted) return 'no_head';
        return pair(
          needsSecond(acct.currency, h.fields.currency),
          now.amount_head
        );
      }
      if (now.whose === undefined) return 'missing_field';
      if ((!was || 'whose' in sent) && !ctx.isMember(readers.bytes(now.whose)))
        return 'not_member';
      // The interest is income: in the main currency too, when the account's differs and there is some.
      return pair(
        needsMain(acct.currency, ctx.workspace()?.currency) &&
          emiInterest(now) > 0,
        now.amount_main
      );
    },
  },
  // Money a long-term head already had in an account (version 10): never changed, only deleted and added again (12a). Random
  // ID: one live per head and account, so a deleted one can be added again.
  held: {
    since: 10,
    fields: {
      head: {rule: ref, fixed: true},
      account: {rule: ref, fixed: true},
      amount: {rule: positive, fixed: true},
    },
    deletable: true,
    check: (x, was, id, ctx) => {
      if (!x) return null;
      const h = ctx.head(readers.bytes(x.head));
      if (!h || h.deleted || !LONG_KINDS.includes(readers.str(h.fields.kind)))
        return 'no_head';
      const a = ctx.account(readers.bytes(x.account));
      if (!a || a.deleted) return 'no_account';
      if (a.fields.closed === true) return 'account_closed';
      if (!canHold(a.fields, h.fields)) return 'bad_field';
      return ctx.held(readers.bytes(x.head), readers.bytes(x.account))
        ? 'already_set'
        : null;
    },
  },
  // Your share of a household's budget heads for one of its months (version 9; protocol.md, D3), written by your own
  // device into your books, on your Home head for that household and currency. Kept in step with the household.
  share: {
    since: 9,
    fields: {
      head: {rule: ref, fixed: true},
      month: {rule: date, fixed: true}, // the household's month's first day
      amount: {rule: count},
      amount_main: {rule: count, optional: true}, // in your books' main currency, when the head is in another (answer 19b)
      heads: {rule: shareHeads},
    },
    deletable: true,
    check: (x, was, id, ctx) => {
      if (!x) return null;
      const h = ctx.head(readers.bytes(x.head));
      if (!h || h.deleted || h.fields.kind !== HOME_KIND) return 'no_head';
      if (
        fieldsList(x.heads).reduce(
          (sum, y) => sum + readers.num(y.amount),
          0
        ) !== x.amount
      )
        return 'bad_field';
      return !was && ctx.share(readers.bytes(x.head), readers.str(x.month))
        ? 'already_set'
        : null;
    },
  },
  // Version 24 (step 6, part 2): a saved view, a page with its settings (its address's query), and who sees it (8, 18b):
  // only its maker, everyone, some roles or some members. Its maker changes or deletes it; any earner a shared one too.
  view: {
    since: 24,
    fields: {
      name: {rule: text(NAME_MAX)},
      path: {
        rule: (v, r) =>
          typeof v === 'string' &&
          (VIEW_PATH.test(v) || (r >= 26 && v === SQL_PATH)),
      },
      query: {
        rule: (v, r) =>
          typeof v === 'string' && v.length <= (r >= 26 ? SQL_MAX : 2000),
      },
      who: {rule: oneOf(VIEW_WHO)},
      roles: {
        rule: v =>
          Array.isArray(v) &&
          v.length <= 50 &&
          v.every(
            r =>
              typeof r === 'string' &&
              /^(earner|spender|viewer|[0-9a-f]{32})$/.test(r)
          ) &&
          new Set(v).size === v.length,
        optional: true,
      },
      members: {
        rule: (v, r) => refs(v, r) && list(v).length <= 200,
        optional: true,
      },
      vars: {rule: sqlVars, since: 26, optional: true}, // a saved query's {{variables}} (12b)
      made_by: {rule: ref, fixed: true},
    },
    deletable: true,
    check: (v, was, id, ctx) => {
      const by = ctx.author;
      if (!was && v && by && !sameId(readers.bytes(v.made_by), by))
        return 'bad_field';
      if (
        was &&
        by &&
        !sameId(readers.bytes(was.made_by), by) &&
        (was.who === 'me' || !ctx.isEarner(by))
      )
        return 'not_allowed';
      if (
        by &&
        v &&
        (v.path === SQL_PATH || was?.path === SQL_PATH) &&
        !ctx.may(by, 'console')
      )
        return 'not_allowed'; // version 26: saving a query
      if (!v) return null;
      if (
        v.path !== SQL_PATH &&
        (readers.str(v.query).length > 2000 || v.vars !== undefined)
      )
        return 'bad_field';
      const roles = readers.listOf(v.roles ?? [], readers.str);
      const members = readers.listOf(v.members ?? [], readers.bytes);
      if (
        (v.who === 'roles') !== roles.length > 0 ||
        (v.who === 'members') !== members.length > 0
      )
        return v.who === 'roles' || v.who === 'members'
          ? 'missing_field'
          : 'bad_field';
      return members.every(m => ctx.isMember(m)) ? null : 'not_member';
    },
  },
  // Version 26 (step 6, part 4): a saved bit of SQL, put into a query as {{snippet: name}} (12); for whoever has the console.
  snippet: {
    since: 26,
    fields: {
      name: {rule: text(NAME_MAX)},
      sql: {
        rule: v => typeof v === 'string' && v.length > 0 && v.length <= SQL_MAX,
      },
      made_by: {rule: ref, fixed: true},
    },
    deletable: true,
    check: (x, was, id, ctx) =>
      !was && x && ctx.author && !sameId(readers.bytes(x.made_by), ctx.author)
        ? 'bad_field'
        : null,
  },

  // Version 25 (step 6, part 3): an export someone made of the whole workspace, on their device; kept as is.
  export: {
    since: 25,
    fields: {
      kind: {rule: oneOf(EXPORT_KINDS), fixed: true},
      day: {rule: date, fixed: true},
      made_by: {rule: ref, fixed: true},
    },
    deletable: false,
    check: (x, was, id, ctx) =>
      !was && x && ctx.author && !sameId(readers.bytes(x.made_by), ctx.author)
        ? 'bad_field'
        : null,
  },
  // An account that balanced: the statement's day, the bank's balance (signed as held) and the entries it ticked. Kept as is.
  reconcile: {
    since: 4,
    fields: {
      account: {rule: ref, fixed: true},
      date: {rule: date, fixed: true},
      balance: {rule: amount, fixed: true},
      ticked: {rule: refs, fixed: true},
    },
    deletable: false,
    check: (r, was, id, ctx) => {
      if (!r) return null;
      const a = ctx.account(readers.bytes(r.account));
      if (!a || a.deleted) return 'no_account';
      if (a.fields.closed === true) return 'account_closed';
      if (readers.str(r.date) < readers.str(a.fields.opened))
        return 'before_start';
      for (const t of readers.listOf(r.ticked, readers.bytes)) {
        const e = ctx.entry(t);
        if (
          !e ||
          !effects(e.type, e.fields).some(([x]) =>
            sameId(x, readers.bytes(r.account))
          )
        )
          return 'bad_tick';
      }
      return null;
    },
  },
};
// For the screens' words: every type, and the workspace record's fields (review C.3.5).
export const CONTENT_TYPES = Object.keys(ENTITIES);
export const WORKSPACE_FIELDS = Object.keys(ENTITIES.workspace.fields);

export type Existing = {exists: boolean; deleted: boolean; fields?: Fields};

// Returns why a change breaks the content rules, or null if it follows them. A change is judged by the rules
// version it carries, so a newer app gives an old change the same verdict an older one did.
export function contentProblem(
  workspaceIdHex: string,
  entityType: string,
  entityIdHex: string,
  action: string,
  payload: Fields,
  existing: Existing,
  rules: number,
  ctx: Context
): string | null {
  // A field of the wrong type, from another member's app, is refused like any bad field: it must not stop sync.
  try {
    return problemOf(
      workspaceIdHex,
      entityType,
      entityIdHex,
      action,
      payload,
      existing,
      rules,
      ctx
    );
  } catch (e) {
    if (e instanceof readers.Malformed) return 'bad_field';
    throw e;
  }
}

/**
 * Find why a change breaks the content rules (contentProblem, without its
 * guard for fields of the wrong type).
 *
 * @param workspaceIdHex - The workspace's ID, as hex.
 * @param entityType - The record's type.
 * @param entityIdHex - The record's ID, as hex.
 * @param action - create, update, delete or restore.
 * @param payload - The fields the change sends.
 * @param existing - The record as it is before the change.
 * @param rules - The content rules version the change carries.
 * @param ctx - What the rules can look up in the workspace.
 * @returns The problem's code, or null.
 * @throws Malformed if a field has the wrong type.
 */
function problemOf(
  workspaceIdHex: string,
  entityType: string,
  entityIdHex: string,
  action: string,
  payload: Fields,
  existing: Existing,
  rules: number,
  ctx: Context
): string | null {
  const rule = Object.hasOwn(ENTITIES, entityType)
    ? ENTITIES[entityType]
    : null;
  if (!rule || rule.since > rules) return 'unknown_entity_type';
  if (rule.entityIdIs === 'workspace' && entityIdHex !== workspaceIdHex)
    return 'wrong_entity_id';
  const ruleFields = Object.entries(rule.fields).filter(
    ([, f]) => (f.since ?? rule.since) <= rules
  );
  const known = new Map(ruleFields);
  const names = Object.keys(payload);
  if (names.some(n => !known.has(n) || !known.get(n)!.rule(payload[n], rules)))
    return 'bad_field';
  const id = hexBytes(entityIdHex);
  if (action === 'create') {
    const optional = (f: Field) =>
      f.optional === true ||
      (typeof f.optional === 'number' && rules >= f.optional);
    if (ruleFields.some(([n, f]) => !optional(f) && !names.includes(n)))
      return 'missing_field';
    const problem =
      rule.check?.(payload, null, id, ctx, payload, rules) ?? null; // valid, but ignored if the entity already exists
    return (
      problem ??
      (payload.rule !== undefined && rules >= 17 && repeatable(entityType)
        ? occurrenceProblem(entityType, payload, id, ctx)
        : null)
    );
  }
  if (action === 'restore') {
    // version 15: a deleted record back as it was, checked as if it were new
    if (rules < 15 || !RESTORABLE.includes(entityType)) return 'not_restorable';
    // A budget head starts again empty, from a later day (`from`), so its money starts after the restore; nothing else is sent.
    if (names.some(n => entityType !== 'head' || n !== 'from'))
      return 'bad_field';
    if (entityType === 'head' && !names.length) return 'missing_field';
    if (!existing.exists) return 'no_such_entity';
    if (!existing.deleted) return 'not_deleted';
    const back = {...existing.fields, ...payload};
    if (
      entityType === 'head' &&
      readers.str(payload.from) <= readers.str(existing.fields?.from)
    )
      return 'bad_field';
    const {choices: _c, reshared: _r, ...made} = back; // answers and later shares were checked when they came
    return rule.check?.(back, null, id, ctx, made, rules, true) ?? null;
  }
  if (!existing.exists || existing.deleted) return 'no_such_entity';
  const was = existing.fields ?? {};
  if (action === 'update') {
    if (names.some(n => known.get(n)!.fixed)) return 'fixed_field';
    if (names.some(n => known.get(n)!.once && n in was)) return 'already_set';
    if (!names.length) return 'nothing_to_change';
    return (
      rule.check?.({...was, ...payload}, was, id, ctx, payload, rules) ?? null
    );
  }
  if (!rule.deletable) return 'not_deletable';
  if (names.length) return 'bad_field';
  return rule.check?.(null, was, id, ctx, payload, rules) ?? null;
}

const repeatable = (t: string) => REPEAT_KINDS.includes(t) || t === 'refund'; // a refund naming a rule: bad_field
const hexBytes = (h: string) =>
  Uint8Array.from(h.match(/../g) ?? [], b => parseInt(b, 16));
