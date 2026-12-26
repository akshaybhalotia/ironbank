// The formats that only devices read (protocol.md, "Formats only devices
// read"). The server keeps them as opaque bytes. Each box is nonce (24) ‖
// XChaCha20-Poly1305 ciphertext. The associated data has a label with a
// version. spec/vectors/wire-v1.json → client_formats makes sure that these
// formats do not change.

import * as wire from './wire.ts';
import * as readers from './check.ts';

const {sodium} = wire;
type Bytes = Uint8Array;
const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true});

/** A box or a link that does not have the correct format. */
export class FormatError extends Error {}

/**
 * Make the ID of the copy of a household transfer in the personal books of its
 * member (protocol.md, D2).
 *
 * The key is the UMK of the member. Thus only their devices can link the two.
 *
 * @param umk - The user master key of the member.
 * @param household - The ID of the household.
 * @param entry - The ID of the transfer.
 * @param since - The seq from which the transfer last named the account of the
 *   member. Thus, if you delete a copy and it is necessary again, it is new.
 * @returns The ID, 16 bytes.
 */
export function copyId(
  umk: Bytes,
  household: Bytes,
  entry: Bytes,
  since: number
): Bytes {
  return sodium.crypto_generichash(
    16,
    wire.concat(household, entry, wire.u64be(since)),
    wire.kdfDerive(umk, 1, 'ib_copy_')
  );
}

/**
 * Make the ID of a record that your own device writes into your books for a
 * household (protocol.md, D3).
 *
 * These records are your Home head for each currency, the "Households" group
 * and the share of each month. The ID comes from the ID of the household and a
 * label. Thus, if two of your devices write a record, the result is one record.
 *
 * @param umk - Your user master key.
 * @param household - The ID of the household.
 * @param label - The label of the record.
 * @returns The ID, 16 bytes.
 */
export function homeId(umk: Bytes, household: Bytes, label: string): Bytes {
  return sodium.crypto_generichash(
    16,
    wire.concat(household, new TextEncoder().encode(label)),
    wire.kdfDerive(umk, 1, 'ib_home_')
  );
}

/**
 * Seal an alert (D4).
 *
 * The identity key of the sender signs its text. The notification key of the
 * recipient seals it.
 *
 * @param what - What the alert is about.
 * @param from - The user ID of the sender.
 * @param to - The user ID of the recipient.
 * @param at - The time of the alert, in milliseconds.
 * @param identitySk - The private identity key of the sender.
 * @param notifyPk - The public notification key of the recipient.
 * @returns The sealed alert.
 */
export function sealAlert(
  what: wire.AlertWhat,
  from: Bytes,
  to: Bytes,
  at: number,
  identitySk: Bytes,
  notifyPk: Bytes
): Bytes {
  const sig = sodium.crypto_sign_detached(
    wire.alertSigningInput(from, to, at, what),
    identitySk
  );
  return sodium.crypto_box_seal(
    wire.encode({v: 1, from, at, ...what, sig}),
    notifyPk
  );
}

// An older alert is a replay, and the device refuses it (review A.7).
export const ALERT_MAX_AGE = 2 * 86_400_000;

/**
 * Open a sealed alert.
 *
 * @param sealed - The sealed alert.
 * @param notifySk - Your private notification key.
 * @param me - Your user ID.
 * @param identityPk - The function that gives the public identity key of a
 *   member of a workspace. It gives null if the user is not a member there.
 * @param now - The time now, in milliseconds.
 * @returns What the alert says. It is null if the alert is not for you, or if
 *   its sender is not a member there. It is also null if the signature is not
 *   correct, or if the alert is more than two days old or more than one hour
 *   in the future. It is also null if its version is not 1, or if it cannot
 *   be read.
 */
