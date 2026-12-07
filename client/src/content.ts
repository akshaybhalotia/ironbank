// Content rules (protocol.md, Validity rule 4): checked by devices on every change, after decrypting it.
// The server can't read content, so it never checks these. RULES_VERSION goes into every change's envelope;
// raise it whenever these rules change (and MIN_RULES_VERSION on the server when old apps must stop writing).

import type { Fields, Value } from "./wire.ts";

export const RULES_VERSION = 1;

type FieldRule = (v: Value) => boolean;
const text = (max: number): FieldRule => (v) => typeof v === "string" && v.trim().length > 0 && [...v].length <= max;

type EntityRule = {
  fields: Record<string, FieldRule>;
  deletable: boolean;
  entityIdIs?: "workspace"; // the entity id must be the workspace's own id
};

// Entity types under content rules version 1. Who may write each is rule 2 (scopes; profile: only its member).
const ENTITIES: Record<string, EntityRule> = {
  workspace: { fields: { name: text(60) }, deletable: false, entityIdIs: "workspace" },
  profile: { fields: { name: text(60) }, deletable: false },
};

export type Existing = { exists: boolean; deleted: boolean };

// Returns why a change breaks the content rules, or null if it follows them.
export function contentProblem(
  workspaceIdHex: string,
  entityType: string,
  entityIdHex: string,
  action: string,
  payload: Fields,
  existing: Existing,
): string | null {
  const rule = Object.hasOwn(ENTITIES, entityType) ? ENTITIES[entityType] : null;
  if (!rule) return "unknown_entity_type";
  if (rule.entityIdIs === "workspace" && entityIdHex !== workspaceIdHex) return "wrong_entity_id";
  const names = Object.keys(payload);
  if (names.some((n) => !Object.hasOwn(rule.fields, n) || !rule.fields[n](payload[n]))) return "bad_field";
  if (action === "create") {
    if (Object.keys(rule.fields).some((n) => !names.includes(n))) return "missing_field";
    return null; // a create for an entity that already exists is valid and ignored
  }
  if (!existing.exists) return "no_such_entity";
  if (action === "update") return names.length ? null : "nothing_to_change";
  if (!rule.deletable) return "not_deletable";
  return names.length ? "bad_field" : null;
}
