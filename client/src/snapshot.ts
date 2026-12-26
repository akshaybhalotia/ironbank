// The snapshots (protocol.md, Snapshots). A snapshot is the file of a
// workspace. The device that made it seals and signs it. Before a device starts
// from a snapshot, it compares it with the signed control entries (step 7,
// 5a).

import * as rules from './rules.ts';
import * as wire from './wire.ts';
import {sodium} from './wire.ts';

type Bytes = Uint8Array;

export const PIECE = 64 * 1024;
export const MAX_BYTES = 200 * 1024 * 1024; // the limit of the server
// The number of changes that a snapshot must save before a device uses it or
// makes it (4a).
export const SAVES_AT_LEAST = 500;
// Each device uploads a snapshot one time a week (1c, 12b).
export const EVERY_MS = 7 * 86_400_000;

const FILE_LABEL = new TextEncoder().encode('tallybound/snapshot-file/v1');
/**
 * Make the associated data for the first piece of a snapshot.
 *
 * @param wsId - The ID of the workspace.
 * @param seq - The seq of the snapshot.
 * @param epoch - The epoch of the key.
 * @returns The bytes of the associated data.
 */
const fileAd = (wsId: Bytes, seq: number, epoch: number) =>
  wire.concat(FILE_LABEL, wsId, wire.u64be(seq), wire.u32be(epoch));

// What the server tells about the latest snapshot.
export type Latest = {
  seq: number;
  epoch: number;
  device_id: string;
  size: number;
  hash: string;
  signature: string;
  made_at?: number;
};

/**
 * The cause that a device did not use a snapshot.
 *
 * A `quiet` cause is not a fault. The device replays the log and shows no
 * message.
 */
export class NotUsed extends Error {
  quiet: boolean;
  /**
   * Make the error.
   *
   * @param message - The cause, in words.
   * @param quiet - True if the cause is not a fault.
   */
  constructor(message: string, quiet = false) {
    super(message);
    this.quiet = quiet;
  }
}

/**
 * Seal the file of a snapshot.
 *
 * The result is the 24-byte header, then the file in 64 KiB pieces. The last
 * piece has the final tag. The associated data of the first piece names the
 * snapshot.
 *
 * @param file - The file.
 * @param key - The workspace key.
 * @param wsId - The ID of the workspace.
 * @param seq - The seq of the snapshot.
 * @param epoch - The epoch of the key.
 * @returns The sealed file.
 */
export function seal(
  file: Bytes,
  key: Bytes,
  wsId: Bytes,
  seq: number,
  epoch: number
): Bytes {
  const {state, header} =
    sodium.crypto_secretstream_xchacha20poly1305_init_push(key);
  const out: Bytes[] = [header];
  const T = sodium.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE;
  const F = sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL;
  for (let at = 0; at < file.length || at === 0; at += PIECE) {
    const last = at + PIECE >= file.length;
    out.push(
      sodium.crypto_secretstream_xchacha20poly1305_push(
        state,
        file.subarray(at, at + PIECE),
        at === 0 ? fileAd(wsId, seq, epoch) : null,
        last ? F : T
      )
    );
  }
  return wire.concat(...out);
}

/**
 * Open a sealed snapshot.
 *
 * @param sealed - The sealed file.
 * @param key - The workspace key.
 * @param wsId - The ID of the workspace.
 * @param seq - The seq of the snapshot.
 * @param epoch - The epoch of the key.
 * @returns The file.
 * @throws NotUsed if the file is too short, if a piece changed, or if the file
 *   continues after its end.
 */
export function open(
  sealed: Bytes,
  key: Bytes,
  wsId: Bytes,
  seq: number,
  epoch: number
): Bytes {
  const H = sodium.crypto_secretstream_xchacha20poly1305_HEADERBYTES;
  const piece = PIECE + sodium.crypto_secretstream_xchacha20poly1305_ABYTES;
  if (sealed.length <= H) throw new NotUsed('the file stops before its end');
  const state = sodium.crypto_secretstream_xchacha20poly1305_init_pull(
    sealed.subarray(0, H),
    key
  );
  const out: Bytes[] = [];
  for (let at = H; at < sealed.length; at += piece) {
    const r = sodium.crypto_secretstream_xchacha20poly1305_pull(
      state,
      sealed.subarray(at, at + piece),
      at === H ? fileAd(wsId, seq, epoch) : null
    );
    if (!r) throw new NotUsed('a piece of the file was changed');
    const final =
      r.tag === sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL;
    if (final !== at + piece >= sealed.length)
      throw new NotUsed(
        final
          ? 'the file continues after its end'
          : 'the file stops before its end'
      );
    out.push(r.message);
  }
  return wire.concat(...out);
}

/**
 * Sign a sealed snapshot.
 *
 * @param sealed - The sealed file.
 * @param signSk - The private signing key of the device.
 * @param wsId - The ID of the workspace.
 * @param seq - The seq of the snapshot.
 * @param epoch - The epoch of the key.
 * @returns The signature.
 */
export const signature = (
  sealed: Bytes,
  signSk: Bytes,
  wsId: Bytes,
  seq: number,
  epoch: number
): Bytes =>
  sodium.crypto_sign_detached(
    wire.snapshotSigningInput(wsId, seq, epoch, wire.blake2b(sealed)),
    signSk
  );

