// node:assert's strict assert, as the client's tests import it.
export class AssertionError extends Error {
  actual: unknown;
  expected: unknown;
  constructor(message: string, actual?: unknown, expected?: unknown) {
    super(message);
    this.name = 'AssertionError';
    this.actual = actual;
    this.expected = expected;
  }
}
const show = (v: unknown): string => {
  try {
    return typeof v === 'string'
      ? JSON.stringify(v)
      : typeof v === 'bigint'
        ? `${v}n`
        : v instanceof Uint8Array
          ? `Uint8Array[${v.length}]`
          : (JSON.stringify(v, (_, x) =>
              x instanceof Map
                ? {Map: [...x]}
                : x instanceof Set
                  ? {Set: [...x]}
                  : typeof x === 'bigint'
                    ? `${x}n`
                    : x
            ) ?? String(v));
  } catch {
    return String(v);
  }
};
const fail = (
  msg: string | Error | undefined,
  dflt: string,
  actual?: unknown,
  expected?: unknown
): never => {
  if (msg instanceof Error) throw msg;
  throw new AssertionError(msg ? `${msg}\n${dflt}` : dflt, actual, expected);
};

export function isDeepStrictEqual(
  a: unknown,
  b: unknown,
  seen = new Map<object, object>()
): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    a === null ||
    b === null
  )
    return false;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (seen.get(a) === b) return true;
  seen.set(a, b);
  if (a instanceof Date) return a.getTime() === (b as Date).getTime();
  if (a instanceof RegExp) return String(a) === String(b);
  if (ArrayBuffer.isView(a)) {
    const x = a as unknown as ArrayLike<unknown>,
      y = b as unknown as ArrayLike<unknown>;
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (!Object.is(x[i], y[i])) return false;
    return true;
  }
  if (a instanceof Map) {
    const m = b as Map<unknown, unknown>;
    if (a.size !== m.size) return false;
    for (const [k, v] of a)
      if (!m.has(k) || !isDeepStrictEqual(v, m.get(k), seen)) return false;
    return true;
  }
  if (a instanceof Set) {
    const s = b as Set<unknown>;
    if (a.size !== s.size) return false;
    outer: for (const v of a) {
      if (s.has(v)) continue;
      if (typeof v === 'object' && v)
        for (const w of s) if (isDeepStrictEqual(v, w, seen)) continue outer;
      return false;
    }
    return true;
  }
  if (
    a instanceof Error &&
    (a.message !== (b as Error).message || a.name !== (b as Error).name)
  )
    return false;
  const ka = Reflect.ownKeys(a).filter(k =>
    Object.prototype.propertyIsEnumerable.call(a, k)
  );
  const kb = Reflect.ownKeys(b).filter(k =>
    Object.prototype.propertyIsEnumerable.call(b, k)
  );
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.propertyIsEnumerable.call(b, k)) return false;
    if (!isDeepStrictEqual((a as any)[k], (b as any)[k], seen)) return false;
  }
  return true;
}

// Node's rules for rejects/throws' second argument.
function matches(err: unknown, expected: unknown): boolean {
  if (expected === undefined) return true;
  if (expected instanceof RegExp)
    return (
      expected.test(String(err instanceof Error ? err.message : err)) ||
      expected.test(String(err))
    );
  if (typeof expected === 'function') {
    if (expected.prototype !== undefined && err instanceof (expected as any))
      return true;
    if (Error.isPrototypeOf(expected) || expected === Error) return false;
    return (expected as (e: unknown) => unknown)(err) === true;
  }
  if (typeof expected === 'object' && expected) {
    for (const [k, v] of Object.entries(expected)) {
      const got = (err as any)?.[k];
      if (v instanceof RegExp && typeof got === 'string') {
        if (!v.test(got)) return false;
      } else if (!isDeepStrictEqual(got, v)) return false;
    }
    return true;
  }
  return false;
}
const describeErr = (e: unknown) =>
  e instanceof Error
    ? `${e.name}: ${e.message}${(e as any).code ? ` (code ${(e as any).code})` : ''}`
    : show(e);

