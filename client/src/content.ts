// The content rules (protocol.md, "Validity", rule 4). Devices check them on
// each change, after they decrypt it.
// The server cannot read content, so it does not check these rules.
// RULES_VERSION goes into the envelope of each change. Increase it each time
// that these rules change. Also increase MIN_RULES_VERSION on the server when
// old apps must stop writing.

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
// A rule for the value of a field. `rules` is the version that the change
// carries.
type FieldRule = (v: Value, rules: number) => boolean;
export const TYPE_MAX = 30;
// The number of days that an invite link works, as the engine writes it and
// the invite sheet shows it.
export const INVITE_DAYS = 7;

/**
 * Make a rule for text that is not blank, with at most `max` characters.
 *
 * @param max - The maximum number of characters.
 * @returns The rule.
 */
const text =
  (max: number): FieldRule =>
  v =>
    typeof v === 'string' && v.trim().length > 0 && Array.from(v).length <= max;
/**
 * Check a note: text with at most NOTE_MAX characters.
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
const note: FieldRule = v =>
  typeof v === 'string' && Array.from(v).length <= NOTE_MAX; // "" clears it
/**
 * Check a boolean.
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
const bool: FieldRule = v => typeof v === 'boolean';
/**
 * Check a currency code: three capital letters.
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
const currency: FieldRule = v => typeof v === 'string' && /^[A-Z]{3}$/.test(v);
/**
 * Check the number of minor digits of a currency: an integer from 0 to 3.
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
const minor: FieldRule = v =>
  Number.isInteger(v) && readers.num(v) >= 0 && readers.num(v) <= 3;
/**
 * Check an amount, in the smallest unit of the currency.
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
const amount: FieldRule = v => Number.isSafeInteger(v);
/**
 * Check an amount that is more than 0.
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
const positive: FieldRule = v => Number.isSafeInteger(v) && readers.num(v) > 0;
/**
 * Check a reference: the ID of a different entity, or the ID of a user.
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
const ref: FieldRule = v => v instanceof Uint8Array && v.length === 16;
/**
 * Make a rule for one value of a list.
 *
 * @param keys - The values that the rule accepts.
 * @returns The rule.
 */
const oneOf =
  (keys: string[]): FieldRule =>
  v =>
    typeof v === 'string' && keys.includes(v);
/**
 * Check an amount that is not 0.
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
const nonZero: FieldRule = v => Number.isSafeInteger(v) && v !== 0;
/**
 * Check a list of at most 100000 references.
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
const refs: FieldRule = v =>
  Array.isArray(v) && v.length <= 100000 && v.every(ref);
// Version 24 (step 6, part 2): tags are lower-case words with hyphens between
// them (1a). Each tag has at most TAG_MAX characters, and an entry has at most
// TAGS_MAX tags (12b).
export const TAG_MAX = 50;
export const TAGS_MAX = 30;
// The alphabet of tags. The rule and the typing use this one definition
// (review C.2.9).
const TAG_WORD = '[\\p{Ll}\\p{Lo}\\p{Lm}\\p{M}\\p{N}]';
const TAG_RE = new RegExp(`^${TAG_WORD}+(-${TAG_WORD}+)*$`, 'u');
const NOT_TAG = new RegExp(`[^${TAG_WORD.slice(1, -1)}-]`, 'gu');
/**
 * Tell if a value is a tag.
 *
 * @param v - The value.
 * @returns True if the value is a tag.
 */
export const isTag = (v: unknown): v is string =>
  typeof v === 'string' && Array.from(v).length <= TAG_MAX && TAG_RE.test(v);
/**
 * Make a tag from the text that the user typed (1a).
 *
 * The function makes the text lower case, and changes spaces to hyphens. It
 * removes other marks, and keeps at most TAG_MAX characters.
 *
 * @param s - The typed text.
 * @returns The tag, or "" if no characters stay.
 */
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
/**
 * Split typed tags at commas, at semicolons, or at spaces before a "#".
 *
 * The function normalizes each tag, and keeps each tag one time, in sequence.
 * The column of an import also uses this function.
 *
 * @param s - The typed text.
 * @returns The tags.
 */
