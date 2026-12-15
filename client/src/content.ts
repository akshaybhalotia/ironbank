// Content rules (protocol.md, Validity rule 4): checked by devices on every change, after decrypting it.
// The server can't read content, so it never checks these. RULES_VERSION goes into every change's envelope;
// raise it whenever these rules change (and MIN_RULES_VERSION on the server when old apps must stop writing).

import type { Fields, Value } from "./wire.ts";
import { MAX_EMIS, UNITS } from "./loan.ts";

export const RULES_VERSION = 6;

type Bytes = Uint8Array;
type FieldRule = (v: Value, rules: number) => boolean; // rules: the version the change carries
// The length limits a screen checks before writing, with its own wording.
export const NAME_MAX = 60;
export const TYPE_MAX = 30;
export const NOTE_MAX = 200;
// How long an invite link works, as the engine writes it and the invite sheet shows it.
export const INVITE_DAYS = 7;

const text = (max: number): FieldRule => (v) => typeof v === "string" && v.trim().length > 0 && [...v].length <= max;
const note: FieldRule = (v) => typeof v === "string" && [...v].length <= NOTE_MAX; // "" clears it
const bool: FieldRule = (v) => typeof v === "boolean";
const currency: FieldRule = (v) => typeof v === "string" && /^[A-Z]{3}$/.test(v);
const minor: FieldRule = (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 3;
const amount: FieldRule = (v) => Number.isSafeInteger(v); // in the currency's smallest unit
const positive: FieldRule = (v) => Number.isSafeInteger(v) && (v as number) > 0;
const ref: FieldRule = (v) => v instanceof Uint8Array && v.length === 16; // another entity's id, or a user's
const oneOf = (keys: string[]): FieldRule => (v) => typeof v === "string" && keys.includes(v);
const nonZero: FieldRule = (v) => Number.isSafeInteger(v) && v !== 0;
const refs: FieldRule = (v) => Array.isArray(v) && v.length <= 100000 && v.every(ref);
const date: FieldRule = (v) => {
  const m = typeof v === "string" && /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};

// An account's fixed types; "own" is one the user named (own_type), held or owed (owed). A new type needs a new version.
export const ACCOUNT_TYPES = ["savings", "current", "card", "cash", "wallet", "deposit", "pf", "mf", "own"];
export const LOAN_TYPES = ["loan_taken", "loan_given"]; // from version 5
// Accounts Books counts as owed: cards, loans taken, and your own type when marked owed.
export const owes = (type: string, owed: boolean): boolean => type === "card" || type === "loan_taken" || (type === "own" && owed);
const accountType: FieldRule = (v, rules) => typeof v === "string" && (ACCOUNT_TYPES.includes(v) || (rules >= 5 && LOAN_TYPES.includes(v)));
const whole = (min: number, max: number): FieldRule => (v) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const unit = oneOf(UNITS);
// A loan's terms (loan.ts, Segment): one set from each EMI it changed at, the first from EMI 1. Shape and ranges only:
// the plan copes with anything these allow.
const SEGMENT: Record<string, FieldRule> = {
  from: whole(1, MAX_EMIS), rate: whole(0, 100_000_000), rate_per: unit, every: whole(1, 1000), every_unit: unit,
  split: oneOf(["p", "c"]), emi: positive, emis: whole(1, MAX_EMIS),
};
const segment = (v: Value, rules: number): boolean => {
  if (typeof v !== "object" || v === null || Array.isArray(v) || v instanceof Uint8Array) return false;
  const keys = Object.keys(v);
  const compound = v.split === "c";
  if (keys.length !== Object.keys(SEGMENT).length + (compound ? 1 : 0)) return false;
  if (compound && !whole(0, 1e14)(v.period_rate, rules)) return false;
  return keys.every((k) => k === "period_rate" ? compound : Object.hasOwn(SEGMENT, k) && SEGMENT[k](v[k], rules));
};
const terms: FieldRule = (v, rules) => {
  if (!Array.isArray(v) || v.length > 100 || !v.every((s) => segment(s, rules))) return false;
  const t = v as { from: number; emis: number }[];
  return t.every((s, i) => (i === 0 ? s.from === 1 : s.from > t[i - 1].from && s.from < t[i - 1].from + t[i - 1].emis));
};
export const INCOME_KINDS = ["salary", "interest", "gain", "other"];
// The accounts a member lets a household use (version 6), on their profile: each id is their personal account's.
const SHARED: Record<string, FieldRule> = { id: ref, name: text(NAME_MAX), currency, minor, opened: date, stopped: bool };
const shared: FieldRule = (v, rules) => Array.isArray(v) && v.length <= 100 && v.every((x) =>
  typeof x === "object" && x !== null && !Array.isArray(x) && !(x instanceof Uint8Array)
  && Object.keys(x).length === Object.keys(SHARED).length && Object.keys(x).every((k) => Object.hasOwn(SHARED, k) && SHARED[k](x[k], rules)))
  && new Set(v.map((x) => hexOf((x as Fields).id as Bytes))).size === v.length;

// since: the rules version that brought it. optional: a create may leave it out (a number: from that version on).
// fixed: set at create, never changed.
type Field = { rule: FieldRule; since?: number; optional?: boolean | number; fixed?: boolean };

// The rest of the workspace as this change finds it (the log applies in seq order), for rules across entities.
export type Context = {
  account(id: Bytes): { fields: Fields; deleted: boolean } | null;
  moved(account: Bytes): number; // what its live entries add to its starting balance
  firstEntry(account: Bytes): string | null; // the earliest date of its live entries
  isMember(user: Bytes): boolean;
  entry(id: Bytes): { type: string; fields: Fields } | null; // a live transfer, income or correction
  member(id: Bytes): { owner: Bytes; fields: Fields } | null; // a member's account the household can use (version 6)
};
const NO_CONTEXT: Context = { account: () => null, moved: () => 0, firstEntry: () => null, isMember: () => false, entry: () => null, member: () => null };

type EntityRule = {
  since: number;
  fields: Record<string, Field>;
  deletable: boolean;
  entityIdIs?: "workspace"; // the entity id must be the workspace's own id
  // On the entity as a change leaves it (now; null once deleted) and as it found it (was; null on create).
  check?: (now: Fields | null, was: Fields | null, id: Bytes, ctx: Context, sent: Fields) => string | null;
};

// Entries: what moves an account's balance, each one covered by effects(). Of them, those a member adds by hand: someone
// else changing one tells whoever added it, the server's alert too (protocol.md, Push notifications; the rule vectors).
export const ENTRY_TYPES = ["transfer", "income", "correction", "moved"];
export const ALERTED_ENTRY_TYPES = ["transfer", "income"];

// The accounts an entry touches, and what it adds to each.
export function effects(type: string, e: Fields): [Bytes, number][] {
  if (type === "transfer") return [[e.from as Bytes, -(e.amount as number)], [e.to as Bytes, ((e.amount_to as number) || e.amount) as number]];
  if (type === "income" || type === "correction" || type === "moved") return [[e.account as Bytes, e.amount as number]];
  return [];
}
const sameId = (a: Bytes, b: Bytes) => a.length === b.length && a.every((x, i) => x === b[i]);
const hexOf = (b: Bytes) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

// A member's account is closed to the household once they stop sharing it, or aren't a member.
export const memberAccountClosed = (fields: Fields, ownerIsMember: boolean): boolean => fields.stopped === true || !ownerIsMember;

// An account an entry names: the workspace's own, or a member's.
function find(ctx: Context, id: Bytes): { fields: Fields; deleted: boolean; member?: true } | null {
  const m = ctx.member(id);
  if (!m) return ctx.account(id);
  return { fields: { ...m.fields, closed: memberAccountClosed(m.fields, ctx.isMember(m.owner)) }, deleted: false, member: true };
}

// Entries (transfers, income and corrections) on open accounts only, dated from each account's starting day.
// Stricter account rules depend on entries, which only version 3 apps make, so they hold whatever version a change carries.
const entry = (type: string) => (now: Fields | null, was: Fields | null, _id: Bytes, ctx: Context, sent: Fields): string | null => {
  for (const [a] of was ? effects(type, was) : []) if (find(ctx, a)?.fields.closed === true) return "account_closed"; // its balance would change
  if (!now) return null;
  if (type === "transfer" && sameId(now.from as Bytes, now.to as Bytes)) return "same_account";
  const accounts = effects(type, now).map(([a]) => find(ctx, a));
  for (const a of accounts) {
    if (!a || a.deleted) return "no_account";
    if (a.fields.closed === true) return "account_closed";
    if ((now.date as string) < (a.fields.opened as string)) return "before_start";
  }
  // A member's account takes transfers only, with one of the household's own accounts on the other side.
  if (accounts.some((a) => a!.member) && (type !== "transfer" || accounts.every((a) => a!.member))) return "member_account";
  if (type === "transfer") {
    const same = accounts[0]!.fields.currency === accounts[1]!.fields.currency;
    const second = ((now.amount_to as number) ?? 0) > 0;
    if (same && second) return "bad_field"; // nothing is converted: one currency, one amount
    if (!same && !second) return "missing_field";
  }
  if (type === "income" && (!was || "whose" in sent) && !ctx.isMember(now.whose as Bytes)) return "not_member";
  return null;
};

// Who may write each type is rule 2 (scopes; profile: only its member).
const ENTITIES: Record<string, EntityRule> = {
  workspace: {
    since: 1,
    // From version 2 a workspace's record can be made with just its main currency: a personal workspace has no name.
    fields: { name: { rule: text(NAME_MAX), optional: 2 }, currency: { rule: currency, since: 2, optional: true } },
    deletable: false,
    entityIdIs: "workspace",
  },
  profile: {
    since: 1,
    fields: { name: { rule: text(NAME_MAX) }, accounts: { rule: shared, since: 6, optional: true } },
    deletable: false,
    // A shared account stays listed (stopped, not removed) in its currency; its starting day stays on or before Home's first entry with it.
    check: (p, was, id, ctx) => {
      const items = (p?.accounts ?? []) as Fields[];
      const before = new Map(((was?.accounts ?? []) as Fields[]).map((x) => [hexOf(x.id as Bytes), x]));
      const now = new Map(items.map((x) => [hexOf(x.id as Bytes), x]));
      for (const [k, x] of before) if (now.get(k)?.currency !== x.currency || now.get(k)?.minor !== x.minor) return "fixed_field";
      for (const x of items) {
        const theirs = ctx.member(x.id as Bytes);
        if (!before.has(hexOf(x.id as Bytes)) && (ctx.account(x.id as Bytes) || (theirs && !sameId(theirs.owner, id)))) return "bad_field";
        const first = ctx.firstEntry(x.id as Bytes);
        if (first && (x.opened as string) > first) return "has_entries";
      }
      return null;
    },
  },
  account: {
    since: 2,
    fields: {
      name: { rule: text(NAME_MAX) },
      type: { rule: accountType },
      own_type: { rule: text(TYPE_MAX), optional: true },
      owed: { rule: bool, optional: true },
      currency: { rule: currency, fixed: true },
      minor: { rule: minor, fixed: true },
      opening: { rule: amount }, // signed as held: a card owing 100 is -100
      opened: { rule: date },
      closed: { rule: bool, optional: true },
      // A loan's (version 5): who it was lent to (a loan given), the amount borrowed or lent, the first EMI's day, and its
      // terms ([]: no schedule).
      lent_to: { rule: text(NAME_MAX), since: 5, optional: true },
      principal: { rule: positive, since: 5, optional: true },
      first_emi: { rule: date, since: 5, optional: true },
      terms: { rule: terms, since: 5, optional: true },
      emi_base: { rule: positive, since: 5, optional: true }, // what was left when the EMIs were added, if they're worked out on it (12b)
      emi_base_on: { rule: date, since: 5, optional: true },
    },
    deletable: true, // only while it has no entries
    // Closed only at a zero balance, and kept there; its starting day stays on or before its first entry.
    check: (a, was, id, ctx) => {
      if (!a) return ctx.firstEntry(id) ? "has_entries" : null;
      if (a.type === "own" && a.own_type === undefined) return "missing_field";
      const loan = LOAN_TYPES.includes(a.type as string);
      if (was && a.type !== was.type && (loan || LOAN_TYPES.includes(was.type as string))) return "bad_field"; // a loan stays the loan it was
      if (!loan && ["lent_to", "principal", "first_emi", "terms", "emi_base", "emi_base_on"].some((k) => k in a)) return "bad_field";
      if (a.lent_to !== undefined && a.type !== "loan_given") return "bad_field";
      if (loan && (a.principal === undefined || ((a.terms as Value[] | undefined)?.length && a.first_emi === undefined))) return "missing_field";
      if (loan && (a.emi_base === undefined) !== (a.emi_base_on === undefined)) return "missing_field";
      if (a.closed === true && (a.opening as number) + ctx.moved(id) !== 0) return "not_zero";
      const first = ctx.firstEntry(id);
      return first && (a.opened as string) > first ? "has_entries" : null;
    },
  },
  transfer: {
    since: 3,
    fields: {
      from: { rule: ref },
      to: { rule: ref },
      amount: { rule: positive }, // in from's currency
      amount_to: { rule: (v, r) => v === 0 || positive(v, r), optional: true }, // in to's, only when the two differ; 0: none (a field stays once set)
      date: { rule: date },
      note: { rule: note, optional: true },
    },
    deletable: true,
    check: entry("transfer"),
  },
  income: {
    since: 3,
    fields: {
      account: { rule: ref },
      amount: { rule: positive },
      kind: { rule: oneOf(INCOME_KINDS) },
      whose: { rule: ref }, // a member's user id
      date: { rule: date },
      note: { rule: note, optional: true },
    },
    deletable: true,
    check: entry("income"),
  },
  // A difference nobody could find, recorded while reconciling: signed as held, never changed, deleted if the cause turns up.
  correction: {
    since: 4,
    fields: {
      account: { rule: ref, fixed: true },
      amount: { rule: nonZero, fixed: true },
      date: { rule: date, fixed: true },
      note: { rule: note, optional: true, fixed: true },
    },
    deletable: true,
    check: entry("correction"),
  },
  // A member's copy, in their personal workspace, of a household transfer with their account (version 6; protocol.md, D2).
  // Signed as held; where, other and recorded_by_name say what the household called things then.
  moved: {
    since: 6,
    fields: {
      account: { rule: ref, fixed: true },
      amount: { rule: nonZero },
      date: { rule: date },
      household: { rule: ref, fixed: true },
      entry: { rule: ref, fixed: true },
      where: { rule: text(NAME_MAX) },
      other: { rule: text(NAME_MAX) },
      recorded_by: { rule: ref },
      recorded_by_name: { rule: text(NAME_MAX), optional: true },
    },
    deletable: true,
    check: entry("moved"),
  },
  // An account that balanced: the statement's day, the bank's balance (signed as held) and the entries it ticked. Kept as is.
  reconcile: {
    since: 4,
    fields: {
      account: { rule: ref, fixed: true },
      date: { rule: date, fixed: true },
      balance: { rule: amount, fixed: true },
      ticked: { rule: refs, fixed: true },
    },
    deletable: false,
    check: (r, _was, _id, ctx) => {
      if (!r) return null;
      const a = ctx.account(r.account as Bytes);
      if (!a || a.deleted) return "no_account";
      if (a.fields.closed === true) return "account_closed";
      if ((r.date as string) < (a.fields.opened as string)) return "before_start";
      for (const t of r.ticked as Bytes[]) {
        const e = ctx.entry(t);
        if (!e || !effects(e.type, e.fields).some(([x]) => sameId(x, r.account as Bytes))) return "bad_tick";
      }
      return null;
    },
  },
};

export type Existing = { exists: boolean; deleted: boolean; fields?: Fields };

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
  ctx: Context = NO_CONTEXT,
): string | null {
  const rule = Object.hasOwn(ENTITIES, entityType) ? ENTITIES[entityType] : null;
  if (!rule || rule.since > rules) return "unknown_entity_type";
  if (rule.entityIdIs === "workspace" && entityIdHex !== workspaceIdHex) return "wrong_entity_id";
  const fields = Object.entries(rule.fields).filter(([, f]) => (f.since ?? rule.since) <= rules);
  const known = new Map(fields);
  const names = Object.keys(payload);
  if (names.some((n) => !known.has(n) || !known.get(n)!.rule(payload[n], rules))) return "bad_field";
  const id = hexBytes(entityIdHex);
  if (action === "create") {
    const optional = (f: Field) => f.optional === true || (typeof f.optional === "number" && rules >= f.optional);
    if (fields.some(([n, f]) => !optional(f) && !names.includes(n))) return "missing_field";
    return rule.check?.(payload, null, id, ctx, payload) ?? null; // valid, but ignored if the entity already exists
  }
  if (!existing.exists || existing.deleted) return "no_such_entity";
  const was = existing.fields ?? {};
  if (action === "update") {
    if (names.some((n) => known.get(n)!.fixed)) return "fixed_field";
    if (!names.length) return "nothing_to_change";
    return rule.check?.({ ...was, ...payload }, was, id, ctx, payload) ?? null;
  }
  if (!rule.deletable) return "not_deletable";
  if (names.length) return "bad_field";
  return rule.check?.(null, was, id, ctx, payload) ?? null;
}

const hexBytes = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16));
