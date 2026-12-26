// The wire format from protocol.md, as server/tallybound/wire.py does it:
// canonical CBOR, signing inputs, hashes and MACs.
// The test vectors in spec/vectors/wire-v1.json set each byte. The code checks
// signed bytes as it receives them, with no change. It does not encode them
// again first.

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
/**
 * Encode the text of a label as UTF-8 bytes.
 *
 * @param s - The text of the label.
 * @returns The bytes.
 */
const label = (s: string) => te.encode(s);

const CHANGE_LABEL = label('tallybound/change/v1');
const CONTROL_LABEL = label('tallybound/control/v1');
const CONTROL_HASH_LABEL = label('tallybound/control-hash/v1');
const INVITE_KEY_LABEL = label('tallybound/invite-key/v1');
const JOIN_LABEL = label('tallybound/join/v1');
const PAIRING_KEY_LABEL = label('tallybound/pairing-key/v1');
const PAIRING_MAC_LABEL = label('tallybound/pairing/v1');
const REPLACE_KEYS_LABEL = label('tallybound/replace-keys/v1');
const SNAPSHOT_LABEL = label('tallybound/snapshot/v1');
const SIGNIN_DEVICE_LABEL = label('tallybound/signin-device/v1');
const ALERT_LABEL = label('tallybound/alert/v1');

/**
 * The data of a notification, with no text. Its recipient writes the words from
 * the copy of the record that it has (review A.7).
 */
export type AlertWhat = {
  workspace: Uint8Array;
  type: string;
  action: string;
  entity: Uint8Array;
};
const KEY_COMMITMENT_LABEL = label('tallybound/key-commitment/v1');

/** An error in bytes or text that the wire format does not allow. */
export class WireError extends Error {}

// --- bytes -------------------------------------------------------------------

/**
 * Join byte arrays into one array.
 *
 * @param parts - The byte arrays, in sequence.
 * @returns A new array that holds all the bytes.
 */
export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Compare two byte arrays.
 *
 * @param a - The first array.
 * @param b - The second array.
 * @returns True if the arrays have the same length and the same bytes.
 */
export function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && compare(a, b) === 0;
}

/**
 * Tell if two field values are the same.
 *
 * The function compares bytes by their content, and lists and maps by their
 * canonical encodings. It is the only deep equality (review C.2.2).
 *
 * @param a - The first value.
 * @param b - The second value.
 * @returns True if the values are the same.
 * @throws WireError if a list or map holds a type that the format cannot hold.
 */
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

/**
 * Encode bytes as hex.
 *
 * @param b - The bytes.
 * @returns The hex text.
 */
export const hex = (b: Uint8Array): string => to_hex(b);
/**
 * Decode hex text to bytes.
 *
 * @param s - The hex text.
 * @returns The bytes.
 * @throws Error if the text is not hex.
 */
export const fromHex = (s: string): Uint8Array => from_hex(s);

/**
 * Encode a number as 4 bytes, big-endian.
 *
 * @param n - The number. It must fit in 32 bits.
 * @returns The 4 bytes.
 */
export function u32be(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n);
  return b;
}

/**
 * Encode a number as 8 bytes, big-endian.
 *
 * @param n - The number. It must be an integer that is not negative.
 * @returns The 8 bytes.
 * @throws RangeError if the number is not an integer.
 */
export function u64be(n: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n));
  return b;
}

/**
 * Encode bytes as base64url without padding, for bytes in JSON.
 *
 * @param b - The bytes.
 * @returns The base64url text.
 */
export const b64e = (b: Uint8Array): string =>
  to_base64(b, base64_variants.URLSAFE_NO_PADDING);

/**
 * Decode base64url text without padding.
 *
 * A missing value (undefined) also causes a WireError. This occurs for a log
 * entry from the server that does not have the field.
 *
 * @param s - The base64url text.
 * @returns The bytes.
 * @throws WireError if the value is not text, or is not base64url.
 */
export function b64d(s: string | undefined): Uint8Array {
  if (typeof s !== 'string')
    throw new WireError('the value must be base64url text');
  try {
    return from_base64(s, base64_variants.URLSAFE_NO_PADDING);
  } catch {
    throw new WireError('the base64url text is not correct');
  }
}

