// Formats only devices read (protocol.md, "Formats only devices read"). The server stores them as opaque bytes.
// Every box is nonce (24) ‖ XChaCha20-Poly1305 ciphertext, with a versioned label in the associated data.
// spec/vectors/wire-v1.json → client_formats pins them.

import * as wire from "./wire.ts";

const { sodium } = wire;
type Bytes = Uint8Array;
const te = new TextEncoder();
const td = new TextDecoder("utf-8", { fatal: true });

export class FormatError extends Error {}

// A household transfer's copy in its member's personal books (protocol.md, D2): keyed with their UMK, so only their devices
// link the two. since: the seq from which the transfer last named their account, so a copy deleted and needed again is new.
export function copyId(umk: Bytes, household: Bytes, entry: Bytes, since: number): Bytes {
  const n = new Uint8Array(8);
  new DataView(n.buffer).setBigUint64(0, BigInt(since));
  return sodium.crypto_generichash(16, wire.concat(household, entry, n), sodium.crypto_kdf_derive_from_key(32, 1, "ib_copy_", umk));
}

export const random = (n: number) => sodium.randombytes_buf(n);

export function aeadBox(key: Bytes, message: Bytes, ad: Bytes, nonce: Bytes = random(24)): Bytes {
  return wire.concat(nonce, sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(message, ad, null, nonce, key));
}

export function aeadOpen(key: Bytes, box: Bytes, ad: Bytes): Bytes {
  try {
    return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, box.subarray(24), ad, box.subarray(0, 24), key);
  } catch {
    throw new FormatError("this box doesn't open with that key");
  }
}

// --- the user master key, locked by the password key or the recovery key ----------------------------------

type LockKind = "password" | "recovery";
const umkAd = (kind: LockKind, userId: Bytes) => wire.concat(te.encode(`ironbank/umk-by-${kind}/v1`), userId);
export const lockUmk = (kind: LockKind, key: Bytes, userId: Bytes, umk: Bytes, nonce?: Bytes) => aeadBox(key, umk, umkAd(kind, userId), nonce);
export const unlockUmk = (kind: LockKind, key: Bytes, userId: Bytes, box: Bytes) => aeadOpen(key, box, umkAd(kind, userId));

// --- the key bundle: the user's private keys and recovery code, locked by the master key -------------------

export type KeyBundle = { identitySeed: Bytes; exchangeSk: Bytes; notifySk: Bytes; recoveryCode: Bytes };
const bundleAd = (userId: Bytes) => wire.concat(te.encode("ironbank/key-bundle/v1"), userId);

export function sealBundle(umk: Bytes, userId: Bytes, b: KeyBundle, nonce?: Bytes): Bytes {
  const plain = wire.encode({ v: 1, identity_seed: b.identitySeed, exchange_sk: b.exchangeSk, notify_sk: b.notifySk, recovery_code: b.recoveryCode });
  return aeadBox(umk, plain, bundleAd(userId), nonce);
}

export function openBundle(umk: Bytes, userId: Bytes, box: Bytes): KeyBundle {
  const f = wire.decode(aeadOpen(umk, box, bundleAd(userId)));
  const b = (name: string, size: number) => {
    const v = f[name];
    if (!(v instanceof Uint8Array) || v.length !== size) throw new FormatError(`key bundle: bad ${name}`);
    return v;
  };
  if (f.v !== 1) throw new FormatError("key bundle: unknown version");
  return { identitySeed: b("identity_seed", 32), exchangeSk: b("exchange_sk", 32), notifySk: b("notify_sk", 32), recoveryCode: b("recovery_code", 20) };
}

// --- boxes under a workspace key: epoch (4 bytes) ‖ nonce ‖ ciphertext --------------------------------------

function epochBox(key: Bytes, epoch: number, message: Bytes, ad: Bytes, nonce?: Bytes): Bytes {
  return wire.concat(wire.u32be(epoch), aeadBox(key, message, ad, nonce));
}