export const splitTags = (s: string): string[] => [
  ...new Set(
    s
      .split(/[;,]|\s+#|^#/)
      .map(x => normTag(x))
      .filter(Boolean)
  ),
];
/**
 * Check a list of tags: at most TAGS_MAX tags, each one time.
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
const tagList: FieldRule = v =>
  Array.isArray(v) &&
  v.length <= TAGS_MAX &&
  v.every(isTag) &&
  new Set(v).size === v.length;
/**
 * Check a date as "YYYY-MM-DD" that exists in the calendar.
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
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

// The fixed types of an account. The type "own" is a type that the user named
// (`own_type`), held or owed (`owed`). A new type needs a new version.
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
/**
 * Tell if Books counts an account as owed.
 *
 * These accounts are owed: cards, loans taken, and your own type when it has
 * the mark "owed".
 *
 * @param type - The type of the account.
 * @param owed - The `owed` field of the account.
 * @returns True if the account is owed.
 */
export const owes = (type: string, owed: boolean): boolean =>
  type === 'card' || type === 'loan_taken' || (type === 'own' && owed);
/**
 * Check the type of an account.
 *
 * From version 5, the loan types are also correct.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
const accountType: FieldRule = (v, rules) =>
  typeof v === 'string' &&
  (ACCOUNT_TYPES.includes(v) || (rules >= 5 && LOAN_TYPES.includes(v)));
/**
 * Make a rule for an integer from `min` to `max`.
 *
 * @param min - The lowest value.
 * @param max - The highest value.
 * @returns The rule.
 */
const whole =
  (min: number, max: number): FieldRule =>
  v =>
    Number.isInteger(v) && readers.num(v) >= min && readers.num(v) <= max;
const unit = oneOf(UNITS);
// The terms of a loan (loan.ts, `Segment`). There is one set for each EMI at
// which the terms changed, and the first set is from EMI 1. The rules check
// only the shape and the ranges. The plan can use all the values that they
// allow.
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
/**
 * Check one set of the terms of a loan.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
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
/**
 * Check the terms of a loan.
 *
 * There are at most 100 sets, and the first set is from EMI 1. Each other set
 * starts after the start of the previous set, and before its end.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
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
// The layouts of amounts in the file of a bank (version 12). The amounts are in
// two columns (out, in), or in one signed column. Or they are in one column
// with Dr/Cr next to it.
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
// The colors of a budget group (version 7): neutral and the 24 colors of
// design.md. They are here because a new color needs a new version.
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
/**
 * Tell if a value is a map.
 *
 * @param x - The value.
 * @returns True if the value is a map.
 */
const isMap = (x: Value): x is Fields =>
  typeof x === 'object' &&
  x !== null &&
  !Array.isArray(x) &&
  !(x instanceof Uint8Array);
/**
 * Check a count: an integer that is not negative.
 *
 * The value 0 means none, because a field stays after it is set.
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
const count: FieldRule = v => Number.isSafeInteger(v) && readers.num(v) >= 0;
/**
 * Check the parts of the members.
 *
 * Each member occurs one time, and the parts add up to SHARES. An empty list
 * ([]) means none.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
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
/**
 * Check the shares of a head for when the members change (version 9).
 *
 * Each set of shares starts on a day, as the ratio of Home does.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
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
/**
 * Check the heads of the share for a month (version 9).
 *
 * Each head of the household has its name, and your part of it.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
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

/**
 * Check the ratio of Home: the parts of the members from a day on.
 *
 * The days are in sequence. The code only adds to the ratio. If two changes
 * add the same day at the same time, the second change gets "already set".
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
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
/**
 * Check the expected income (version 8).
 *
 * This is an amount in the main currency for each month, from the first day of
 * a month. The days are in sequence. The code only adds to the list.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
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
/**
 * Check the answer of a target in the plan of a draft (version 20, 10a).
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 * @throws Malformed if a field has an incorrect type.
 */
const answer: FieldRule = (v, rules) =>
  (isMap(v) && !Object.keys(v).length) ||
  (isMap(v) &&
    CHOICES.includes(readers.str(v.choice)) &&
    (v.choice === 'raise' ? positive(v.target, rules) : !('target' in v)) &&
    (v.choice === 'more_time' || (v.choice === 'raise' && 'by' in v)
      ? date(v.by, rules)
      : !('by' in v)) &&
    Object.keys(v).length === 1 + +('target' in v) + +('by' in v));
// Version 20: what a draft or a model holds for a budget head. The plan of a
// draft can also hold the answer of a target and a note (10a).
const PLAN: Record<string, FieldRule> = {
  /**
   * Check the amount of a plan.
   *
   * @param v - The value.
   * @param r - The rules version of the change.
   * @returns True if the value obeys the rule.
   */
  amount: (v, r) => count(v, r),
  /**
   * Check the number of years of a plan: 0, or 2 to 50.
   *
   * @param v - The value.
   * @param r - The rules version of the change.
   * @returns True if the value obeys the rule.
   */
  every: (v, r) => v === 0 || whole(2, 50)(v, r),
  /**
   * Check the target of a plan.
   *
   * @param v - The value.
   * @param r - The rules version of the change.
   * @returns True if the value obeys the rule.
   */
  target: (v, r) => count(v, r),
  /**
   * Check the date of a target: "" or a date.
   *
   * @param v - The value.
   * @param r - The rules version of the change.
   * @returns True if the value obeys the rule.
   */
  by: (v, r) => v === '' || date(v, r),
  /**
   * Check the shares of a plan.
   *
   * @param v - The value.
   * @param r - The rules version of the change.
   * @returns True if the value obeys the rule.
   */
  shares: (v, r) => shares(v, r),
  /**
   * Check the amount of a plan in the main currency.
   *
   * @param v - The value.
   * @param r - The rules version of the change.
   * @returns True if the value obeys the rule.
   */
  amount_main: (v, r) => count(v, r),
  /**
   * Check the note of a plan.
   *
   * @param v - The value.
   * @param r - The rules version of the change.
   * @returns True if the value obeys the rule.
   */
  note: (v, r) => note(v, r),
  answer,
  /**
   * Check if a plan is paused, from version 21.
   *
   * @param v - The value.
   * @param r - The rules version of the change.
   * @returns True if the value obeys the rule.
   */
  paused: (v, r) => r >= 21 && bool(v, r),
  /**
   * Check how a head stops, from version 21 (step 5, part 2).
   *
   * @param v - The value.
   * @param r - The rules version of the change.
   * @returns True if the value obeys the rule.
   */
  stop: (v, r) => r >= 21 && stopRule(v, r),
};
// The values that a plan holds, which drafts and models carry, from PLAN
// (review C.2.4). PLAN_EMPTY has the empty value of each.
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
/**
 * Make the fields of a plan for an entity type.
 *
 * @param optional - True if each field is optional.
 * @returns The fields, each with its rule.
 */
function planFields(
  optional: boolean
): Record<string, {rule: FieldRule; optional: boolean}> {
  return Object.fromEntries(
    Object.entries(PLAN).map(([k, rule]) => [k, {rule, optional}])
  );
}
/**
 * Check a plan: each key is in PLAN, and each value obeys its rule.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
const plan: FieldRule = (v, rules) =>
  isMap(v) &&
  Object.entries(v).every(
    ([k, x]) => Object.hasOwn(PLAN, k) && PLAN[k](x, rules)
  );
/**
 * Check the plans of a model by head: at most 2000, each by the hex ID of a
 * head.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
const planHeads: FieldRule = (v, rules) =>
  isMap(v) &&
  Object.keys(v).length <= 2000 &&
  Object.entries(v).every(
    ([k, x]) => /^[0-9a-f]{32}$/.test(k) && plan(x, rules)
  );
// Version 21: a head can stop from the month of a model (5a, 6a, 8b). The head
// merges into one head, splits among other heads by parts of SHARES (2a, PR 2),
// or closes.
export const STOPS = ['merge', 'split', 'close'];
/**
 * Check how a head stops.
 *
 * The value is empty, or "close", or a "merge" into one head, or a "split"
 * into 1 to 20 heads. The parts of the heads add up to SHARES.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 * @throws Malformed if a field has an incorrect type.
 */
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
// Version 22 (step 5, part 3): the places of a what-if scenario (15a). Each
// place is a head, group or account. It has an amount (in the main currency,
// 8a), a part of the income in SHARES, or the rest (6a, PR 3). Each place
// occurs one time, and the rest occurs at most one time.
const PLACE_REFS = ['head', 'group', 'account'];
/**
 * Tell if a value is one place of a scenario.
 *
 * @param x - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value is a place.
 */
const isPlace = (x: Value, rules: number) =>
  isMap(x) &&
  Object.keys(x).length === 2 &&
  PLACE_REFS.filter(k => k in x).length === 1 &&
  PLACE_REFS.every(k => !(k in x) || ref(x[k], rules)) &&
  (('amount' in x && count(x.amount, rules)) ||
    ('part' in x && whole(1, SHARES)(x.part, rules)) ||
    ('rest' in x && x.rest === true));
/**
 * Check the places of a scenario.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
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
/**
 * Find a place that names a head, group or account that is not live.
 *
 * A place cannot name a Home head.
 *
 * @param items - The places.
 * @param ctx - The rest of the workspace.
 * @returns "no_head", "no_group" or "no_account", or null if all the places are
 * correct.
 * @throws Malformed if a field has an incorrect type.
 */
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

/**
 * Check the heads that a stop names.
 *
 * Each head must be live, not a Home head, not the head that stops, and in
 * the currency of the head that stops.
 *
 * @param stop - The stop, or undefined.
 * @param head - The ID of the head that stops.
 * @param ctx - The rest of the workspace.
 * @returns "no_head" or "bad_field", or null if the heads are correct.
 * @throws Malformed if a field has an incorrect type.
 */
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
// Version 23 (step 5, part 4): the month's day from a month on ("YYYY-MM").
// It is a day or the last working day. Also the months that started early,
// each on a day before its planned start. The oldest is first, and each month
// occurs one time.
/**
 * Tell if a value is a month as "YYYY-MM".
 *
 * @param v - The value.
 * @returns True if the value is a month.
 */
const ym = (v: Value) =>
  typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
/**
 * Tell if the values of a key increase from each item to the next.
 *
 * @param items - The items.
 * @param k - The key.
 * @returns True if each value is more than the previous value.
 */
const ascending = (items: Fields[], k: string) =>
  items.every(
    (x, i) => i === 0 || readers.str(items[i - 1][k]) < readers.str(x[k])
  );
/**
 * Check the sets of the month's day.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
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
/**
 * Check the months that started early.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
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
/**
 * Check the list of what a model changed.
 *
 * Each item is the hex ID of a head, "expected" or "ratio".
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
const changedList: FieldRule = v =>
  Array.isArray(v) &&
  v.length <= 2000 &&
  v.every(
    x => typeof x === 'string' && /^([0-9a-f]{32}|expected|ratio)$/.test(x)
  );
/**
 * Decode a hex ID to bytes.
 *
 * @param h - The hex ID.
 * @returns The bytes.
 */
const fromHexId = (h: string): Bytes =>
  Uint8Array.from(h.match(/../g)!.map(b => parseInt(b, 16)));
/**
 * Tell if a date is the first day of its month in this workspace.
 *
 * @param d - The date.
 * @param ctx - The rest of the workspace.
 * @returns True if the date starts a month. False if the workspace has no
 * month's day.
 */
const isMonthStart = (d: string, ctx: Context): boolean => {
  const w = ctx.workspace();
  return w?.month_day !== undefined && monthStart(d, monthDays(w)) === d;
};

// The choices of a target when it is reached, or when its month ends before it
// is reached (build.md, "Targets' choices"). `month` is the first day of the
// month for which the app asked. `raise` has a new target, and can have a new
// month. `more_time` has a new month.
export const CHOICES = ['pause', 'raise', 'stop', 'rest', 'more_time'];
/**
 * Check the choices of a target.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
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
// The accounts that a member lets a household use (version 6), on the profile
// of the member. Each ID is the ID of the personal account of the member.
const SHARED: Record<string, FieldRule> = {
  id: ref,
  name: text(NAME_MAX),
  currency,
  minor,
  opened: date,
  stopped: bool,
};
/**
 * Check the accounts that a member shares.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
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

// The pages of a saved view, and who sees it (version 24).
const VIEW_PATH = /^\/(|analytics\/(wide|over|pivot|trends(\/[0-9a-f]{32})?))$/;
// Version 26: a saved query has its SQL in `query` (step 6, part 4).
export const SQL_PATH = '/analytics/sql';
export const SQL_MAX = 8000;
export const VAR_TYPES = ['text', 'number', 'date'];
const VAR_SPEC: Record<string, FieldRule> = {
  /**
   * Check the name of a variable.
   *
   * @param v - The value.
   * @returns True if the value obeys the rule.
   */
  name: v => typeof v === 'string' && /^[a-z_][a-z0-9_]{0,39}$/.test(v),
  type: oneOf(VAR_TYPES),
  /**
   * Check the default value of a variable: text with at most 200 UTF-16 code
   * units.
   *
   * @param v - The value.
   * @returns True if the value obeys the rule.
   */
  default: v => typeof v === 'string' && v.length <= 200,
};
/**
 * Check the variables of a saved query.
 *
 * There are at most 20. Each has a name and a type, and each name occurs one
 * time.
 *
 * @param v - The value.
 * @param rules - The rules version of the change.
 * @returns True if the value obeys the rule.
 */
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

