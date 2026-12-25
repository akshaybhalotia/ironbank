// The tests of the name check (tools/check_names.ts). The check finds names
// that do not have Google's case for their kind, and private fields.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {API} from 'typescript/sync';
import {checkSource} from '../tools/check_names.ts';

/**
 * Check a snippet, and give the problems without their paths and lines.
 *
 * @param source - The snippet.
 * @returns For each problem, the name and the message.
 */
function problems(source: string): string[] {
  const api = new API();
  const out = checkSource('x.ts', source, api).map(p =>
    p.replace(/^x\.ts:\d+ /, '')
  );
  api[Symbol.dispose]();
  return out;
}

test('names in their case pass', () => {
  assert.deepEqual(
    problems(
      [
        'class Ledger { private total = 0; add(amountDue: number): void {} }',
        'interface Row {}',
        "type Kind = 'a';",
        'enum Side { In }',
        'function sumOf(items: number[]): number { return 0; }',
        'const MAX_ROWS = 5; const pageSize = 2; const Screen = Ledger;',
        'const obj = {snake_case_key: 1};',
      ].join('\n')
    ),
    []
  );
});

test('each kind of name out of its case is a problem', () => {
  assert.deepEqual(
    problems(
      [
        'class ledger {}',
        'function Sum_of() {}',
        'function f(_id: string) {}',
        'const every_unit = 1;',
      ].join('\n')
    ),
    [
      "ledger: a type's name is UpperCamelCase",
      "Sum_of: a function's or parameter's name is lowerCamelCase",
      "_id: a function's or parameter's name is lowerCamelCase",
      "every_unit: a variable's name is lowerCamelCase, CONSTANT_CASE or UpperCamelCase",
    ]
  );
});

test('a private field (#name) is a problem', () => {
  assert.deepEqual(problems('class A { #n = 1; }'), [
    'a private field (#name): use private',
  ]);
});