function openEpochBox(keys: Map<number, Bytes>, box: Bytes, ad: Bytes): Bytes {
  if (box.length < 4 + 24 + 16) throw new FormatError("box too short");
  const epoch = new DataView(box.buffer, box.byteOffset, 4).getUint32(0);
  const key = keys.get(epoch);
  if (!key) throw new FormatError(`no key for epoch ${epoch}`);
  return aeadOpen(key, box.subarray(4), ad);
}

const roleAd = (ws: Bytes, roleId: Bytes) => wire.concat(te.encode("ironbank/role-name/v1"), ws, roleId);
export const roleNameBox = (key: Bytes, epoch: number, ws: Bytes, roleId: Bytes, name: string, nonce?: Bytes) =>
  epochBox(key, epoch, te.encode(name), roleAd(ws, roleId), nonce);
export function openRoleNameBox(keys: Map<number, Bytes>, ws: Bytes, roleId: Bytes, box: Bytes): string {
  try {
    return td.decode(openEpochBox(keys, box, roleAd(ws, roleId)));
  } catch (e) {
    throw e instanceof FormatError ? e : new FormatError("role name isn't text");
  }
}

// --- ids --------------------------------------------------------------------------------------------------

export function uuidText(b: Bytes): string {
  const h = wire.hex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function uuidBytes(s: string): Bytes {
  const h = s.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(h)) throw new FormatError("not a UUID");
  return wire.fromHex(h);
}

// Random (version 4) ids for users, devices, workspaces, entities, invites and roles.
export const newId = (): Bytes => uuidBytes(crypto.randomUUID());

// Time-ordered (version 7) ids for change_id, as the envelope asks.
export function newChangeId(now = Date.now()): Bytes {
  const b = random(16);
  new DataView(b.buffer).setUint32(0, Math.floor(now / 2 ** 16));
  new DataView(b.buffer).setUint16(4, now % 2 ** 16);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  return b;
}

// --- links: the secret travels after #, which browsers never send to the server ----------------------------

type InviteLink = { workspaceId: Bytes; inviteId: Bytes; secret: Bytes; createHash: Bytes };

export const inviteLink = (origin: string, l: InviteLink) =>
  `${origin}/join/${uuidText(l.workspaceId)}/${uuidText(l.inviteId)}#${wire.b64e(l.secret)}.${wire.b64e(l.createHash)}`;

export function parseInviteLink(link: string): InviteLink {
  const m = /\/join\/([0-9a-f-]{36})\/([0-9a-f-]{36})#([\w-]+)\.([\w-]+)$/i.exec(link.trim());
  if (!m) throw new FormatError("that isn't an invite link");
  const l = { workspaceId: uuidBytes(m[1]), inviteId: uuidBytes(m[2]), secret: wire.b64d(m[3]), createHash: wire.b64d(m[4]) };
  if (l.secret.length !== 16 || l.createHash.length !== 32) throw new FormatError("that invite link is damaged");
  return l;
}

type PairingLink = { secret: Bytes; exchangePk: Bytes };

export const pairingLink = (origin: string, p: PairingLink) => `${origin}/pair#${wire.b64e(p.secret)}.${wire.b64e(p.exchangePk)}`;

export function parsePairingLink(link: string): PairingLink {
  const m = /\/pair#([\w-]+)\.([\w-]+)$/.exec(link.trim());
  if (!m) throw new FormatError("that isn't a device approval code");
  const p = { secret: wire.b64d(m[1]), exchangePk: wire.b64d(m[2]) };
  if (p.secret.length !== 15 || p.exchangePk.length !== 32) throw new FormatError("that approval code is damaged");
  return p;
}

// The pairing secret typed by hand: 24 Crockford base32 characters in groups of 4.
export const pairingCode = (secret: Bytes) => wire.crockfordText(secret);
export const pairingCodeSecret = (code: string) => wire.crockfordBytes(code, 15);
