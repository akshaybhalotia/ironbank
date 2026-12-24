// node:test, as the client's tests use it: test(name, [options], fn). Cases go on globalThis, under the file
// device/runner.ts is importing, so every test bundle shares one list.
export type Case = {
  name: string;
  file: string;
  skip: string | false;
  fn: () => unknown;
};
const g = globalThis as any;
g.__cases ??= [];
export function test(name: string, a: unknown, b?: unknown): void {
  const fn = (typeof a === 'function' ? a : b) as () => unknown;
  const o = (typeof a === 'object' && a ? a : {}) as {skip?: string | boolean};
  (g.__cases as Case[]).push({
    name,
    file: g.__file ?? '',
    skip: o.skip ? String(o.skip) : false,
    fn,
  });
}
export default test;