// Version 25 (step 6, part 3): exports, the snoozes of the reminder, and the
// settings of automated exports. The app keeps these settings, but does not
// run them.
export const EXPORT_KINDS = ['csv', 'json', 'db'];
export const AUTO_EVERY = ['off', 'week', 'month'];
export const AUTO_TO = ['download', 'folder', 'bucket'];
export const MY_EXPORTS_MAX = 400;
/**
 * Make a rule for a map with the given fields.
 *
 * @param spec - The rule for each field.
 * @param need - The fields that must be there.
 * @returns The rule.
 */
const fieldsOf =
  (spec: Record<string, FieldRule>, need: string[]): FieldRule =>
  (v, rules) =>
    isMap(v) &&
    need.every(k => k in v) &&
    Object.keys(v).every(k => Object.hasOwn(spec, k) && spec[k](v[k], rules));
/**
 * Make a rule for a list.
 *
 * @param item - The rule for each item.
 * @param max - The maximum length.
 * @param key - A field that must be different in each item, if there is one.
 * @returns The rule.
 */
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
// These are yours, in your personal workspace:
// - your exports of each workspace, the newest last.
// - the reminder of each workspace, snoozed or off.
// - the settings of your own automated exports for each workspace.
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

// `since`: the rules version that added the field.
// `optional`: a create does not have to include it. A number means from that
// version on.
// `fixed`: the create sets it, and it does not change after that.
// `once`: a change can add it later, and it does not change after that.
type Field = {
  rule: FieldRule;
  since?: number;
  optional?: boolean | number;
  fixed?: boolean;
  once?: boolean;
};

// The rest of the workspace as this change finds it (the log applies in seq
// order), for rules that use more than one entity.
export type Context = {
  account(id: Bytes): {fields: Fields; deleted: boolean} | null;
  // what its live entries add to its starting balance
  moved(account: Bytes): number;
  // the earliest date of its live entries
  firstEntry(account: Bytes): string | null;
  isMember(user: Bytes): boolean;
  // a live entry of one of the entry types
  entry(id: Bytes): {type: string; fields: Fields} | null;
  // an account of a member that the household can use (version 6)
  member(id: Bytes): {owner: Bytes; fields: Fields} | null;
  members(): Bytes[]; // the user IDs of the current members
  workspace(): Fields | null; // the record of the workspace itself
  group(id: Bytes): {fields: Fields; deleted: boolean} | null; // version 7
  head(id: Bytes): {fields: Fields; deleted: boolean} | null;
  headUsed(id: Bytes): boolean; // a live spend, refund or move names it
  groupHasHeads(id: Bytes): boolean; // a live budget head is in it
  // version 8: the leftover of a month has its account already
  leftover(month: string): boolean;
  // version 9: your live Home head for a household and currency
  homeHead(household: Bytes, currency: string): Bytes | null;
  // version 9: the share of a month for that Home head is written already
  share(head: Bytes, month: string): boolean;
  // version 10: a live starting amount for that head and account
  held(head: Bytes, account: Bytes): boolean;
  // version 10: it holds, or is owed, an amount for a head (foldHoldings)
  holds(account: Bytes, rules: number): boolean;
  // version 10: a live transfer or starting amount names it
  headNamed(head: Bytes): boolean;
  // version 11: the live EMI that pays the EMI of that loan due on that day
  emiFor(loan: Bytes, due: string): Bytes | null;
  importRec(id: Bytes): Fields | null; // version 12: the record of an import
  // version 12: the record of how the app reads the bank files of an account
  columnsFor(account: Bytes): Bytes | null;
  // version 16: who wrote the change. It is null if this is not known, for
  // example before the app writes the change.
  author: Bytes | null;
  // version 16: a current member with the earner role
  isEarner(user: Bytes): boolean;
  // version 16: a live settle entry names that transfer
  settles(transfer: Bytes): boolean;
  // version 17: the role of the member can add that type
  may(user: Bytes, type: string): boolean;
  // version 17: a recurring rule
  rule(id: Bytes): {fields: Fields; deleted: boolean} | null;
  // version 17: an occurrence that waits for a yes
  due(id: Bytes): Fields | null;
  // version 17: made from the rule and the date
  occurrenceId(rule: Bytes, due: string, tag: 'entry' | 'due'): Bytes;
  // version 19: the statement of a card, made from the card and its date
  statementId(account: Bytes, date: string): Bytes;
  // version 20: the plan of a budget head in a draft, made from the two IDs
  draftHeadId(draft: Bytes, head: Bytes): Bytes;
};

