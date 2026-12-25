// The tests of the readers that check the type of a value (src/check.ts).
import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {
  bool,
  bytes,
  elementOf,
  listOf,
  Malformed,
  nullable,
  num,
  definedOnly,
  opt,
  rec,
  str,
} from '../src/check.ts';

test('each reader gives back a value of its type, the same value', () => {
  const b = new Uint8Array([1]);
  const o = {a: 1};
  assert.equal(str('x'), 'x');
  assert.equal(num(0), 0);
  assert.equal(bool(false), false);
  assert.equal(bytes(b), b);
  assert.equal(rec(o), o, 'the same object, not a copy');
  assert.deepEqual(listOf(['a', 'b'], str), ['a', 'b']);
});

test('a value of another type throws Malformed, with its name and type', () => {
  assert.throws(() => str(1, 'name'), {
    name: 'Malformed',
    message: 'name: expected a string, got number',
  });
  assert.throws(() => num('1'), Malformed);
  assert.throws(() => num(1n), Malformed, 'a bigint is not a number');
  assert.throws(() => bool(0), Malformed);
  assert.throws(() => bytes([1]), /got an array/);
  assert.throws(() => rec(null), /got null/);
  assert.throws(() => rec([]), /got an array/);
  assert.throws(() => rec(new Uint8Array()), /got bytes/);
  assert.throws(() => listOf({}, str), /expected an array/);
  assert.throws(() => listOf(['a', 2], str, 'tags'), /^Malformed: tags\[1\]/);
});

test('opt reads undefined and null as missing; nullable lets only null through', () => {
  assert.equal(opt(str)(undefined), undefined);
  assert.equal(opt(str)(null), undefined);
  assert.equal(opt(str)('a'), 'a');
  assert.throws(() => opt(str)(2), Malformed);
  assert.equal(nullable(num)(null), null);
  assert.throws(() => nullable(num)(undefined), Malformed);
});

test('el checks the class of a DOM element', () => {
  // Node does not have a DOM. Thus, a class is used in place of a DOM class.
  /** A class that the test uses in place of a class of DOM elements. */
  class Fake {
    readonly kind = 'fake';
  }
  const f = new Fake();
  assert.equal(elementOf(f, Fake), f);
  assert.throws(() => elementOf({}, Fake), /expected Fake/);
});

test('definedOnly leaves out the keys whose values are undefined', () => {
  assert.deepEqual(Object.keys(definedOnly({a: 1, b: undefined, c: null})), [
    'a',
    'c',
  ]);
});