export function openAlert(
  sealed: Bytes,
  notifySk: Bytes,
  me: Bytes,
  identityPk: (user: Bytes, workspace: Bytes) => Bytes | null,
  now = Date.now()
): (wire.AlertWhat & {from: Bytes; at: number}) | null {
  try {
    const x = wire.decode(
      sodium.crypto_box_seal_open(
        sealed,
        sodium.crypto_scalarmult_base(notifySk),
        notifySk
      )
    );
    const what = {
      workspace: readers.bytes(x.workspace),
      type: readers.str(x.type),
      action: readers.str(x.action),
      entity: readers.bytes(x.entity),
    };
    const [from, at] = [readers.bytes(x.from), readers.num(x.at)];
    if (
      ![what.workspace, what.entity, from].every(
        b => b instanceof Uint8Array
      ) ||
      typeof what.type !== 'string' ||
      typeof what.action !== 'string'
    )
      return null;
    if (
      typeof at !== 'number' ||
      now - at > ALERT_MAX_AGE ||
      at - now > 3_600_000
    )
      return null;
    const pk = x.v === 1 ? identityPk(from, what.workspace) : null;
    if (
      !pk ||
      !wire.verify(
        pk,
        wire.alertSigningInput(from, me, at, what),
        readers.bytes(x.sig)
      )
    )
      return null;
    return {...what, from, at};
  } catch {
    return null;
  }
}

/**
 * Make random bytes.
 *
 * @param n - The number of bytes.
 * @returns The bytes.
 */
export const random = (n: number): Bytes => sodium.randombytes_buf(n);

/**
 * Encrypt a message into a box: the nonce, then the ciphertext.
 *
 * @param key - The key.
 * @param message - The message.
 * @param ad - The associated data.
 * @param nonce - The nonce. The default is 24 random bytes.
 * @returns The box.
 */
export function aeadBox(
  key: Bytes,
  message: Bytes,
  ad: Bytes,
  nonce: Bytes = random(24)
): Bytes {
  return wire.concat(
    nonce,
    sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
      message,
      ad,
      null,
      nonce,
      key
    )
  );
}

/**
 * Decrypt a box.
 *
 * @param key - The key.
 * @param box - The box: the nonce, then the ciphertext.
 * @param ad - The associated data.
 * @returns The message.
 * @throws FormatError if the box does not open with the key.
 */
export function aeadOpen(key: Bytes, box: Bytes, ad: Bytes): Bytes {
  try {
    return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      box.subarray(24),
      ad,
      box.subarray(0, 24),
      key
    );
  } catch {
    throw new FormatError('this box does not open with that key');
  }
}

// --- The user master key, which the password key or the recovery key locks ---

type LockKind = 'password' | 'recovery';
/**
 * Make the associated data for the box of a user master key.
 *
 * @param kind - The key that locks it: "password" or "recovery".
 * @param userId - The user ID.
 * @returns The associated data.
 */
const umkAd = (kind: LockKind, userId: Bytes) =>
  wire.concat(te.encode(`tallybound/umk-by-${kind}/v1`), userId);
/**
 * Lock a user master key with the password key or the recovery key.
 *
 * @param kind - The key that locks it: "password" or "recovery".
 * @param key - The password key or the recovery key.
 * @param userId - The user ID.
 * @param umk - The user master key.
 * @param nonce - The nonce, if a test gives one.
 * @returns The box.
 */
export const lockUmk = (
  kind: LockKind,
  key: Bytes,
  userId: Bytes,
  umk: Bytes,
  nonce?: Bytes
): Bytes => aeadBox(key, umk, umkAd(kind, userId), nonce);
/**
 * Unlock a user master key with the password key or the recovery key.
 *
 * @param kind - The key that locks it: "password" or "recovery".
 * @param key - The password key or the recovery key.
 * @param userId - The user ID.
 * @param box - The box.
 * @returns The user master key.
 * @throws FormatError if the box does not open with the key.
 */
export const unlockUmk = (
  kind: LockKind,
  key: Bytes,
  userId: Bytes,
  box: Bytes
): Bytes => aeadOpen(key, box, umkAd(kind, userId));

