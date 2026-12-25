// The doc comment check (tools/check_docs.ts): what it asks for, and what it leaves out as boilerplate.
import {after, test} from 'node:test';
import {strict as assert} from 'node:assert';
import {API} from 'typescript/sync';
import {checkSource} from '../tools/check_docs.ts';

const api = new API();
after(() => {
  api[Symbol.dispose]();
});

/**
 * Check one piece of code and list what is missing, as "name: item".
 *
 * @param code - The code to check.
 * @returns The number of functions that need a doc comment, and the problems.
 */
function check(code: string): {count: number; missing: string[]} {
  const {count, problems} = checkSource(code, 'client/src/x.ts', api);
  return {count, missing: problems.map(p => `${p.name}: ${p.missing}`)};
}

test('a function needs a TSDoc comment: a line comment or no comment is not one', () => {
  assert.deepEqual(check('function a() {}\n// b\nfunction b() {}').missing, [
    'a: doc comment',
    'b: doc comment',
  ]);
  assert.deepEqual(check('/** A. */\nfunction a() {}').missing, []);
  assert.deepEqual(
    check('/**\n * @returns x\n */\nfunction a() { return 1; }').missing,
    ['a: doc comment'],
    'a summary first'
  );
});

test('an error that a catch of the same function gets needs no @throws tag', () => {
  const code =
    '/** Load. */\nfunction load(): void {\n  try {\n    throw new Error("a");\n  } catch (e) {\n    console.log(e);\n  }\n}\n' +
    '/** Again. */\nfunction again(): void {\n  try {\n    throw new Error("a");\n  } catch (e) {\n    throw e;\n  }\n}\n' +
    '/** Last. */\nfunction last(): void {\n  try {\n    throw new Error("a");\n  } finally {\n    console.log(1);\n  }\n}';
  assert.deepEqual(check(code).missing, ['again: @throws', 'last: @throws']);
});

test('each parameter, the value it gives back and the errors it throws each need a tag', () => {
  const code = `/** Add.\n * @param a - The first.\n */\nexport function add(a: number, b: number): number {\n  if (b < 0) throw new Error("no");\n  return a + b;\n}`;
  assert.deepEqual(check(code).missing, [
    'add: @param b',
    'add: @returns',
    'add: @throws',
  ]);
  const full = `/** Add.\n * @param a - The first.\n * @param b - The second.\n * @returns The sum.\n * @throws Error if b is negative.\n */\nexport function add(a: number, b: number): number {\n  if (b < 0) throw new Error("no");\n  return a + b;\n}`;
  assert.deepEqual(check(full).missing, []);
});

test('a value given back: from the return type, a return with a value, or a concise arrow', () => {
  assert.deepEqual(
    check('/** A. */\nfunction a(): void { return; }').missing,
    []
  );
  assert.deepEqual(
    check('/** A. */\nasync function a(): Promise<void> {}').missing,
    []
  );
  assert.deepEqual(check('/** A. */\nfunction a() { return 1; }').missing, [
    'a: @returns',
  ]);
  assert.deepEqual(
    check('/** A. */\nfunction a() { [1].map((x) => { return x; }); }').missing,
    [],
    "a return in a callback is the callback's"
  );
  assert.deepEqual(check('/** A. */\nconst a = () => 1;').missing, [
    'a: @returns',
  ]);
  assert.deepEqual(check('/** A. */\nconst a = () => void go();').missing, []);
  assert.deepEqual(check('/** A. */\nfunction* a() { yield 1; }').missing, [
    'a: @returns',
  ]);
});

test('functions with a name are checked: consts, class members, and members of an object a const holds', () => {
  const code = `const a = () => {};\nexport const b = function () {};\nclass C {\n  constructor() {}\n  m() {}\n  get g() { return 1; }\n  f = () => {};\n}\nconst saved = { get() {}, set: () => {} };`;
  assert.deepEqual(check(code).missing, [
    'a: doc comment',
    'b: doc comment',
    'constructor: doc comment',
    'm: doc comment',
    'g: doc comment',
    'f: doc comment',
    'saved.get: doc comment',
    'saved.set: doc comment',
  ]);
});

test('boilerplate is exempt: callbacks, template handlers, test cases, objects passed inline, and overloads', () => {
  const code = `test("x", async () => {});\nconst t = html\`<button @click=\${() => go()}>\`;\ncall({ load() {}, done: () => {} });\n/** F. */\nfunction f(a: string): void;\nfunction f(a: string): void {}\n`;
  const {count, missing} = check(code);
  assert.equal(count, 1);
  assert.deepEqual(missing, ['f: @param a']);
});

test('a destructured parameter needs a tag of its own', () => {
  assert.deepEqual(
    check('/** A. */\nfunction a({ x }: { x: number }): void {}').missing,
    ['a: @param for a destructured parameter']
  );
  assert.deepEqual(
    check(
      '/** A.\n * @param options - What to do.\n */\nfunction a({ x }: { x: number }): void {}'
    ).missing,
    []
  );
});

test('each problem says where the function starts, after its comments', () => {
  const {problems} = checkSource(
    '// one\n\n// two\nfunction a() {}\n',
    'client/src/x.ts',
    api
  );
  assert.deepEqual(problems, [
    {path: 'client/src/x.ts', line: 4, name: 'a', missing: 'doc comment'},
  ]);
});
