// The wire format from protocol.md, as server/ironbank/wire.py does it: canonical CBOR, signing inputs, hashes, MACs.
// spec/vectors/wire-v1.json pins every byte. Signed bytes are checked exactly as received, never re-encoded first.

import sodium, {
  base64_variants,
  compare,
  from_base64,
  from_hex,
  ready as sodiumReady,
  to_base64,
  to_hex,
} from 'libsodium-wrappers-sumo';
import {
  decode as cborDecode,
  encode as cborEncode,
  rfc8949EncodeOptions,
} from 'cborg';
import {Malformed} from './check.ts';

export {sodium};
export const ready: Promise<void> = sodiumReady;

const te = new TextEncoder();
const label = (s: string) => te.encode(s);

const CHANGE_LABEL = label('ironbank/change/v1');
const CONTROL_LABEL = label('ironbank/control/v1');
const CONTROL_HASH_LABEL = label('ironbank/control-hash/v1');
const INVITE_KEY_LABEL = label('ironbank/invite-key/v1');
const JOIN_LABEL = label('ironbank/join/v1');
const PAIRING_KEY_LABEL = label('ironbank/pairing-key/v1');
const PAIRING_MAC_LABEL = label('ironbank/pairing/v1');
const REPLACE_KEYS_LABEL = label('ironbank/replace-keys/v1');
const SNAPSHOT_LABEL = label('ironbank/snapshot/v1');
const SIGNIN_DEVICE_LABEL = label('ironbank/signin-device/v1');
const ALERT_LABEL = label('ironbank/alert/v1');

// What an alert says, with no text: its recipient writes the words from its own copy (review A.7).
export type AlertWhat = {
  workspace: Uint8Array;
  type: string;
  action: string;
  entity: Uint8Array;
};
const KEY_COMMITMENT_LABEL = label('ironbank/key-commitment/v1');

export class WireError extends Error {}

// --- bytes ------------------------------------------------------------------------------------------------

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && compare(a, b) === 0;
}

// Two field values alike: bytes by content, lists and maps as their canonical encodings. The one deep equality (review C.2.2).
export function same(a: Value | undefined, b: Value | undefined): boolean {
  if (a === b) return true;
  if (a instanceof Uint8Array && b instanceof Uint8Array) return equal(a, b);
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    a === null ||
    b === null
  )
    return false;
  return equal(encode({v: a}), encode({v: b}));
}

export const hex = (b: Uint8Array) => to_hex(b);
export const fromHex = (s: string) => from_hex(s);

export function u32be(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n);
  return b;
}

export function u64be(n: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n));
  return b;
}

// base64url without padding: bytes in JSON.
export const b64e = (b: Uint8Array) =>
  to_base64(b, base64_variants.URLSAFE_NO_PADDING);

// Missing (undefined) is a WireError too: a log entry from the server without the field.
export function b64d(s: string | undefined): Uint8Array {
  if (typeof s !== 'string') throw new WireError('expected base64url text');
  try {
    return from_base64(s, base64_variants.URLSAFE_NO_PADDING);
  } catch {
    throw new WireError('bad base64url');
  }
}

// --- canonical CBOR (RFC 8949 §4.2.1) --------------------------------------------------------------------
// Allowed: maps with text keys, text, byte strings, integers within ±(2^53 - 1), booleans, arrays.
// No floats, tags, null or indefinite lengths.

export type Value =
  | boolean
  | number
  | string
  | Uint8Array
  | Value[]
  | {[key: string]: Value};
export type Fields = {[key: string]: Value};

/**
 * Tell if a value is a map of fields: an object, not an array or bytes.
 *
 * @param v - The value.
 * @returns True if the value is a map.
 */
export function isFields(v: Value | undefined): v is Fields {
  return (
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    !(v instanceof Uint8Array)
  );
}

/**
 * Read a value as a map of fields.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The value, as fields.
 * @throws Malformed if the value is not a map.
 */
export function fields(v: Value | undefined, what = 'a value'): Fields {
  if (!isFields(v)) throw new Malformed(`${what}: expected a map`);
  return v;
}

/**
 * Read a value as a list.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The value, as a list of values.
 * @throws Malformed if the value is not a list.
 */
export function list(v: Value | undefined, what = 'a value'): Value[] {
  if (!Array.isArray(v)) throw new Malformed(`${what}: expected a list`);
  return v;
}