// --- The key bundle: the private keys and the recovery code of the user. The
// master key locks it. ---

export type KeyBundle = {
  identitySeed: Bytes;
  exchangeSk: Bytes;
  notifySk: Bytes;
  recoveryCode: Bytes;
};
/**
 * Make the associated data for the key bundle.
 *
 * @param userId - The user ID.
 * @returns The associated data.
 */
const bundleAd = (userId: Bytes) =>
  wire.concat(te.encode('tallybound/key-bundle/v1'), userId);

/**
 * Lock the key bundle with the user master key.
 *
 * @param umk - The user master key.
 * @param userId - The user ID.
 * @param b - The key bundle.
 * @param nonce - The nonce, if a test gives one.
 * @returns The box.
 */
export function sealBundle(
  umk: Bytes,
  userId: Bytes,
  b: KeyBundle,
  nonce?: Bytes
): Bytes {
  const plain = wire.encode({
    v: 1,
    identity_seed: b.identitySeed,
    exchange_sk: b.exchangeSk,
    notify_sk: b.notifySk,
    recovery_code: b.recoveryCode,
  });
  return aeadBox(umk, plain, bundleAd(userId), nonce);
}

/**
 * Unlock the key bundle with the user master key.
 *
 * @param umk - The user master key.
 * @param userId - The user ID.
 * @param box - The box.
 * @returns The key bundle.
 * @throws FormatError if the box does not open, if the version is not known, or
 *   if a key does not have the correct size.
 * @throws WireError if the opened box is not a CBOR map.
 */
export function openBundle(umk: Bytes, userId: Bytes, box: Bytes): KeyBundle {
  const f = wire.decode(aeadOpen(umk, box, bundleAd(userId)));
  /**
   * Read one key of the bundle.
   *
   * @param name - The name of the field.
   * @param size - The size of the key, in bytes.
   * @returns The key.
   * @throws FormatError if the key is missing or does not have that size.
   */
  const b = (name: string, size: number) => {
    const v = f[name];
    if (!(v instanceof Uint8Array) || v.length !== size)
      throw new FormatError(`key bundle: bad ${name}`);
    return v;
  };
  if (f.v !== 1) throw new FormatError('key bundle: unknown version');
  return {
    identitySeed: b('identity_seed', 32),
    exchangeSk: b('exchange_sk', 32),
    notifySk: b('notify_sk', 32),
    recoveryCode: b('recovery_code', 20),
  };
}

// --- Boxes with a workspace key: epoch (4 bytes) ‖ nonce ‖ ciphertext ---

/**
 * Encrypt a message into a box with a workspace key and its epoch.
 *
 * @param key - The workspace key.
 * @param epoch - The epoch of the key.
 * @param message - The message.
 * @param ad - The associated data.
 * @param nonce - The nonce, if a test gives one.
 * @returns The box.
 */
function epochBox(
  key: Bytes,
  epoch: number,
  message: Bytes,
  ad: Bytes,
  nonce?: Bytes
): Bytes {
  return wire.concat(wire.u32be(epoch), aeadBox(key, message, ad, nonce));
}

/**
 * Decrypt a box with the workspace key of its epoch.
 *
 * @param keys - The workspace keys, by epoch.
 * @param box - The box.
 * @param ad - The associated data.
 * @returns The message.
 * @throws FormatError if the box is too short, if there is no key for its
 *   epoch, or if it does not open with the key.
 */
function openEpochBox(keys: Map<number, Bytes>, box: Bytes, ad: Bytes): Bytes {
  if (box.length < 4 + 24 + 16) throw new FormatError('box too short');
  const epoch = new DataView(box.buffer, box.byteOffset, 4).getUint32(0);
  const key = keys.get(epoch);
  if (!key) throw new FormatError(`no key for epoch ${epoch}`);
  return aeadOpen(key, box.subarray(4), ad);
}