type EntityRule = {
  since: number;
  fields: Record<string, Field>;
  deletable: boolean;
  entityIdIs?: 'workspace'; // the entity ID must be the ID of the workspace.
  // The check runs on the entity as a change leaves it (`now`, null after a
  // delete). It also runs on the entity as the change found it (`was`, null
  // for a create).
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

// Entries change the balance of an account, and `effects()` covers each one.
// ALERTED_ENTRY_TYPES are the entries that a member adds by hand. If a
// different member changes one, the app tells the member who added it. The
// notification from the server does this too (protocol.md, "Push
// notifications", and the rule vectors).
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
// Version 15: RESTORABLE is what a `restore` can bring back after a delete
// (step 4, part 1).
// Version 18: REMIND_KINDS are the reminders that each person can turn off
// (step 4, part 4). Cards come with their dates.
// card: version 19. export: version 25.
export const REMIND_KINDS = ['waiting', 'day_before', 'emi', 'card', 'export'];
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
]; // debts: version 16. rules: version 17.

/**
 * Find the accounts that an entry changes, and what it adds to each.
 *
 * @param type - The type of the entry.
 * @param e - The fields of the entry.
 * @returns For each account, its ID and the amount.
 * @throws Malformed if a field has the wrong type.
 */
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
/**
 * Find the accounts that an entry names, for the types that `effects()` covers.
 *
 * The list does not include a field that is not set yet. This occurs in a
 * change that the code applies again from the start.
 *
 * @param type - The type of the entry.
 * @param e - The fields of the entry.
 * @returns The IDs of the accounts.
 */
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
/**
 * Tell if an EMI is paid.
 *
 * An EMI (version 11) on a loan taken is paid, and names a budget head. An EMI
 * on a loan given is received, and names no budget head.
 *
 * @param e - The fields of the EMI.
 * @returns True if the EMI names a budget head.
 */
export const emiPaid = (e: Fields): boolean => e.head !== undefined;
/**
 * Calculate the interest of an EMI: its amount minus its principal.
 *
 * @param e - The fields of the EMI.
 * @returns The interest.
 * @throws Malformed if a field has the wrong type.
 */
export const emiInterest = (e: Fields): number =>
  readers.num(e.amount) - readers.num(e.principal);

/**
 * Find the budget heads that a spend, refund or move changes, and what it adds
 * to each, in the currency of each head (version 7).
 *
 * @param type - The type of the entry.
 * @param e - The fields of the entry.
 * @returns For each budget head, its ID and the amount.
 * @throws Malformed if a field has the wrong type.
 */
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
  // imported, and no budget head yet (version 12)
  if (type === 'spend' && e.head === undefined) return [];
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
/**
 * Tell if an account can hold money for a long-term head (version 10).
 *
 * @param a - The fields of the account.
 * @param head - The fields of the head.
 * @returns True if the account is in the currency of the head, is not owed, and
 * is not a loan. False if the account or the head is undefined.
 * @throws Malformed if a field has an incorrect type.
 */
export const canHold = (
  a: Fields | undefined,
  head: Fields | undefined
): boolean =>
  !!a &&
  !!head &&
  a.currency === head.currency &&
  !owes(readers.str(a.type), a.owed === true) &&
  !LOAN_TYPES.includes(readers.str(a.type));
/**
 * Find what an entry adds to what an account holds for a long-term head
 * (version 10).
 *
 * This is only for accounts that can hold money for a head. These are the
 * accounts of the workspace itself, in the currency of the head, and not owed
 * (`canHold`).
 * A transfer that names a head moves the money. A spend or refund on a head,
 * from such an account, removes the money or returns it. A starting amount puts
 * the money there.
 *
 * @param type - The type of the entry.
 * @param e - The fields of the entry.
 * @param account - A function that finds the fields of an account.
 * @param head - A function that finds the fields of a head.
 * @returns For each account, the ID of the account, the ID of the head and the
 * amount.
 * @throws Malformed if a field has an incorrect type.
 */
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
/**
 * Compare two IDs.
 *
 * @param a - The first ID.
 * @param b - The second ID.
 * @returns True if the IDs are the same.
 */
const sameId = (a: Bytes, b: Bytes) =>
  a.length === b.length && a.every((x, i) => x === b[i]);
/**
 * Encode bytes as hex.
 *
 * @param b - The bytes.
 * @returns The hex text.
 */
const hexOf = (b: Bytes) =>
  Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

// What each account holds for each long-term head (version 10, protocol.md).
// The key is the hex of the account and then the hex of the head. Below zero,
// the head owes the money to the account.
// The code applies the entries by date, with `held` first. A transfer takes
// from an account at most what it holds for the head, because the rest was not
// anywhere yet. A spend can take more (13b).
// From version 14, entries on the same day go by their position in the log
// (seq, with unsent entries last). Before version 14, they go by kind in
// HELD_ORDER (review A.4). `applied` is the effect of each entry as counted.
export const HELD_ORDER = ['held', 'transfer', 'spend', 'refund', 'emi'];
export type HeldItem = {type: string; fields: Fields; seq: number};
/**
 * Find the position of a kind among the entries on the same day, before
 * version 14.
 *
 * @param t - The type of the entry.
 * @returns Its index in HELD_ORDER.
 */
const rank = (t: string) => HELD_ORDER.indexOf(t);
export type Holdings = Map<string, number> & {
  applied: Array<{date: string; type: string; head: string; n: number}>;
};
/**
 * Calculate what each account holds for each long-term head.
 *
 * The comment above HELD_ORDER tells how.
 *
 * @param items - The live entries, each with its seq.
 * @param account - A function that finds the fields of an account.
 * @param head - A function that finds the fields of a head.
 * @param rules - The rules version of the change.
 * @returns The holdings, and `applied`.
 */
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

/**
 * Tell if the account of a member is closed to the household.
 *
 * It is closed after the member stops the share of it, or if the owner is not a
 * member.
 *
 * @param accountFields - The fields of the account.
 * @param ownerIsMember - True if the owner of the account is a member.
 * @returns True if the account is closed.
 */
export const memberAccountClosed = (
  accountFields: Fields,
  ownerIsMember: boolean
): boolean => accountFields.stopped === true || !ownerIsMember;