const assert = Object.assign(
  (v: unknown, msg?: string | Error) => {
    if (!v) fail(msg, `Expected a truthy value, got ${show(v)}`, v, true);
  },
  {
    ok(v: unknown, msg?: string | Error) {
      if (!v) fail(msg, `Expected a truthy value, got ${show(v)}`, v, true);
    },
    equal(a: unknown, b: unknown, msg?: string | Error) {
      if (!Object.is(a, b))
        fail(
          msg,
          `Expected values to be strictly equal:\n  actual: ${show(a)}\n  expected: ${show(b)}`,
          a,
          b
        );
    },
    notEqual(a: unknown, b: unknown, msg?: string | Error) {
      if (Object.is(a, b))
        fail(msg, `Expected values to differ: ${show(a)}`, a, b);
    },
    strictEqual(a: unknown, b: unknown, msg?: string | Error) {
      assert.equal(a, b, msg);
    },
    deepEqual(a: unknown, b: unknown, msg?: string | Error) {
      if (!isDeepStrictEqual(a, b))
        fail(
          msg,
          `Expected values to be deeply equal:\n  actual: ${show(a)}\n  expected: ${show(b)}`,
          a,
          b
        );
    },
    deepStrictEqual(a: unknown, b: unknown, msg?: string | Error) {
      assert.deepEqual(a, b, msg);
    },
    notDeepEqual(a: unknown, b: unknown, msg?: string | Error) {
      if (isDeepStrictEqual(a, b))
        fail(msg, `Expected values not to be deeply equal: ${show(a)}`, a, b);
    },
    match(s: string, re: RegExp, msg?: string | Error) {
      if (typeof s !== 'string' || !re.test(s))
        fail(msg, `The input did not match ${re}:\n  ${show(s)}`, s, re);
    },
    doesNotMatch(s: string, re: RegExp, msg?: string | Error) {
      if (typeof s === 'string' && re.test(s))
        fail(
          msg,
          `The input was expected not to match ${re}:\n  ${show(s)}`,
          s,
          re
        );
    },
    fail(msg?: string | Error): never {
      return fail(msg, 'Failed');
    },
    throws(fn: () => unknown, expected?: unknown, msg?: string | Error) {
      if (typeof expected === 'string') {
        msg = expected;
        expected = undefined;
      }
      try {
        fn();
      } catch (e) {
        if (!matches(e, expected))
          fail(
            msg,
            `The error didn't match: ${describeErr(e)}; expected ${show(expected)}`,
            e,
            expected
          );
        return;
      }
      fail(msg, 'Missing expected exception.');
    },
    doesNotThrow(fn: () => unknown, msg?: string | Error) {
      try {
        fn();
      } catch (e) {
        fail(
          typeof msg === 'string' ? msg : undefined,
          `Got unwanted exception: ${describeErr(e)}`
        );
      }
    },
    async rejects(
      p: Promise<unknown> | (() => Promise<unknown>),
      expected?: unknown,
      msg?: string | Error
    ) {
      if (typeof expected === 'string') {
        msg = expected;
        expected = undefined;
      }
      try {
        await (typeof p === 'function' ? p() : p);
      } catch (e) {
        if (!matches(e, expected))
          fail(
            msg,
            `The rejection didn't match: ${describeErr(e)}; expected ${show(expected)}`,
            e,
            expected
          );
        return;
      }
      fail(msg, 'Missing expected rejection.');
    },
    async doesNotReject(
      p: Promise<unknown> | (() => Promise<unknown>),
      msg?: string | Error
    ) {
      try {
        await (typeof p === 'function' ? p() : p);
      } catch (e) {
        fail(
          typeof msg === 'string' ? msg : undefined,
          `Got unwanted rejection: ${describeErr(e)}`
        );
      }
    },
    AssertionError,
  }
);
(assert as any).strict = assert;
export {assert as strict};