/**
 * Make the associated data for the box of a role name.
 *
 * @param ws - The ID of the workspace.
 * @param roleId - The ID of the role.
 * @returns The associated data.
 */
const roleAd = (ws: Bytes, roleId: Bytes) =>
  wire.concat(te.encode('tallybound/role-name/v1'), ws, roleId);
/**
 * Encrypt the name of a role.
 *
 * @param key - The workspace key.
 * @param epoch - The epoch of the key.
 * @param ws - The ID of the workspace.
 * @param roleId - The ID of the role.
 * @param name - The name.
 * @param nonce - The nonce, if a test gives one.
 * @returns The box.
 */
export const roleNameBox = (
  key: Bytes,
  epoch: number,
  ws: Bytes,
  roleId: Bytes,
  name: string,
  nonce?: Bytes
): Bytes => epochBox(key, epoch, te.encode(name), roleAd(ws, roleId), nonce);
/**
 * Decrypt the name of a role.
 *
 * @param keys - The workspace keys, by epoch.
 * @param ws - The ID of the workspace.
 * @param roleId - The ID of the role.
 * @param box - The box.
 * @returns The name.
 * @throws FormatError if the box does not open, or if the name is not text.
 */
export function openRoleNameBox(
  keys: Map<number, Bytes>,
  ws: Bytes,
  roleId: Bytes,
  box: Bytes
): string {
  try {
    return td.decode(openEpochBox(keys, box, roleAd(ws, roleId)));
  } catch (e) {
    throw e instanceof FormatError
      ? e
      : new FormatError('role name is not text');
  }
}

// --- IDs ---

/**
 * Write a UUID as text.
 *
 * @param b - The 16 bytes of the UUID.
 * @returns The UUID as hex, with hyphens.
 */
export function uuidText(b: Bytes): string {
  const h = wire.hex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Read a UUID from text.
 *
 * @param s - The UUID as hex, with or without hyphens.
 * @returns The 16 bytes.
 * @throws FormatError if the text is not a UUID.
 */
export function uuidBytes(s: string): Bytes {
  const h = s.replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(h)) throw new FormatError('not a UUID');
  return wire.fromHex(h);
}

/**
 * Make a random (version 4) ID for a user, a device, a workspace, an entity, an
 * invite or a role.
 *
 * @returns The 16 bytes.
 */
export const newId = (): Bytes => uuidBytes(crypto.randomUUID());
/**
 * Make the ID of an occurrence of a recurring rule, or of its waiting record
 * (version 17).
 *
 * The ID comes from the rule and the date. Thus two copies are one record.
 *
 * @param rule - The ID of the rule.
 * @param due - The date of the occurrence.
 * @param tag - "entry" for the entry, or "due" for the waiting record.
 * @returns The ID, 16 bytes.
 */
export const occurrenceId = (
  rule: Bytes,
  due: string,
  tag: 'entry' | 'due'
): Bytes =>
  sodium.crypto_generichash(
    16,
    wire.concat(rule, new TextEncoder().encode(`${tag}:${due}`)),
    null
  );

/**
 * Make the ID of the statement of a card (version 19).
 *
 * The ID comes from the card and the date. Thus, if two devices type its
 * minimum, they write one record.
 *
 * @param account - The ID of the card account.
 * @param date - The date of the statement.
 * @returns The ID, 16 bytes.
 */
export const statementId = (account: Bytes, date: string): Bytes =>
  sodium.crypto_generichash(
    16,
    wire.concat(account, new TextEncoder().encode(`statement:${date}`)),
    null
  );

/**
 * Make the ID of the plan of a budget head in a draft (version 20).
 *
 * The ID comes from the draft and the head. Thus, if two earners change it,
 * they write one record.
 *
 * @param draft - The ID of the draft.
 * @param head - The ID of the head.
 * @returns The ID, 16 bytes.
 */