/**
 * Find an account that an entry names: an account of the workspace itself, or
 * an account of a member.
 *
 * @param ctx - The rest of the workspace.
 * @param id - The ID of the account.
 * @returns The account, or null if there is no account with that ID. An account
 * of a member has `member`, and `closed` from `memberAccountClosed`.
 */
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

/**
 * Make the check for an entry type.
 *
 * Entries are only on open accounts, with a date on or after the starting day
 * of each account. Stricter account rules depend on entries, which only
 * version 3 apps make. Thus these rules apply for all the versions that a
 * change carries.
 *
 * @param type - The type of the entry.
 * @returns The check.
 * @throws Malformed if a field has an incorrect type.
 */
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
    // A transfer that settles a debt (version 16) keeps its money and accounts
    // until a member deletes the settle entry. Settle entries exist only from
    // version 16, so this applies for all the versions that a change carries.
    if (
      type === 'transfer' &&
      was &&
      (!now || ['from', 'to', 'amount', 'amount_to'].some(k => k in sent)) &&
      ctx.settles(id)
    )
      return 'settles_debt';
    for (const [a] of was ? effects(type, was) : [])
      // its balance would change
      if (find(ctx, a)?.fields.closed === true) return 'account_closed';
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
    // The account of a member takes transfers, with an account of the household
    // itself on the other side. From version 9, it also takes the spends and
    // refunds of the household.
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
      // version 12: an import that is not undone added it, into one of the
      // accounts of the import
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

/**
 * Tell if an entry needs a second amount, because the currencies are different.
 *
 * Two currencies need two amounts (review C.1.2). The screens ask these
 * functions, so they ask for what the rules want.
 *
 * @param entryCurrency - The currency of the entry.
 * @param other - The other currency.
 * @returns True if the currencies are different.
 */
export const needsSecond = (entryCurrency: unknown, other: unknown): boolean =>
  entryCurrency !== other;
/**
 * Tell if an entry needs an amount in the main currency.
 *
 * @param entryCurrency - The currency of the entry.
 * @param main - The main currency, if it is set.
 * @returns True if the main currency is set, and is different from the currency
 * of the entry.
 */
export const needsMain = (
  entryCurrency: unknown,
  main: unknown
): main is string =>
  typeof main === 'string' && main !== '' && entryCurrency !== main;
/**
 * Check that a necessary second amount is there, and that an unnecessary one is
 * not there.
 *
 * The value 0 means none. This is one rule, written one time (C.2.5).
 *
 * @param need - True if the entry needs the second amount.
 * @param second - The second amount.
 * @returns "missing_field" or "bad_field", or null if there is no problem.
 * @throws Malformed if a field has an incorrect type.
 */
const pair = (need: boolean, second: Value | undefined): string | null => {
  const has = (readers.opt(readers.num)(second) ?? 0) > 0;
  return need && !has ? 'missing_field' : !need && has ? 'bad_field' : null;
};

/**
 * Find what an entry moves on one of its sides.
 *
 * The "to" side of a transfer is in the currency of `to` when the currencies
 * are different (review C.2.13).
 *
 * @param e - The fields of the entry.
 * @param side - The side: "from" or "to".
 * @returns The amount.
 * @throws Malformed if a field has the wrong type.
 */
export const sideAmount = (e: Fields, side: string): number =>
  side === 'to'
    ? readers.opt(readers.num)(e.amount_to) || readers.num(e.amount)
    : readers.num(e.amount);

// Debts between members (version 16). `paid_by` paid for `paid_for`, who owes
// the money. In a settle entry, `paid_by` returns the money to `paid_to`.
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
/**
 * Make the check for a debt or a settle entry.
 *
 * The entry names two different persons. A new debt names only current members.
 * Each member who can add a debt can record a debt between two members (10a).
 * The member who recorded it, one of the two persons, or an earner can change
 * or delete it (5a). One of its two persons or an earner makes a settle entry
 * (4a).
 *
 * @param other - The field of the other person: "paid_for" or "paid_to".
 * @returns The check.
 * @throws Malformed if a field has an incorrect type.
 */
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
    /**
     * Tell if a user is one of the persons of the entry, or recorded it.
     *
     * A user who recorded the entry counts only for a change, a delete or a
     * restore.
     *
     * @param u - The user ID, or null.
     * @returns True if the user is one of these persons.
     */
    const party = (u: Bytes | null) =>
      !!u &&
      [x.paid_by, x[other], ...(was || restoring ? [x.recorded_by] : [])].some(
        y => sameId(readers.bytes(y), u)
      );
    // Not limited for a new or restored debt: each member who can add a debt
    // can do it.
    const limited = other === 'paid_to' || was !== null;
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

/**
 * Check the amount of a transfer in the main currency (version 24, 16a).
 *
 * A transfer with no side in the main currency tells its amount in the main
 * currency.
 *
 * @param now - The transfer as the change leaves it.
 * @param was - The entity as the change found it, or null for a create.
 * @param ctx - The rest of the workspace.
 * @param sent - The fields that the change sends.
 * @param rules - The rules version of the change.
 * @param restoring - True for a restore.
 * @returns "missing_field" or "bad_field", or null if there is no problem.
 */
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

/**
 * Make the check for a spend or a refund (version 7).
 *
 * A spend or refund is an entry on one account, against one live budget head.
 * It has the two amounts when their currencies are different.
 *
 * @param type - The type of the entry.
 * @returns The check.
 * @throws Malformed if a field has an incorrect type.
 */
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
    // Version 24 (15b): from an account that is not in the main currency, the
    // amount in the main currency is necessary. If the head is in the main
    // currency, that amount is the amount of the head.
    const main = ctx.workspace()?.currency;
    const p = pair(needsMain(accountCurrency, main), now.amount_main);
    if (p) return p;
    return h.fields.currency === main &&
      (readers.opt(readers.num)(now.amount_main) ?? 0) > 0 &&
      now.amount_main !== now.amount_head
      ? 'bad_field'
      : null;
  };
/**
 * Tell if the code checks the amount of a spend, refund or transfer in the main
 * currency (version 24).
 *
 * The code checks it for a new entry, or for a change to its accounts, head or
 * amounts in other currencies. It does not check it for a restore, or for the
 * entry of a rule. The code checked the rule when a member made it. It also
 * does not check it for an entry of an import, or for an imported spend that
 * gets its first head. The sums in the main currency do not include the entries
 * that do not have this amount, and count them.
 *
 * @param now - The entry as the change leaves it.
 * @param was - The entity as the change found it, or null for a create.
 * @param sent - The fields that the change sends.
 * @param rules - The rules version of the change.
 * @param restoring - True for a restore.
 * @param keys - The fields whose change causes the check.
 * @returns True if the code checks the amount.
 */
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

/**
 * Check the amount in the main currency (version 8).
 *
 * An amount in a currency that is not the main currency of the workspace also
 * tells its value in the main currency. The value 0 means none.
 *
 * @param accountCurrency - The currency of the amount.
 * @param now - The entity as the change leaves it.
 * @param ctx - The rest of the workspace.
 * @param rules - The rules version of the change.
 * @returns "missing_field" or "bad_field", or null if there is no problem.
 */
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

