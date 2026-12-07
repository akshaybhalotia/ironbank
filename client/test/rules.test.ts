// spec/vectors/rules-v1.json: the client's verdicts must match the server's, entry by entry, code by code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ready, fromHex } from "../src/wire.ts";
import { evaluate, type VectorEntry } from "../src/rules.ts";

const RULES = JSON.parse(readFileSync(new URL("../../spec/vectors/rules-v1.json", import.meta.url), "utf8"));
const BYTE_FIELDS = ["body", "envelope", "nonce", "ciphertext", "signature"];
await ready;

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