/**
 * Apply only the control entries, with the same checks as when the device
 * applies the log.
 *
 * @param entries - The control entries, in the order of their seq.
 * @param wsId - The ID of the workspace.
 * @param createHash - The hash of the entry that made the workspace, or null.
 * @param seq - The seq of the snapshot.
 * @returns The state as it was at `seq`, and the state now.
 * @throws NotUsed if a control entry is not valid, or if the entries are for a
 *   different workspace. Other errors from the rules also go to the caller.
 */
export function controlStates(
  entries: Array<{seq: number; body: Bytes; signature: Bytes}>,
  wsId: Bytes,
  createHash: Bytes | null,
  seq: number
): {at: rules.State; now: rules.State} {
  let state = rules.emptyState();
  let at: rules.State | null = null;
  for (const e of entries) {
    if (e.seq > seq && !at) at = state;
    try {
      state = rules.applyControl(state, e.body, e.signature, e.seq);
    } catch (err) {
      if (err instanceof rules.Invalid)
        throw new NotUsed(`control entry ${e.seq} is invalid (${err.code})`);
      throw err;
    }
    if (
      e === entries[0] &&
      (!wire.equal(state.workspaceId, wsId) ||
        (createHash && !wire.equal(state.createHash!, createHash)))
    )
      throw new NotUsed('the control entries belong to another workspace');
  }
  return {at: at ?? state, now: state};
}

export type Maker = {signPk: Bytes; userId: string; name: string};

/**
 * Check the device that made a snapshot, before the download (5a).
 *
 * The device must be current at the seq of the snapshot, and its member must
 * have write access then.
 *
 * @param latest - What the server tells about the snapshot.
 * @param at - The state at the seq of the snapshot.
 * @param now - The state now.
 * @returns The public signing key, the user ID and the name of the device.
 * @throws NotUsed if the device, the member or the key is not correct.
 */
export function checkMaker(
  latest: Latest,
  at: rules.State,
  now: rules.State
): Maker {
  const device = latest.device_id.replaceAll('-', '').toLowerCase();
  const cert = at.devices.get(device);
  if (!cert || cert.revoked)
    throw new NotUsed('the device that made it was not a current device then');
  if (!rules.isMember(at, cert.userId))
    throw new NotUsed('the member whose device made it was not a member then');
  if (!rules.writes(at, cert.userId))
    throw new NotUsed('the member whose device made it could not write then');
  if (!now.keyCommitments.has(latest.epoch))
    throw new NotUsed('it names a key that the log does not have');
  return {signPk: cert.signPk, userId: cert.userId, name: cert.name};
}

/**
 * Check the signature of a snapshot, after the download.
 *
 * The check uses the file as it came, not the hash that the server gives.
 *
 * @param sealed - The sealed file.
 * @param latest - What the server tells about the snapshot.
 * @param wsId - The ID of the workspace.
 * @param signPk - The public signing key of the device that made it.
 * @throws NotUsed if the hash or the signature does not agree.
 * @throws WireError if the hash or the signature is not base64url.
 */
export function checkSigned(
  sealed: Bytes,
  latest: Latest,
  wsId: Bytes,
  signPk: Bytes
): void {
  const hash = wire.blake2b(sealed);
  if (!wire.equal(hash, wire.b64d(latest.hash)))
    throw new NotUsed('the file is not the one the server describes');
  if (
    !wire.verify(
      signPk,
      wire.snapshotSigningInput(wsId, latest.seq, latest.epoch, hash),
      wire.b64d(latest.signature)
    )
  )
    throw new NotUsed('its signature does not match');
}

/**
 * Check the opened file of a snapshot.
 *
 * The app does not read a file from a newer version of the app. The file must
 * be at its seq. It must have the same control entries that the log has until
 * that seq. Its keys must agree with the commitments that those entries sign.
 *
 * @param read - What the device read from the file.
 * @param seq - The seq of the snapshot.
 * @param control - The control entries of the log.
 * @param wsId - The ID of the workspace.
 * @param now - The state now.
 * @throws NotUsed if the file is damaged or does not agree with the log.
 */
export function checkFile(
  read: {
    appliedSeq: number;
    control: Array<{seq: number; body: Bytes; signature: Bytes}>;
    keys: Array<{epoch: number; key: Bytes}>;
    ok: boolean;
  },
  seq: number,
  control: Array<{seq: number; body: Bytes; signature: Bytes}>,
  wsId: Bytes,
  now: rules.State
): void {
  if (!read.ok) throw new NotUsed('the file inside is damaged');
  if (read.appliedSeq !== seq)
    throw new NotUsed(`it holds the log up to ${read.appliedSeq}, not ${seq}`);
  const want = control.filter(e => e.seq <= seq);
  const same =
    read.control.length === want.length &&
    read.control.every(
      (r, i) =>
        r.seq === want[i].seq &&
        wire.equal(r.body, want[i].body) &&
        wire.equal(r.signature, want[i].signature)
    );
  if (!same) throw new NotUsed("its control entries are not the log's");
  for (const k of read.keys) {
    const c = now.keyCommitments.get(k.epoch);
    if (!c || !wire.equal(wire.keyCommitment(wsId, k.epoch, k.key), c))
      throw new NotUsed(`its key for epoch ${k.epoch} does not match the log`);
  }
}