// --- canonical CBOR (RFC 8949 §4.2.1) ----------------------------------------
// The format can hold only these types: maps with text keys, text, byte
// strings, integers from -(2^53 - 1) to 2^53 - 1, booleans and arrays.
// It cannot hold floats, tags, null or indefinite lengths.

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
 * Tell if a decoded value holds only the types that the format can hold.
 *
 * @param value - The decoded value.
 * @returns True if it is a value of the wire format.
 * @throws WireError if it nests too deep or holds a type that the format
 * cannot hold.
 */
function isValue(value: unknown): value is Value {
  checkTypes(value);
  return true;
}

/**
 * Make sure that a decoded value holds only the types that the format can
 * hold.
 *
 * @param value - The decoded value.
 * @param depth - The level of nesting of the value. The limit is 8.
 * @throws WireError if the value nests more than 8 levels deep, or holds a
 * type that the format cannot hold.
 */
function checkTypes(value: unknown, depth = 0): void {
  if (depth > 8) throw new WireError('the value has too many levels');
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
    `this type is not permitted: ${value === null ? 'null' : typeof value}`
  );
}

/**
 * Encode fields as canonical CBOR.
 *
 * @param value - The fields.
 * @returns The bytes.
 * @throws WireError if the fields nest too deep, or hold a type that the
 * format cannot hold.
 */
export function encode(value: Fields): Uint8Array {
  checkTypes(value);
  return cborEncode(value, rfc8949EncodeOptions);
}

/**
 * Decode CBOR bytes that this device stored after it decoded them one time
 * with all the checks.
 *
 * The function does no type checks and no canonical checks on these bytes
 * (review C.4.2).
 *
 * @param data - The stored bytes.
 * @returns The fields.
 * @throws WireError if the value is not a map. The CBOR decoder throws a
 * different error if the bytes are not CBOR.
 */
export function decodeStored(data: Uint8Array): Fields {
  const value: unknown = cborDecode(data, {
    allowUndefined: false,
    allowIndefinite: false,
    allowBigInt: false,
  });
  if (!isStored(value)) throw new WireError('the data must be a map');
  return value;
}

/**
 * Tell if a stored value is a map.
 *
 * The code checked its contents when it first decoded it.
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

/**
 * Decode canonical CBOR, and stop with an error if the bytes are not canonical
 * byte for byte.
 *
 * @param data - The bytes.
 * @returns The fields.
 * @throws WireError if the bytes are not CBOR, are not a map, hold a type that
 * the format cannot hold, or are not canonical.
 */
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
    throw new WireError('the data is not CBOR');
  }
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value instanceof Uint8Array
  ) {
    throw new WireError('the data must be a map');
  }
  if (!isValue(value) || !isFields(value))
    throw new WireError('the data must be a map');
  if (!equal(cborEncode(value, rfc8949EncodeOptions), data))
    throw new WireError('the data is not canonical CBOR');
  return value;
}

// --- hashes, key derivation, passwords ---------------------------------------

/**
 * Calculate a BLAKE2b hash.
 *
 * @param data - The bytes.
 * @param key - The key for a keyed hash (a MAC), or null for no key.
 * @param size - The length of the hash, in bytes.
 * @returns The hash.
 */
export function blake2b(
  data: Uint8Array,
  key: Uint8Array | null = null,
  size = 32
): Uint8Array {
  return sodium.crypto_generichash(size, data, key);
}

/**
 * Make a subkey from a master key with the KDF of libsodium.
 *
 * @param masterKey - The master key, 32 bytes.
 * @param subkeyId - The number of the subkey.
 * @param context - The context, 8 characters.
 * @param size - The length of the subkey, in bytes.
 * @returns The subkey.
 * @throws WireError if the master key is not 32 bytes, or the context is not
 * 8 characters.
 */
export function kdfDerive(
  masterKey: Uint8Array,
  subkeyId: number,
  context: string,
  size = 32
): Uint8Array {
  if (masterKey.length !== 32 || context.length !== 8)
    throw new WireError('kdf must have a 32-byte key and an 8-byte context');
  return sodium.crypto_kdf_derive_from_key(size, subkeyId, context, masterKey);
}

/**
 * Stretch a password into a 32-byte key with Argon2id.
 *
 * @param password - The password.
 * @param salt - The salt.
 * @param opslimit - The Argon2id limit on operations.
 * @param memlimit - The Argon2id limit on memory, in bytes.
 * @returns The 32-byte key.
 */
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

