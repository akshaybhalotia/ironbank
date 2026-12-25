// The tests of the content rules against spec/vectors/rules-v1.json. The
// verdicts of the client must be the same as the verdicts of the server, for
// each entry and each code.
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
await ready;

test("the entry kinds whose author is alerted are the server's", () => {
  assert.deepEqual(ALERTED_ENTRY_TYPES, RULES.alerted_entry_types);
});

test("each preset role's scopes are the server's, in full (review C.1.8)", () => {
  assert.deepEqual(
    Object.fromEntries(
      [...ROLE_PRESETS].map(([r, s]) => [r, [...s].toSorted()])
    ),
    RULES.role_presets
  );
});

test("the records another scope decides are the server's, and the screens' test is the rules' (review C.2.1)", () => {
  assert.deepEqual(DERIVED, RULES.derived_scopes);
  const spender = ROLE_PRESETS.get('spender')!;
  // The old copy in the screens did not have due.
  assert.equal(allows(spender, 'due', 'create'), true);
  // It also did not have restore as create.
  assert.equal(allows(spender, 'spend', 'restore'), true);
  assert.equal(
    allows(spender, 'snippet', 'create'),
    spender.has('console:create')
  );
  assert.equal(allows(ROLE_PRESETS.get('viewer')!, 'rule', 'create'), false);
});

/**
 * Read one entry of the test vectors, and decode its byte fields from hex.
 *
 * @param value - The entry, as the JSON has it.
 * @returns The entry, in the form that `evaluate` uses.
 * @throws Malformed if a field is missing or has the wrong type, or if the
 *   kind of entry is not known.
 */
function vectorEntry(value: unknown): VectorEntry {
  const e = readers.rec(value);
  /**
   * Decode a byte field from hex, if the entry has it.
   *
   * @param k - The key of the field.
   * @returns The bytes, or undefined if the entry does not have the field.
   * @throws Malformed if the field is not text.
   */
  const bytesAt = (k: string) =>
    e[k] === undefined ? undefined : fromHex(readers.str(e[k], k));
  const kind = readers.str(e.kind, 'kind');
  if (kind !== 'control' && kind !== 'change')
    throw new readers.Malformed(`an unknown kind of entry: ${kind}`);
  return {
    kind,
    body: bytesAt('body'),
    envelope: bytesAt('envelope'),
    nonce: bytesAt('nonce'),
    ciphertext: bytesAt('ciphertext'),
    signature: fromHex(readers.str(e.signature, 'signature')),
    queued: readers.opt(readers.bool)(e.queued, 'queued'),
  };
}

for (const scenario of RULES.scenarios) {
  test(scenario.name, () => {
    const entries = readers.listOf(scenario.entries, vectorEntry);
    const got = evaluate(entries);
    scenario.entries.forEach((e: {expect: string; note: string}, i: number) => {
      assert.equal(got[i], e.expect, `#${i + 1} ${e.note}`);
    });
  });
}
