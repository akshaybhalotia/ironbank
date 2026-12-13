// Content rules (protocol.md, Validity rule 4): checked by devices on every change, after decrypting it.
// The server can't read content, so it never checks these. RULES_VERSION goes into every change's envelope;
// raise it whenever these rules change (and MIN_RULES_VERSION on the server when old apps must stop writing).

import type { Fields, Value } from "./wire.ts";

export const RULES_VERSION = 2;

type FieldRule = (v: Value) => boolean;
const text = (max: number): FieldRule => (v) => typeof v === "string" && v.trim().length > 0 && [...v].length <= max;
const bool: FieldRule = (v) => typeof v === "boolean";
const currency: FieldRule = (v) => typeof v === "string" && /^[A-Z]{3}$/.test(v);
const minor: FieldRule = (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 3;
const amount: FieldRule = (v) => Number.isSafeInteger(v); // in the currency's smallest unit
const date: FieldRule = (v) => {
  const m = typeof v === "string" && /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};

// An account's fixed types; "own" is one the user named (own_type), held or owed (owed). A new type needs a new version.
export const ACCOUNT_TYPES = ["savings", "current", "card", "cash", "wallet", "deposit", "pf", "mf", "own"];
const accountType: FieldRule = (v) => typeof v === "string" && ACCOUNT_TYPES.includes(v);

// since: the rules version that brought it. optional: a create may leave it out (a number: from that version on).
// fixed: set at create, never changed.
type Field = { rule: FieldRule; since?: number; optional?: boolean | number; fixed?: boolean };

type EntityRule = {
  since: number;
  fields: Record<string, Field>;
  deletable: boolean;
  entityIdIs?: "workspace"; // the entity id must be the workspace's own id
  whole?: (f: Fields) => string | null; // a rule on the entity as a create or update leaves it
};

// Who may write each type is rule 2 (scopes; profile: only its member).
const ENTITIES: Record<string, EntityRule> = {
  workspace: {
    since: 1,
    // From version 2 a workspace's record can be made with just its main currency: a personal workspace has no name.
    fields: { name: { rule: text(60), optional: 2 }, currency: { rule: currency, since: 2, optional: true } },
    deletable: false,
    entityIdIs: "workspace",
  },
  profile: { since: 1, fields: { name: { rule: text(60) } }, deletable: false },
  account: {
    since: 2,
    fields: {
      name: { rule: text(60) },
      type: { rule: accountType },
      own_type: { rule: text(30), optional: true },
      owed: { rule: bool, optional: true },
      currency: { rule: currency, fixed: true },
      minor: { rule: minor, fixed: true },
      opening: { rule: amount }, // signed as held: a card owing 100 is -100
      opened: { rule: date },
      closed: { rule: bool, optional: true },
    },
    deletable: true, // version 2 has no entries, so every account is empty
    // Closed only at a zero balance, and kept there. Under version 2 the balance is the opening balance.
    whole: (a) => (a.type === "own" && a.own_type === undefined ? "missing_field" : a.closed === true && a.opening !== 0 ? "not_zero" : null),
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
): string | null {
  const rule = Object.hasOwn(ENTITIES, entityType) ? ENTITIES[entityType] : null;
  if (!rule || rule.since > rules) return "unknown_entity_type";
  if (rule.entityIdIs === "workspace" && entityIdHex !== workspaceIdHex) return "wrong_entity_id";
  const fields = Object.entries(rule.fields).filter(([, f]) => (f.since ?? rule.since) <= rules);
  const known = new Map(fields);
  const names = Object.keys(payload);
  if (names.some((n) => !known.has(n) || !known.get(n)!.rule(payload[n]))) return "bad_field";
  if (action === "create") {
    const optional = (f: Field) => f.optional === true || (typeof f.optional === "number" && rules >= f.optional);
    if (fields.some(([n, f]) => !optional(f) && !names.includes(n))) return "missing_field";
    return rule.whole?.(payload) ?? null; // a create for an entity that already exists is valid and ignored
  }
  if (!existing.exists || existing.deleted) return "no_such_entity";
  if (action === "update") {
    if (names.some((n) => known.get(n)!.fixed)) return "fixed_field";
    if (!names.length) return "nothing_to_change";
    return rule.whole?.({ ...existing.fields, ...payload }) ?? null;
  }
  if (!rule.deletable) return "not_deletable";
  return names.length ? "bad_field" : null;
}
