// This shim gives node:test, as the tests of the client use it:
// `test(name, [options], fn)`. The test cases go on `globalThis`, with the file
// that device/runner.ts imports at that time. Thus all the test bundles share
// one list.
export type Case = {
  name: string;
  file: string;
  skip: string | false;
  fn: () => unknown;
};
declare global {
  /**
   * The test cases that the test files declare, for device/runner.ts to run.
   */
  var deviceCases: Case[] | undefined;
  /** The test file that device/runner.ts imports at this time. */
  var deviceFile: string | undefined;
}
globalThis.deviceCases ??= [];

/**
 * Tell if a value is the function of a test.
 *
 * @param v - The value.
 * @returns True if it is a function.
 */
function isFn(v: unknown): v is () => unknown {
  return typeof v === 'function';
}

/**
 * Declare a test case, as `test` of node:test does.
 *
 * @param name - The name of the test.
 * @param a - The options (skip), or the function of the test.
 * @param b - The function of the test, if `a` is the options.
 */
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
 * Replace the function of a test that has no function.
 *
 * The test fails when it runs.
 *
 * @throws TypeError always.
 */
function missing(): never {
  throw new TypeError('the test has no function');
}
