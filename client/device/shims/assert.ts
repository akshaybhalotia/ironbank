// This shim gives the strict assert of node:assert, as the tests of the client
// import it.

/** The error that an assertion throws when it fails, as in Node. */
export class AssertionError extends Error {
  actual: unknown;
  expected: unknown;
  /**
   * Make the error.
   *
   * @param message - The message.
   * @param actual - The value that the test found.
   * @param expected - The value that the test expected.
   */
  constructor(message: string, actual?: unknown, expected?: unknown) {
    super(message);
    this.name = 'AssertionError';
    this.actual = actual;
    this.expected = expected;
  }
}
/**
 * Write a value for an error message.
 *
 * @param v - The value.
 * @returns The value as text. Most values are JSON, with a readable form for
 *   Maps, Sets, bigints and byte arrays.
 */
const show = (v: unknown): string => {
  try {
    return typeof v === 'string'
      ? JSON.stringify(v)
      : typeof v === 'bigint'
        ? `${v}n`
        : v instanceof Uint8Array
          ? `Uint8Array[${v.length}]`
          : (JSON.stringify(v, (key, x) =>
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

/**
 * Tell if an object has a numeric length, to read by index.
 *
 * @param v - The object.
 * @returns True if it has a numeric length.
 */
function isIndexed(v: object): v is ArrayLike<unknown> {
  return 'length' in v && typeof v.length === 'number';
}

/**
 * Tell if a value can be called as a check of an error.
 *
 * @param v - The value.
 * @returns True if it is a function.
 */
function isCheck(v: unknown): v is (e: unknown) => unknown {
  return typeof v === 'function';
}

/**
 * Throw the error for a failed assertion.
 *
 * @param msg - The message of the test, or an error to throw as it is.
 * @param dflt - The default message. It comes after the message of the test,
 *   if there is one.
 * @param actual - The value that the test found.
 * @param expected - The value that the test expected.
 * @throws The error in `msg` if it is an error, else an AssertionError.
 */
const fail = (
  msg: string | Error | undefined,
  dflt: string,
  actual?: unknown,
  expected?: unknown
): never => {
  if (msg instanceof Error) throw msg;
  throw new AssertionError(msg ? `${msg}\n${dflt}` : dflt, actual, expected);
};

/**
 * Compare two values deeply, with the rules of the strict mode of Node.
 *
 * @param a - The first value.
 * @param b - The second value.
 * @param seen - The pairs of objects that the comparison found before. They
 *   stop the comparison of cyclic values.
 * @returns True if the values are equal.
 */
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
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
  if (a instanceof RegExp && b instanceof RegExp)
    return String(a) === String(b);
  if (ArrayBuffer.isView(a)) {
    // A DataView has no length. Thus it is empty here, as before.
    const x: ArrayLike<unknown> = isIndexed(a) ? a : [],
      y: ArrayLike<unknown> = isIndexed(b) ? b : [];
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (!Object.is(x[i], y[i])) return false;
    return true;
  }
  if (a instanceof Map && b instanceof Map) {
    const m: Map<unknown, unknown> = b;
    if (a.size !== m.size) return false;
    for (const [k, v] of a)
      if (!m.has(k) || !isDeepStrictEqual(v, m.get(k), seen)) return false;
    return true;
  }
  if (a instanceof Set && b instanceof Set) {
    const s: Set<unknown> = b;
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
    (!(b instanceof Error) || a.message !== b.message || a.name !== b.name)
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
    if (!isDeepStrictEqual(Reflect.get(a, k), Reflect.get(b, k), seen))
      return false;
  }
  return true;
}

/**
 * Tell if an error matches the second argument of `throws` or `rejects`.
 *
 * The function uses the rules of Node.
 *
 * @param err - The error.
 * @param expected - The second argument: undefined, a pattern, a class, a
 *   check function, or an object of fields.
 * @returns True if the error matches.
 */
function matches(err: unknown, expected: unknown): boolean {
  if (expected === undefined) return true;
  if (expected instanceof RegExp)
    return (
      expected.test(String(err instanceof Error ? err.message : err)) ||
      expected.test(String(err))
    );
  if (isCheck(expected)) {
    if (expected.prototype !== undefined && err instanceof expected)
      return true;
    if (Error.isPrototypeOf(expected) || expected === Error) return false;
    return expected(err) === true;
  }
  if (typeof expected === 'object' && expected) {
    for (const [k, v] of Object.entries(expected)) {
      const got: unknown =
        err == null ? undefined : Reflect.get(Object(err), k);
      if (v instanceof RegExp && typeof got === 'string') {
        if (!v.test(got)) return false;
      } else if (!isDeepStrictEqual(got, v)) return false;
    }
    return true;
  }
  return false;
}
/**
 * Write an error for a message.
 *
 * @param e - The error.
 * @returns The name, the message and the code of the error. If `e` is not an
 *   Error, the value as `show` writes it.
 */
const describeErr = (e: unknown) => {
  if (!(e instanceof Error)) return show(e);
  const code: unknown = Reflect.get(e, 'code');
  const shown =
    typeof code === 'string' || typeof code === 'number'
      ? String(code)
      : show(code);
  return `${e.name}: ${e.message}${code ? ` (code ${shown})` : ''}`;
};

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
Object.assign(assert, {strict: assert});
export {assert as strict};