/**
 * Read a value as a list of maps.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The value, as a list of fields.
 * @throws Malformed if the value is not a list, or an item is not a map.
 */
export function fieldsList(v: Value | undefined, what = 'a value'): Fields[] {
  return list(v, what).map((x, i) => fields(x, `${what}[${i}]`));
}

/**
 * Tell if a decoded value holds only the types that canonical CBOR allows here.
 *
 * @param value - The decoded value.
 * @returns True if it is a value of the wire format.
 * @throws WireError if it nests too deep or holds a type that is not allowed.
 */
function isValue(value: unknown): value is Value {
  checkTypes(value);
  return true;
}

function checkTypes(value: unknown, depth = 0): void {
  if (depth > 8) throw new WireError('nested too deep');
  if (
    typeof value === 'boolean' ||
    typeof value === 'string' ||
    value instanceof Uint8Array
  )
    return;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value))
      throw new WireError('integers only, within ±(2^53 - 1)');
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) checkTypes(v, depth + 1);
    return;
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    for (const v of Object.values(value)) checkTypes(v, depth + 1);
    return;
  }
  throw new WireError(
    `type not allowed: ${value === null ? 'null' : typeof value}`
  );
}

export function encode(value: Fields): Uint8Array {
  checkTypes(value);
  return cborEncode(value, rfc8949EncodeOptions);
}

// Decode canonical CBOR, refusing anything that isn't byte-for-byte canonical.
// For bytes this device stored after decoding them strictly once: no type or canonical checks (review C.4.2).
export function decodeStored(data: Uint8Array): Fields {
  const value: unknown = cborDecode(data, {
    allowUndefined: false,
    allowIndefinite: false,
    allowBigInt: false,
  });
  if (!isStored(value)) throw new WireError('expected a map');
  return value;
}

/**
 * Tell if a stored value is a map. Its contents were checked when it was first decoded.
 *
 * @param value - The decoded value.
 * @returns True if the value is a map.
 */
function isStored(value: unknown): value is Fields {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Uint8Array)
  );
}

export function decode(data: Uint8Array): Fields {
  let value: unknown;
  try {
    value = cborDecode(data, {
      allowUndefined: false,
      allowIndefinite: false,
      allowBigInt: false,
      rejectDuplicateMapKeys: true,
    });
  } catch {
    throw new WireError('not CBOR');
  }
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value instanceof Uint8Array
  ) {
    throw new WireError('expected a map');
  }
  if (!isValue(value) || !isFields(value))
    throw new WireError('expected a map');
  if (!equal(cborEncode(value, rfc8949EncodeOptions), data))
    throw new WireError('not canonical CBOR');
  return value;
}

// --- hashes, key derivation, passwords ---------------------------------------------------------------------

export function blake2b(
  data: Uint8Array,
  key: Uint8Array | null = null,
  size = 32
): Uint8Array {
  return sodium.crypto_generichash(size, data, key);
}

export function kdfDerive(
  masterKey: Uint8Array,
  subkeyId: number,
  context: string,
  size = 32
): Uint8Array {
  if (masterKey.length !== 32 || context.length !== 8)
    throw new WireError('kdf needs a 32-byte key and an 8-byte context');
  return sodium.crypto_kdf_derive_from_key(size, subkeyId, context, masterKey);
}

export function stretchPassword(
  password: string,
  salt: Uint8Array,
  opslimit: number,
  memlimit: number
): Uint8Array {
  return sodium.crypto_pwhash(
    32,
    password,
    salt,
    opslimit,
    memlimit,
    sodium.crypto_pwhash_ALG_ARGON2ID13
  );
}

// [auth_key, password_key]: the first is sent to sign in, the second never leaves the device.
export function splitPassword(stretched: Uint8Array): [Uint8Array, Uint8Array] {
  return [
    kdfDerive(stretched, 1, 'ib_auth_'),
    kdfDerive(stretched, 1, 'ib_unlck'),
  ];
}

// --- typed codes: Crockford base32 in groups of 4 (recovery codes: 20 bytes; pairing codes: 15) ------------

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