// The plan of a head, by kind, with the "none" value of each field. A member
// cannot remove a field after it is set. This is one list (review C.2.7).
export const PLAN_NONE: Fields = {
  amount: 0,
  every: 0,
  target: 0,
  by: '',
  refill: false,
  amount_main: 0,
};

// the import that added it
const IMPORT: Field = {rule: ref, since: 12, optional: true, fixed: true};
// Version 17: the recurring rule that made it, and the date when it was due
// (before a move for a weekend).
const RULE: Field = {rule: ref, since: 17, optional: true, fixed: true};
const RULE_DUE: Field = {rule: date, since: 17, optional: true, fixed: true};
// [] after there were some tags
const TAGS: Field = {rule: tagList, since: 24, optional: true};
const ON_HEAD: Record<string, Field> = {
  account: {rule: ref},
  head: {rule: ref, optional: 12},
  amount: {rule: positive}, // in the currency of the account
  // in the currency of the head, only when the two currencies are different.
  // 0 means none.
  amount_head: {rule: count, optional: true},
  // in the main currency, when the currency of the account is different. 0
  // means none.
  amount_main: {rule: count, since: 24, optional: true},
  tags: TAGS,
  date: {rule: date},
  note: {rule: note, optional: true},
  import: IMPORT,
  rule: RULE,
  rule_due: RULE_DUE,
};

/**
 * Tell if the parts of the members are for exactly the current members.
 *
 * @param parts - The parts.
 * @param ctx - The rest of the workspace.
 * @returns True if each current member has one part, and only they have parts.
 */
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
/**
 * Check a one-off change of a rule by date.
 *
 * It has a due date, and it can have `skip` and fields from ONCE_FIELDS.
 *
 * @param v - The value.
 * @returns True if the value obeys the rule.
 */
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

/**
 * Find the loan of an EMI rule, with its schedule.
 *
 * @param r - The fields of the rule.
 * @param ctx - The rest of the workspace.
 * @returns The loan, or null.
 */
const ctxLoan = (r: Fields, ctx: Context): Loan | null =>
  ruleLoan(r, id => ctx.account(id));

/**
 * Check that the rule makes this date, and that the date is not skipped.
 *
 * @param r - The fields of the rule.
 * @param due - The date.
 * @param ctx - The rest of the workspace.
 * @returns "not_due" or "skipped", or null if there is no problem.
 */
function dueProblem(r: Fields, due: string, ctx: Context): string | null {
  const loan = ctxLoan(r, ctx);
  if (r.kind === 'emi' && !loan) return 'not_due';
  if (!makes(datesOf(r), due, loan)) return 'not_due';
  return onceFor(r, due)?.skip ? 'skipped' : null;
}

/**
 * Check the entry of a rule as a new entry of its kind: its fields, then its
 * own checks.
 *
 * @param type - The type of the entry.
 * @param e - The fields of the entry.
 * @param ctx - The rest of the workspace.
 * @param rules - The rules version of the change.
 * @returns The code of the problem, or null if there is no problem.
 */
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
  /**
   * Tell if a field is optional in this rules version.
   *
   * @param f - The field.
   * @returns True if the field is optional.
   */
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

/**
 * Check that an entry that a rule made is the entry that the rule makes on that
 * date (version 17).
 *
 * The entry has the ID made from the rule and the date (3a). A rule that asks
 * first accepts what the person confirmed, when its occurrence is waiting (or
 * on its first date).
 *
 * @param type - The type of the entry.
 * @param now - The entry as the change leaves it.
 * @param id - The ID of the entry.
 * @param ctx - The rest of the workspace.
 * @returns The code of the problem, or null if there is no problem.
 * @throws Malformed if a field has an incorrect type.
 */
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

