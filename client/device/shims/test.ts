// node:test, as the client's tests use it: test(name, [options], fn). Cases go on globalThis, under the file
// device/runner.ts is importing, so every test bundle shares one list.
export type Case = {
  name: string;
  file: string;
  skip: string | false;
  fn: () => unknown;
};
declare global {
  /** The cases the test files have declared, for device/runner.ts to run. */
  var deviceCases: Case[] | undefined;
  /** The test file device/runner.ts is importing. */
  var deviceFile: string | undefined;
}
globalThis.deviceCases ??= [];

/**
 * Tell if a value is a test's function.
 *
 * @param v - The value.
 * @returns True if it is a function.
 */
function isFn(v: unknown): v is () => unknown {
  return typeof v === 'function';
}

export function test(name: string, a: unknown, b?: unknown): void {
  const fn = isFn(a) ? a : isFn(b) ? b : missing;
  const skip: unknown =
    typeof a === 'object' && a !== null && 'skip' in a ? a.skip : undefined;
  (globalThis.deviceCases ??= []).push({
    name,
    file: globalThis.deviceFile ?? '',
    skip: skip
      ? typeof skip === 'string'
        ? skip
        : JSON.stringify(skip)
      : false,
    fn,
  });
}

/**
 * Stand in for a test given no function: it fails when it runs.
 *
 * @throws TypeError always.
 */
function missing(): never {
  throw new TypeError('the test has no function');
}
