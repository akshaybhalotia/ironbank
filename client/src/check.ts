// The checked readers. Each reader returns its value with a type. If the value
// has a different type, the reader throws an error. The readers replace type
// assertions on data that the compiler cannot see: SQLite rows, decoded CBOR,
// JSON from the server and messages between tabs. Thus a wrong type stops at
// the read, with the name of the value. It does not continue as a value of the
// wrong type.

type Bytes = Uint8Array;

/** A value that does not have the type that the code reads it as. */
export class Malformed extends TypeError {
  override name = 'Malformed';
}

/**
 * Make the error for a value of an incorrect type.
 *
 * @param what - The name of the value, for the message.
 * @param expected - The type that the code reads it as.
 * @param value - The value.
 * @returns The error, which the caller throws.
 */
function wrong(what: string, expected: string, value: unknown): Malformed {
  const got =
    value === null
      ? 'null'
      : Array.isArray(value)
        ? 'an array'
        : value instanceof Uint8Array
          ? 'bytes'
          : typeof value;
  return new Malformed(`${what}: expected ${expected}, got ${got}`);
}

/**
 * Read a string.
 *
 * @param value - The value.
 * @param what - The name of the value, for the error.
 * @returns The value, as a string.
 * @throws Malformed if the value is not a string.
 */
export function str(value: unknown, what = 'a value'): string {
  if (typeof value !== 'string') throw wrong(what, 'a string', value);
  return value;
}

/**
 * Read a number.
 *
 * @param value - The value.
 * @param what - The name of the value, for the error.
 * @returns The value, as a number.
 * @throws Malformed if the value is not a number.
 */
export function num(value: unknown, what = 'a value'): number {
  if (typeof value !== 'number') throw wrong(what, 'a number', value);
  return value;
}

/**
 * Read a boolean.
 *
 * @param value - The value.
 * @param what - The name of the value, for the error.
 * @returns The value, as a boolean.
 * @throws Malformed if the value is not a boolean.
 */
export function bool(value: unknown, what = 'a value'): boolean {
  if (typeof value !== 'boolean') throw wrong(what, 'a boolean', value);
  return value;
}

/**
 * Read bytes.
 *
 * @param value - The value.
 * @param what - The name of the value, for the error.
 * @returns The value, as bytes.
 * @throws Malformed if the value is not a Uint8Array.
 */
export function bytes(value: unknown, what = 'a value'): Bytes {
  if (!(value instanceof Uint8Array)) throw wrong(what, 'bytes', value);
  return value;
}

/**
 * Read an object with string keys: not null, not an array, not bytes.
 *
 * @param value - The value.
 * @param what - The name of the value, for the error.
 * @returns The value, as a record of unknown values.
 * @throws Malformed if the value is not a plain object.
 */
export function rec(value: unknown, what = 'a value'): Record<string, unknown> {
  if (!isRec(value)) throw wrong(what, 'an object', value);
  return value;
}

/**
 * Tell if a value is an object with string keys: not null, not an array, not
 * bytes.
 *
 * @param value - The value.
 * @returns True if the value is a plain object.
 */
export function isRec(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Uint8Array)
  );
}

/**
 * Read an array, and each item with a reader.
 *
 * @param value - The value.
 * @param item - The reader for each item.
 * @param what - The name of the value, for the error.
 * @returns The items, each as the reader gives it.
 * @throws Malformed if the value is not an array, or if the reader throws for
 *   an item.
 */
export function listOf<T>(
  value: unknown,
  item: (v: unknown, what: string) => T,
  what = 'a value'
): T[] {
  if (!Array.isArray(value)) throw wrong(what, 'an array', value);
  return value.map((v, i) => item(v, `${what}[${i}]`));
}

/**
 * Make a reader for a value that can be missing: undefined or null, as
 * `??` treats them. SQLite gives null for a missing value, and records can
 * hold null.
 *
 * @param read - The reader for a value that is there.
 * @returns A reader that gives undefined for undefined or null, and
 *   otherwise reads with `read`.
 */
export function opt<T>(
  read: (v: unknown, what?: string) => T
): (v: unknown, what?: string) => T | undefined {
  return (v, what) =>
    v === undefined || v === null ? undefined : read(v, what);
}

/**
 * Remove the keys of an object whose values are undefined.
 *
 * Thus a record that the code reads field by field has only the keys that it
 * had in storage.
 *
 * @param value - The object.
 * @returns The same object, without those keys.
 */
export function definedOnly<T extends object>(value: T): T {
  for (const key of Object.keys(value))
    if (Reflect.get(value, key) === undefined)
      Reflect.deleteProperty(value, key);
  return value;
}

/**
 * Make a reader that also accepts null.
 *
 * @param read - The reader for a value that is there.
 * @returns A reader that gives null for null, and otherwise reads with `read`.
 */
export function nullable<T>(
  read: (v: unknown, what?: string) => T
): (v: unknown, what?: string) => T | null {
  return (v, what) => (v === null ? null : read(v, what));
}

/**
 * Read a DOM element of one class.
 *
 * @param value - The value, for example the target of an event.
 * @param kind - The class of element, for example HTMLInputElement.
 * @returns The value, as that class.
 * @throws Malformed if the value is not an instance of the class.
 */
export function elementOf<T extends object>(
  value: unknown,
  kind: abstract new (...args: never[]) => T
): T {
  if (!(value instanceof kind)) throw wrong(kind.name, kind.name, value);
  return value;
}

/**
 * Read the value of a form field: an input, a select or a text area.
 *
 * @param value - The field, for example the target of an event.
 * @returns The value of the field.
 * @throws Malformed if the value is not one of those elements.
 */
export function fieldValue(value: unknown): string {
  if (
    value instanceof HTMLInputElement ||
    value instanceof HTMLSelectElement ||
    value instanceof HTMLTextAreaElement
  )
    return value.value;
  throw wrong('a form field', 'an input, a select or a text area', value);
}