// Rule 2 decides who can write each type (scopes). Only its member can write a
// profile.
const ENTITIES: Record<string, EntityRule> = {
  workspace: {
    since: 1,
    // From version 2, a member can make the record of a workspace with only its
    // main currency. A personal workspace has no name.
    fields: {
      name: {rule: text(NAME_MAX), optional: 2},
      currency: {rule: currency, since: 2, optional: true},
      // a month without it starts on its last day
      month_day: {rule: whole(1, 31), since: 7, optional: true, once: true},
      // the day from a month on (step 5, part 4)
      days: {rule: daySets, since: 23, optional: true},
      // the months that started early
      early: {rule: earlyStarts, since: 23, optional: true},
      ratio: {rule: ratio, since: 7, optional: true},
      expected: {rule: expected, since: 8, optional: true},
      // for the user, on all the devices of the user. It is only in the
      // personal workspace of the user.
      stickers: {rule: bool, since: 13, optional: true},
      // Version 18: when your reminders come, and the kinds that you turned
      // off. These are yours, so they are only in your personal workspace.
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
      // for the workspace, which earners set (13b: the app keeps it, but does
      // not run it)
      auto_export: {rule: autoExport, since: 25, optional: true},
    },
    deletable: false,
    entityIdIs: 'workspace',
    // The earlier days of the ratio stay as they were. A new day shares among
    // all the current members. From version 8, the main currency stays after it
    // is set. A member sets the expected income one time, from the first day of
    // a month, after the month's day and the currency are set.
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
        // version 23: from the day as set, each month after the previous one
        // (16a)
        if (w.month_day === undefined) return 'missing_field';
        const d = monthDays(w);
        // If no sets stay, the month uses the one day again.
        const problem = typeof d === 'number' ? null : scheduleProblem(d);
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
    // A shared account stays in the list (stopped, not removed) in its
    // currency. Its starting day stays on or before the first entry of Home
    // with it.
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
      opening: {rule: amount}, // signed as held: a card that owes 100 is -100
      opened: {rule: date},
      closed: {rule: bool, optional: true},
      // For a loan (version 5): the person who got the loan (a loan given), and
      // the amount borrowed or lent. Also the day of the first EMI, and its
      // terms. An empty list ([]) means no schedule.
      lent_to: {rule: text(NAME_MAX), since: 5, optional: true},
      principal: {rule: positive, since: 5, optional: true},
      first_emi: {rule: date, since: 5, optional: true},
      terms: {rule: terms, since: 5, optional: true},
      // what stayed to pay when the user added the EMIs, if the app calculates
      // them from it (12b)
      emi_base: {rule: positive, since: 5, optional: true},
      emi_base_on: {rule: date, since: 5, optional: true},
      // For a card (version 19): the day of the month when the bank makes its
      // statement, and the day when it is due (step 4, part 5).
      statement_day: {rule: whole(1, 31), since: 19, optional: true},
      due_day: {rule: whole(1, 31), since: 19, optional: true},
    },
    deletable: true, // only while it has no entries
    // A member can close an account only at a zero balance, and the balance
    // stays there. Its starting day stays on or before its first entry.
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
      amount: {rule: positive}, // in the currency of `from`
      // in the currency of `to`, only when the two currencies are different. 0
      // means none, because a field stays after it is set.
      amount_to: {rule: (v, r) => v === 0 || positive(v, r), optional: true},
      date: {rule: date},
      note: {rule: note, optional: true},
      // the long-term head that it is for. An account on one of the two sides
      // holds the money.
      head: {rule: ref, since: 10, optional: true},
      // in the main currency, when no side is in it (16a)
      amount_main: {rule: count, since: 24, optional: true},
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
      whose: {rule: ref}, // the user ID of a member
      date: {rule: date},
      note: {rule: note, optional: true},
      // in the main currency, when the currency of the account is different
      amount_main: {rule: count, since: 8, optional: true},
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
  // A difference that nobody could find, which the user recorded during a
  // reconciliation. It is signed as held, and it does not change. The user
  // deletes it if the user finds the cause.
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
  // A copy of a household transfer with the account of a member, in the
  // personal workspace of the member (version 6, protocol.md, D2). It is signed
  // as held. `where`, `other` and `recorded_by_name` tell the names that the
  // household used at that time.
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
      // Version 9: what it copies, and the Home head that the money comes from.
      // It has its amount in the currency of that head when the currencies are
      // different.
      kind: {
        rule: oneOf(MEMBER_ACCOUNT_TYPES),
        since: 9,
        optional: true,
        fixed: true,
      },
      // the budget head of the household, for a spend or refund
      spent_on: {rule: text(NAME_MAX), since: 9, optional: true},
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
  // A budget group (version 7): a name and a color, which can change at all
  // times. A member can delete it only after it is empty.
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
  // A budget head (version 7): an amount for each month, for each year, or for
  // a number of years, or a target by a day. If it has its own shares, they
  // replace the ratio of Home. After a spend, refund or move names it, only its
  // group can change until step 5, and the head stays.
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
      // for a month, for a year, or for a number of years
      amount: {rule: count, optional: true},
      // the number of years, for the kind "years"
      every: {rule: (v, r) => v === 0 || whole(2, 50)(v, r), optional: true},
      target: {rule: count, optional: true},
      by: {rule: (v, r) => v === '' || date(v, r), optional: true},
      shares: {rule: shares, optional: true},
      // the day when a member added it, so that each device knows its first
      // month
      from: {rule: date, fixed: true},
      // only for targets: the money spent early is saved again, or the money
      // put in counts
      refill: {rule: bool, optional: true},
      // only for targets. It only grows, and it can grow after the head is
      // used.
      choices: {rule: choices, optional: true},
      // its amount or target in the main currency, when its currency is
      // different
      amount_main: {rule: count, since: 8, optional: true},
      // the household of a Home head
      household: {rule: ref, since: 9, optional: true, fixed: true},
      // its own shares from a later day. It only grows, also after the head is
      // used.
      reshared: {rule: reshared, since: 9, optional: true},
    },
    deletable: true,
    check: (h, was, id, ctx, sent, rules) => {
      // Do each scan only when its answer is important, in the same sequence as
      // before (review C.4.6).
      /**
       * Tell if a live spend, refund or move names the head.
       *
       * @returns True if the head is used.
       */
      const used = () => was !== null && ctx.headUsed(id);
      /**
       * Tell if a transfer or a starting amount is for the head.
       *
       * @returns True if one names the head, from version 10.
       */
      const named = () => rules >= 10 && was !== null && ctx.headNamed(id);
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
        return 'bad_field'; // no change to or from a Home head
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
      // A Home head (version 9) has its household and currency, and nothing
      // else to plan. There is one for each household and currency.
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
        // only a head with its own shares, after a member added it
        if (!was || !list(h.shares ?? []).length) return 'bad_field';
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
      // A member can add a head only after the month's day is set. With more
      // than one member, the ratio of Home must be set first, if the head does
      // not have its own shares.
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
      // The month of a target is the month when a member adds it, or later.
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
  // Version 17: a recurring rule (step 4, part 3). What it posts, how
  // frequently and from when are fixed. A change from now on ends it, and
  // starts a different rule that `follows` it. These can change: one-off
  // changes by date (`once`), its end, why it stopped and its time zone.
  rule: {
    since: 17,
    fields: {
      kind: {rule: oneOf(REPEAT_KINDS), fixed: true},
      // the fields of the entry, as Add saves them, without its date
      entry: {rule: v => isMap(v), fixed: true},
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
      // the month's last day, for all lengths of month
      last_day: {rule: bool, optional: true, fixed: true},
      weekends: {rule: oneOf(WEEKENDS), fixed: true},
      ask: {rule: bool, fixed: true}, // waits for a yes on its day
      tz: {rule: text(64)}, // when its day starts (6a)
      once: {
        rule: v => Array.isArray(v) && v.length <= 400 && v.every(isOnce),
        optional: true,
      }, // one-off changes by date: skipped, or other fields
      ends: {rule: date, optional: true}, // no date on or after it
      failed: {
        rule: v =>
          isMap(v) && typeof v.due === 'string' && typeof v.code === 'string',
        optional: true,
      },
      // the rule that it continues (answer 1)
      follows: {rule: ref, optional: true, fixed: true},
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
            // the month's last day only from a last day (review A.23)
            return 'bad_field';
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
          // the app asks on the day instead
          if (o.fields !== undefined && r.ask === true) return 'bad_field';
        }
      }
      if ('ends' in sent && readers.str(r.ends) < readers.str(r.start))
        return 'bad_field';
      return null;
    },
  },
  // Version 17: an occurrence of a rule that asks first, which comes on its
  // day. If the user confirms it, the app adds the entry. If the user skips it,
  // the app marks it.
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
  // Version 20 (step 5): budget models. A draft has a month, its reason and
  // the model that it started from. It also has the expected income and the
  // ratio of Home if it changes them. Each head that it changes is a separate
  // `draft_head`. When a member makes it live, it is a model: the full budget
  // from its month (2b), which does not change. Only earners can write them
  // (the control rules).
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
      // a draft made live stays, and is read-only (3a)
      if (!d) return was?.live ? 'not_deletable' : null;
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
    deletable: true, // back to the live plan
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
      // the model that it was planned from, if there is one
      base: {rule: ref, optional: true, fixed: true},
      // what it changed: heads by ID, and "expected" or "ratio"
      changed: {rule: changedList, fixed: true},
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
  // Version 22 (step 5, part 3): a what-if scenario, kept with the drafts for
  // earners (15a). It has a name, an income in the main currency, and where the
  // income goes. Earners can change or delete it freely. It is not in the Log.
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
  // Version 19: the statement of a card, one for each card and statement date
  // (2b). It has the minimum due, as the user typed it from the statement. 0
  // means none.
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
  // Version 16: what one member paid for a different member, outside the
  // budget (build.md, Step 4, Debts). There is one record for the part of each
  // person.
  debt: {since: 16, fields: DEBT, deletable: true, check: between('paid_for')},
  // A payment back: outside ironbank, or with a transfer that the user recorded
  // first, which it names.
  settle: {
    since: 16,
    fields: SETTLE,
    deletable: true,
    check: between('paid_to'),
  },
  // A move of money between two budget heads. Or a move between one head and
  // the money that is not given to a head yet (without `from` or `to`). It does
  // not change. The user deletes it and makes it again.
  move: {
    since: 7,
    fields: {
      from: {rule: ref, optional: true, fixed: true},
      to: {rule: ref, optional: true, fixed: true},
      amount: {rule: positive, fixed: true}, // in the currency of the heads
      date: {rule: date, fixed: true},
      note: {rule: note, optional: true, fixed: true},
      // in the main currency, to or from the money that is not given yet
      amount_main: {rule: count, since: 8, optional: true, fixed: true},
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
  // The account that holds the leftover of a month (version 8). `month` is its
  // first day. There is one for each month, and it does not change.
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
        return 'bad_field'; // no owed account, as in canHold (review C.1.5)
      return ctx.leftover(readers.str(l.month)) ? 'already_answered' : null;
    },
  },
  // An import (version 12): the accounts that it went into, and how many rows
  // it saved. Its entries name it. `undone` is how many of them the undo
  // deleted, and it is set one time. The app does not keep the name of the
  // file.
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
  // How the app reads the bank files of an account (version 12). There is one
  // record for each account, and the devices of all members share it. It tells
  // how the file writes amounts, the heading of each column, and how the file
  // writes dates. It changes fully when the file of the bank changes.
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
      // how amounts show decimals. If it is not there, the mark is a dot
      // (review A.14).
      decimal: {rule: oneOf(['dot', 'comma']), since: 14, optional: true},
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
  // An EMI (version 11): one entry, as the bank shows it.
  // On a loan taken, the user pays it from an account of the workspace itself
  // in the currency of the loan, on one budget head. It has `amount_head` when
  // the currency of the head is different.
  // On a loan given, the user receives it, and the interest is income. It has
  // `whose`, and `amount_main` when the account is not in the main currency.
  // `principal` is the part that decreases what is owed. The app calculates it
  // when it saves the EMI. The rest is interest.
  // `due` is the EMI that it pays, on a loan with a schedule.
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
      // The interest is income. It needs an amount in the main currency too,
      // when the currency of the account is different and there is interest.
      return pair(
        needsMain(acct.currency, ctx.workspace()?.currency) &&
          emiInterest(now) > 0,
        now.amount_main
      );
    },
  },
  // Money that a long-term head had already in an account (version 10). It does
  // not change. The user only deletes it and adds it again (12a). It has a
  // random ID, with one live entry for each head and account. Thus the user can
  // add a deleted one again.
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
  // Your share of the budget heads of a household for one of its months
  // (version 9, protocol.md, D3). Your device writes it into your books, on
  // your Home head for that household and currency. The app keeps it the same
  // as the household.
  share: {
    since: 9,
    fields: {
      head: {rule: ref, fixed: true},
      // the first day of the household's month
      month: {rule: date, fixed: true},
      amount: {rule: count},
      // in the main currency of your books, when the head is in a different
      // currency (answer 19b)
      amount_main: {rule: count, optional: true},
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
  // Version 24 (step 6, part 2): a saved view. It has a page with its settings
  // (the query of its address), and who sees it (8, 18b). The persons who see
  // it are only its maker, all members, some roles or some members. Its maker
  // changes or deletes it. An earner can also change or delete a shared view.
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
      // the {{variables}} of a saved query (12b)
      vars: {rule: sqlVars, since: 26, optional: true},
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
        return 'not_allowed'; // version 26: to save a query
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
  // Version 26 (step 6, part 4): a saved part of SQL, which a query includes as
  // {{snippet: name}} (12). It is for the members who have the console.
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

  // Version 25 (step 6, part 3): an export of the full workspace that a member
  // made on a device. It does not change.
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
  // An account that balanced: the day of the statement, the balance of the bank
  // (signed as held) and the entries that it ticked. It does not change.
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
// For the words of the screens: each type, and the fields of the record of the
// workspace (review C.3.5).
export const CONTENT_TYPES = Object.keys(ENTITIES);
export const WORKSPACE_FIELDS = Object.keys(ENTITIES.workspace.fields);

export type Existing = {exists: boolean; deleted: boolean; fields?: Fields};

/**
 * Find why a change breaks the content rules.
 *
 * The code judges a change by the rules version that it carries. Thus a newer
 * app gives an old change the same verdict that an older app gave.
 *
 * @param workspaceIdHex - The ID of the workspace, as hex.
 * @param entityType - The type of the entity.
 * @param entityIdHex - The ID of the entity, as hex.
 * @param action - "create", "update", "delete" or "restore".
 * @param payload - The fields that the change sends.
 * @param existing - The entity as it is before the change.
 * @param rules - The rules version that the change carries.
 * @param ctx - What the rules can look up in the workspace.
 * @returns The code of the problem, or null if the change follows the rules.
 * @throws An error that is not Malformed, if a check throws one.
 */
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
  // The code refuses a field of the wrong type from the app of a different
  // member, as it refuses all bad fields. It must not stop the sync.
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
 * Find why a change breaks the content rules (`contentProblem`, without its
 * guard for fields of the wrong type).
 *
 * @param workspaceIdHex - The ID of the workspace, as hex.
 * @param entityType - The type of the record.
 * @param entityIdHex - The ID of the record, as hex.
 * @param action - "create", "update", "delete" or "restore".
 * @param payload - The fields that the change sends.
 * @param existing - The record as it is before the change.
 * @param rules - The content rules version that the change carries.
 * @param ctx - What the rules can look up in the workspace.
 * @returns The code of the problem, or null.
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
    /**
     * Tell if a field is optional in this rules version.
     *
     * @param f - The field.
     * @returns True if the field is optional.
     */
    const optional = (f: Field) =>
      f.optional === true ||
      (typeof f.optional === 'number' && rules >= f.optional);
    if (ruleFields.some(([n, f]) => !optional(f) && !names.includes(n)))
      return 'missing_field';
    // valid, but the code ignores it if the entity exists already
    const problem =
      rule.check?.(payload, null, id, ctx, payload, rules) ?? null;
    return (
      problem ??
      (payload.rule !== undefined && rules >= 17 && repeatable(entityType)
        ? occurrenceProblem(entityType, payload, id, ctx)
        : null)
    );
  }
  if (action === 'restore') {
    // version 15: a deleted record comes back as it was, with the checks for a
    // new record
    if (rules < 15 || !RESTORABLE.includes(entityType)) return 'not_restorable';
    // A budget head starts again empty, from a later day (`from`). Thus its
    // money starts after the restore. The change sends nothing else.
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
    // the code checked the answers and the later shares when they came
    const {choices: _c, reshared: _r, ...made} = back;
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

/**
 * Tell if an entity type can come from a recurring rule.
 *
 * A refund is in the list, so that a refund that names a rule gets "bad_field".
 *
 * @param t - The entity type.
 * @returns True for the kinds of rules, and for a refund.
 */
const repeatable = (t: string) => REPEAT_KINDS.includes(t) || t === 'refund';
/**
 * Decode hex text to bytes.
 *
 * @param h - The hex text.
 * @returns The bytes.
 */
const hexBytes = (h: string) =>
  Uint8Array.from(h.match(/../g) ?? [], b => parseInt(b, 16));
