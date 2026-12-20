// spec/vectors/rules-v1.json: the client's verdicts must match the server's, entry by entry, code by code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ready, fromHex } from "../src/wire.ts";
import { ROLE_PRESETS, evaluate, type VectorEntry } from "../src/rules.ts";
import { ALERTED_ENTRY_TYPES } from "../src/content.ts";

const RULES = JSON.parse(readFileSync(new URL("../../spec/vectors/rules-v1.json", import.meta.url), "utf8"));
const BYTE_FIELDS = ["body", "envelope", "nonce", "ciphertext", "signature"];
await ready;

test("the entry kinds whose author is alerted are the server's", () => {
  assert.deepEqual(ALERTED_ENTRY_TYPES, RULES.alerted_entry_types);
});

test("each preset role's scopes are the server's, in full (review C.1.8)", () => {
  assert.deepEqual(Object.fromEntries([...ROLE_PRESETS].map(([r, s]) => [r, [...s].sort()])), RULES.role_presets);
});

for (const scenario of RULES.scenarios) {
  test(scenario.name, () => {
    const entries = scenario.entries.map(
      (e: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(e).map(([k, v]) => [k, BYTE_FIELDS.includes(k) ? fromHex(v as string) : v])) as VectorEntry,
    );
    const got = evaluate(entries);
    scenario.entries.forEach((e: { expect: string; note: string }, i: number) => {
      assert.equal(got[i], e.expect, `#${i + 1} ${e.note}`);
    });
  });
}