/**
 * Make two keys from a stretched password.
 *
 * The device sends the first key to sign in. The other key stays on the
 * device.
 *
 * @param stretched - The stretched password.
 * @returns The two keys: `[auth_key, password_key]`.
 */
export function splitPassword(stretched: Uint8Array): [Uint8Array, Uint8Array] {
  return [
    kdfDerive(stretched, 1, 'ib_auth_'),
    kdfDerive(stretched, 1, 'ib_unlck'),
  ];
}

// --- typed codes: Crockford base32 in groups of 4 ----------------------------
// A recovery code holds 20 bytes. A pairing code holds 15 bytes.

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Decode a typed code to bytes.
 *
 * The function ignores case, spaces and hyphens. It reads I and L as 1, and O
 * as 0.
 *
 * @param code - The code that the user typed.
 * @param size - The number of bytes in the code.
 * @returns The bytes.
 * @throws WireError if the code does not have the correct number of
 * characters, or has a character that is not Crockford base32.
 */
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

/**
 * Encode bytes as a typed code: Crockford base32 in groups of 4, with hyphens.
 *
 * @param raw - The bytes.
 * @returns The text of the code.
 */
export function crockfordText(raw: Uint8Array): string {
  let n = BigInt('0x' + hex(raw));
  let chars = '';
  for (let i = 0; i < (raw.length * 8) / 5; i++, n >>= 5n)
    chars = CROCKFORD[Number(n & 31n)] + chars;
  return chars.match(/.{4}/g)!.join('-');
}

/**
 * Decode a recovery code to its 20 bytes.
 *
 * @param code - The code that the user typed.
 * @returns The 20 bytes.
 * @throws WireError if the code is not 32 Crockford base32 characters.
 */
export const recoveryCodeBytes = (code: string): Uint8Array =>
  crockfordBytes(code, 20);

/**
 * Encode the 20 bytes of a recovery code as text.
 *
 * @param raw - The 20 bytes.
 * @returns The text of the code.
 * @throws WireError if there are not 20 bytes.
 */
export function recoveryCodeText(raw: Uint8Array): string {
  if (raw.length !== 20) throw new WireError('a recovery code holds 20 bytes');
  return crockfordText(raw);
}

/**
 * Make the recovery key from a recovery code.
 *
 * @param code - The recovery code that the user typed.
 * @returns The recovery key.
 * @throws WireError if the code is not a recovery code.
 */
export function recoveryKey(code: string): Uint8Array {
  return kdfDerive(
    blake2b(concat(label('tallybound/recovery/v1'), recoveryCodeBytes(code))),
    1,
    'ib_recov'
  );
}

// --- hashes and MACs of protocol messages ------------------------------------

/**
 * Calculate the hash of the body of a control entry.
 *
 * @param body - The body.
 * @returns The hash.
 */
export const controlHash = (body: Uint8Array): Uint8Array =>
  blake2b(concat(CONTROL_HASH_LABEL, body));

/**
 * Make the Ed25519 seed of an invite.
 *
 * Only the link holds the secret. The log holds only the public key.
 *
 * @param inviteSecret - The secret of the invite.
 * @returns The seed.
 */
export const inviteSeed = (inviteSecret: Uint8Array): Uint8Array =>
  blake2b(concat(INVITE_KEY_LABEL, inviteSecret));

/**
 * Make the bytes that the invite key signs for a join.
 *
 * @param workspaceId - The ID of the workspace.
 * @param inviteId - The ID of the invite.
 * @param member - The user ID of the member who joins.
 * @param identityPk - The public identity key of the member.
 * @param exchangePk - The public exchange key of the member.
 * @returns The bytes to sign.
 */
export const joinSigningInput = (
  workspaceId: Uint8Array,
  inviteId: Uint8Array,
  member: Uint8Array,
  identityPk: Uint8Array,
  exchangePk: Uint8Array
): Uint8Array =>
  concat(JOIN_LABEL, workspaceId, inviteId, member, identityPk, exchangePk);

/**
 * Calculate the MAC of a pairing message.
 *
 * @param pairingSecret - The secret of the pairing.
 * @param payload - The bytes of the message.
 * @returns The MAC.
 */