// Case, spaces and hyphens are ignored; I and L read as 1, O as 0.
export function crockfordBytes(code: string, size: number): Uint8Array {
  const cleaned = code
    .toUpperCase()
    .replace(/[- ]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
  const chars = (size * 8) / 5;
  if (
    cleaned.length !== chars ||
    Array.from(cleaned).some(c => !CROCKFORD.includes(c))
  )
    throw new WireError(`the code is ${chars} characters`);
  let n = 0n;
  for (const c of cleaned) n = (n << 5n) | BigInt(CROCKFORD.indexOf(c));
  return fromHex(n.toString(16).padStart(size * 2, '0'));
}

export function crockfordText(raw: Uint8Array): string {
  let n = BigInt('0x' + hex(raw));
  let chars = '';
  for (let i = 0; i < (raw.length * 8) / 5; i++, n >>= 5n)
    chars = CROCKFORD[Number(n & 31n)] + chars;
  return chars.match(/.{4}/g)!.join('-');
}

export const recoveryCodeBytes = (code: string) => crockfordBytes(code, 20);

export function recoveryCodeText(raw: Uint8Array): string {
  if (raw.length !== 20) throw new WireError('a recovery code holds 20 bytes');
  return crockfordText(raw);
}

export function recoveryKey(code: string): Uint8Array {
  return kdfDerive(
    blake2b(concat(label('ironbank/recovery/v1'), recoveryCodeBytes(code))),
    1,
    'ib_recov'
  );
}

// --- hashes and MACs over protocol messages ----------------------------------------------------------------

export const controlHash = (body: Uint8Array) =>
  blake2b(concat(CONTROL_HASH_LABEL, body));

// The invite's Ed25519 seed. Only the link holds the secret; the log holds just the public key.
export const inviteSeed = (inviteSecret: Uint8Array) =>
  blake2b(concat(INVITE_KEY_LABEL, inviteSecret));

export const joinSigningInput = (
  workspaceId: Uint8Array,
  inviteId: Uint8Array,
  member: Uint8Array,
  identityPk: Uint8Array,
  exchangePk: Uint8Array
) => concat(JOIN_LABEL, workspaceId, inviteId, member, identityPk, exchangePk);

export function pairingMac(
  pairingSecret: Uint8Array,
  payload: Uint8Array
): Uint8Array {
  return blake2b(
    concat(PAIRING_MAC_LABEL, payload),
    blake2b(concat(PAIRING_KEY_LABEL, pairingSecret))
  );
}

export const changeSigningInput = (
  envelope: Uint8Array,
  nonce: Uint8Array,
  ciphertext: Uint8Array
) => concat(CHANGE_LABEL, envelope, nonce, ciphertext);

export const controlSigningInput = (body: Uint8Array) =>
  concat(CONTROL_LABEL, body);

export const replaceKeysProofInput = (
  workspaceId: Uint8Array,
  oldIdentityPk: Uint8Array,
  identityPk: Uint8Array,
  exchangePk: Uint8Array
) =>
  concat(
    REPLACE_KEYS_LABEL,
    workspaceId,
    oldIdentityPk,
    identityPk,
    exchangePk
  );

// Signed into create and rotate entries, so a device can tell a genuine workspace key from a planted one.
export const keyCommitment = (
  workspaceId: Uint8Array,
  epoch: number,
  key: Uint8Array
) => blake2b(concat(KEY_COMMITMENT_LABEL, workspaceId, u32be(epoch), key));

// blobHash is BLAKE2b-256 of the encrypted snapshot file.
export const snapshotSigningInput = (
  workspaceId: Uint8Array,
  seq: number,
  epoch: number,
  blobHash: Uint8Array
) => concat(SNAPSHOT_LABEL, workspaceId, u64be(seq), u32be(epoch), blobHash);

// What a device signs to show sign-in it holds its key (review A.13): the salt call's one-time challenge.
export const signinDeviceSigningInput = (
  challenge: Uint8Array,
  deviceId: Uint8Array,
  username: string
) =>
  concat(
    SIGNIN_DEVICE_LABEL,
    challenge,
    deviceId,
    new TextEncoder().encode(username)
  );

// What a sealed alert's sender signs: who it's from and to, when, and its text (protocol.md, Push notifications).
export const alertSigningInput = (
  from: Uint8Array,
  to: Uint8Array,
  at: number,
  w: AlertWhat
) =>
  concat(
    ALERT_LABEL,
    encode({
      from,
      to,
      at,
      workspace: w.workspace,
      type: w.type,
      action: w.action,
      entity: w.entity,
    })
  );

export function verify(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array
): boolean {
  try {
    return sodium.crypto_sign_verify_detached(signature, message, publicKey);
  } catch {
    return false;
  }
}
