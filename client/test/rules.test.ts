// spec/vectors/rules-v1.json: the client's verdicts must match the server's, entry by entry, code by code.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {ready, fromHex} from '../src/wire.ts';
import {
  DERIVED,
  ROLE_PRESETS,
  allows,
  evaluate,
  type VectorEntry,
} from '../src/rules.ts';
import {ALERTED_ENTRY_TYPES} from '../src/content.ts';
import * as readers from '../src/check.ts';

const RULES = JSON.parse(
  readFileSync(
    new URL('../../spec/vectors/rules-v1.json', import.meta.url),
    'utf8'
  )
);
const BYTE_FIELDS = ['body', 'envelope', 'nonce', 'ciphertext', 'signature'];
await ready;

test("the entry kinds whose author is alerted are the server's", () => {
  assert.deepEqual(ALERTED_ENTRY_TYPES, RULES.alerted_entry_types);
});

test("each preset role's scopes are the server's, in full (review C.1.8)", () => {
  assert.deepEqual(
    Object.fromEntries([...ROLE_PRESETS].map(([r, s]) => [r, [...s].sort()])),
    RULES.role_presets
  );
});

test("the records another scope decides are the server's, and the screens' test is the rules' (review C.2.1)", () => {
  assert.deepEqual(DERIVED, RULES.derived_scopes);
  const spender = ROLE_PRESETS.get('spender')!;
  assert.equal(allows(spender, 'due', 'create'), true); // the screens' old copy had no due
  assert.equal(allows(spender, 'spend', 'restore'), true); // nor restore as create
  assert.equal(
    allows(spender, 'snippet', 'create'),
    spender.has('console:create')
  );
  assert.equal(allows(ROLE_PRESETS.get('viewer')!, 'rule', 'create'), false);
});

for (const scenario of RULES.scenarios) {
  test(scenario.name, () => {
    const entries = scenario.entries.map(
      (e: Record<string, unknown>) =>
        Object.fromEntries(
          Object.entries(e).map(([k, v]) => [
            k,
            BYTE_FIELDS.includes(k) ? fromHex(readers.str(v)) : v,
          ])
        ) as VectorEntry
    );
    const got = evaluate(entries);
    scenario.entries.forEach((e: {expect: string; note: string}, i: number) => {
      assert.equal(got[i], e.expect, `#${i + 1} ${e.note}`);
    });
  });
}