export function pairingMac(
  pairingSecret: Uint8Array,
  payload: Uint8Array
): Uint8Array {
  return blake2b(
    concat(PAIRING_MAC_LABEL, payload),
    blake2b(concat(PAIRING_KEY_LABEL, pairingSecret))
  );
}

/**
 * Make the bytes that a change signs.
 *
 * @param envelope - The envelope.
 * @param nonce - The nonce.
 * @param ciphertext - The ciphertext.
 * @returns The bytes to sign.
 */
export const changeSigningInput = (
  envelope: Uint8Array,
  nonce: Uint8Array,
  ciphertext: Uint8Array
): Uint8Array => concat(CHANGE_LABEL, envelope, nonce, ciphertext);

/**
 * Make the bytes that a control entry signs.
 *
 * @param body - The body of the control entry.
 * @returns The bytes to sign.
 */
export const controlSigningInput = (body: Uint8Array): Uint8Array =>
  concat(CONTROL_LABEL, body);

/**
 * Make the bytes that the new identity key signs to replace the keys of a
 * member.
 *
 * @param workspaceId - The ID of the workspace.
 * @param oldIdentityPk - The old public identity key.
 * @param identityPk - The new public identity key.
 * @param exchangePk - The new public exchange key.
 * @returns The bytes to sign.
 */
export const replaceKeysProofInput = (
  workspaceId: Uint8Array,
  oldIdentityPk: Uint8Array,
  identityPk: Uint8Array,
  exchangePk: Uint8Array
): Uint8Array =>
  concat(
    REPLACE_KEYS_LABEL,
    workspaceId,
    oldIdentityPk,
    identityPk,
    exchangePk
  );

/**
 * Calculate the commitment to a workspace key.
 *
 * The `create` entries and the `rotate` entries sign it. Thus a device can
 * tell a correct workspace key from a false key that an attacker added.
 *
 * @param workspaceId - The ID of the workspace.
 * @param epoch - The epoch of the key.
 * @param key - The workspace key.
 * @returns The commitment.
 */
export const keyCommitment = (
  workspaceId: Uint8Array,
  epoch: number,
  key: Uint8Array
): Uint8Array =>
  blake2b(concat(KEY_COMMITMENT_LABEL, workspaceId, u32be(epoch), key));

/**
 * Make the bytes that a snapshot signs.
 *
 * @param workspaceId - The ID of the workspace.
 * @param seq - The seq of the log at the snapshot.
 * @param epoch - The epoch of the workspace key.
 * @param blobHash - The BLAKE2b-256 hash of the encrypted snapshot file.
 * @returns The bytes to sign.
 */
export const snapshotSigningInput = (
  workspaceId: Uint8Array,
  seq: number,
  epoch: number,
  blobHash: Uint8Array
): Uint8Array =>
  concat(SNAPSHOT_LABEL, workspaceId, u64be(seq), u32be(epoch), blobHash);

/**
 * Make the bytes that a device signs at sign-in to show that it holds its key
 * (review A.13).
 *
 * @param challenge - The one-time challenge that the salt endpoint gives.
 * @param deviceId - The ID of the device.
 * @param username - The username.
 * @returns The bytes to sign.
 */
export const signinDeviceSigningInput = (
  challenge: Uint8Array,
  deviceId: Uint8Array,
  username: string
): Uint8Array =>
  concat(
    SIGNIN_DEVICE_LABEL,
    challenge,
    deviceId,
    new TextEncoder().encode(username)
  );

/**
 * Make the bytes that the sender of a sealed notification signs.
 *
 * The bytes tell who sends it, who gets it, when, and its text: the data of
 * the notification (protocol.md, "Push notifications").
 *
 * @param from - The sender.
 * @param to - The recipient.
 * @param at - The time.
 * @param w - The data of the notification.
 * @returns The bytes to sign.
 */
export const alertSigningInput = (
  from: Uint8Array,
  to: Uint8Array,
  at: number,
  w: AlertWhat
): Uint8Array =>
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

/**
 * Do a check of an Ed25519 signature.
 *
 * @param publicKey - The public key of the signer.
 * @param message - The signed bytes.
 * @param signature - The signature.
 * @returns True if the signature is correct, or false if not, or if an input
 * is not correct.
 */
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