export const draftHeadId = (draft: Bytes, head: Bytes): Bytes =>
  sodium.crypto_generichash(
    16,
    wire.concat(draft, new TextEncoder().encode('draft_head:'), head),
    null
  );

/**
 * Make a time-ordered (version 7) ID for change_id, as the envelope needs.
 *
 * @param now - The time now, in milliseconds.
 * @returns The 16 bytes.
 */
export function newChangeId(now = Date.now()): Bytes {
  const b = random(16);
  new DataView(b.buffer).setUint32(0, Math.floor(now / 2 ** 16));
  new DataView(b.buffer).setUint16(4, now % 2 ** 16);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  return b;
}

// --- Links. The secret goes after the #, because browsers never send that
// part to the server. ---

type InviteLink = {
  workspaceId: Bytes;
  inviteId: Bytes;
  secret: Bytes;
  createHash: Bytes;
};

/**
 * Make an invite link.
 *
 * @param origin - The origin of the app.
 * @param l - The IDs, the secret and the hash of the invite.
 * @returns The link.
 */
export const inviteLink = (origin: string, l: InviteLink): string =>
  `${origin}/join/${uuidText(l.workspaceId)}/${uuidText(l.inviteId)}#${wire.b64e(l.secret)}.${wire.b64e(l.createHash)}`;

/**
 * Parse an invite link.
 *
 * @param link - The link.
 * @returns The IDs, the secret and the hash of the invite.
 * @throws FormatError if the text is not an invite link, or if the link is
 *   damaged.
 * @throws WireError if a part of the link is not base64url.
 */
export function parseInviteLink(link: string): InviteLink {
  const m =
    /\/join\/([0-9a-f-]{36})\/([0-9a-f-]{36})#([\w-]+)\.([\w-]+)$/i.exec(
      link.trim()
    );
  if (!m) throw new FormatError('that is not an invite link');
  const l = {
    workspaceId: uuidBytes(m[1]),
    inviteId: uuidBytes(m[2]),
    secret: wire.b64d(m[3]),
    createHash: wire.b64d(m[4]),
  };
  if (l.secret.length !== 16 || l.createHash.length !== 32)
    throw new FormatError('that invite link is damaged');
  return l;
}

type PairingLink = {secret: Bytes; exchangePk: Bytes};

/**
 * Make a pairing link.
 *
 * @param origin - The origin of the app.
 * @param p - The secret and the public exchange key.
 * @returns The link.
 */
export const pairingLink = (origin: string, p: PairingLink): string =>
  `${origin}/pair#${wire.b64e(p.secret)}.${wire.b64e(p.exchangePk)}`;

/**
 * Parse a pairing link.
 *
 * @param link - The link.
 * @returns The secret and the public exchange key.
 * @throws FormatError if the text is not a pairing link, or if the link is
 *   damaged.
 * @throws WireError if a part of the link is not base64url.
 */
export function parsePairingLink(link: string): PairingLink {
  const m = /\/pair#([\w-]+)\.([\w-]+)$/.exec(link.trim());
  if (!m) throw new FormatError('that is not a device approval code');
  const p = {secret: wire.b64d(m[1]), exchangePk: wire.b64d(m[2])};
  if (p.secret.length !== 15 || p.exchangePk.length !== 32)
    throw new FormatError('that approval code is damaged');
  return p;
}

/**
 * Write the pairing secret as a code that a person can type.
 *
 * The code has 24 Crockford base32 characters in groups of 4.
 *
 * @param secret - The secret.
 * @returns The code.
 */
export const pairingCode = (secret: Bytes): string =>
  wire.crockfordText(secret);
/**
 * Read the pairing secret from a code that a person typed.
 *
 * @param code - The code.
 * @returns The secret, 15 bytes.
 * @throws WireError if the code does not have the correct characters.
 */
export const pairingCodeSecret = (code: string): Bytes =>
  wire.crockfordBytes(code, 15);
