// Snapshots (protocol.md, Snapshots): a workspace's file, sealed and signed by the device that made it, and checked
// against the signed control entries before a device starts from it (step 7, 5a).

import * as rules from './rules.ts';
import * as wire from './wire.ts';
import {sodium} from './wire.ts';

type Bytes = Uint8Array;

export const PIECE = 64 * 1024;
export const MAX_BYTES = 200 * 1024 * 1024; // the server's limit
export const SAVES_AT_LEAST = 500; // changes a snapshot must save to be used, or made (4a)
export const EVERY_MS = 7 * 86_400_000; // each device's, once a week (1c, 12b)

const FILE_LABEL = new TextEncoder().encode('ironbank/snapshot-file/v1');
const fileAd = (wsId: Bytes, seq: number, epoch: number) =>
  wire.concat(FILE_LABEL, wsId, wire.u64be(seq), wire.u32be(epoch));

// What the server says about the latest one.
export type Latest = {
  seq: number;
  epoch: number;
  device_id: string;
  size: number;
  hash: string;
  signature: string;
  made_at?: number;
};

// Why a snapshot wasn't used. `quiet` ones aren't faults: the device replays the log without a word.
export class NotUsed extends Error {
  quiet: boolean;
  constructor(message: string, quiet = false) {
    super(message);
    this.quiet = quiet;
  }
}

// The 24-byte header, then the file in 64 KiB pieces, the last tagged final; the first piece's associated data names it.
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

export function open(
  sealed: Bytes,
  key: Bytes,
  wsId: Bytes,
  seq: number,
  epoch: number
): Bytes {
  const H = sodium.crypto_secretstream_xchacha20poly1305_HEADERBYTES;
  const piece = PIECE + sodium.crypto_secretstream_xchacha20poly1305_ABYTES;
  if (sealed.length <= H) throw new NotUsed('the file is cut short');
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
        final ? 'the file goes on after its end' : 'the file is cut short'
      );
    out.push(r.message);
  }
  return wire.concat(...out);
}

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

// The control entries alone, checked as applying the log checks them; the state as it stood at `seq`, and now.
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

// Before downloading: whose device made it, and that it was current and could write at its seq (5a).
export function checkMaker(
  latest: Latest,
  at: rules.State,
  now: rules.State
): Maker {
  const device = latest.device_id.replaceAll('-', '').toLowerCase();
  const cert = at.devices.get(device);
  if (!cert || cert.revoked)
    throw new NotUsed("the device that made it wasn't a current device then");
  if (!rules.isMember(at, cert.userId))
    throw new NotUsed("the member whose device made it wasn't a member then");
  if (!rules.writes(at, cert.userId))
    throw new NotUsed("the member whose device made it couldn't write then");
  if (!now.keyCommitments.has(latest.epoch))
    throw new NotUsed("it names a key the log doesn't have");
  return {signPk: cert.signPk, userId: cert.userId, name: cert.name};
}

// After downloading: the signature over the file as it came, not the server's word for its hash.
export function checkSigned(
  sealed: Bytes,
  latest: Latest,
  wsId: Bytes,
  signPk: Bytes
): void {
  const hash = wire.blake2b(sealed);
  if (!wire.equal(hash, wire.b64d(latest.hash)))
    throw new NotUsed("the file isn't the one the server describes");
  if (
    !wire.verify(
      signPk,
      wire.snapshotSigningInput(wsId, latest.seq, latest.epoch, hash),
      wire.b64d(latest.signature)
    )
  )
    throw new NotUsed("its signature doesn't match");
}

// The opened file (one from a newer app isn't read): at its seq, with the very control entries the log has up to there and
// keys that match the commitments they sign.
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
  if (!same) throw new NotUsed("its control entries aren't the log's");
  for (const k of read.keys) {
    const c = now.keyCommitments.get(k.epoch);
    if (!c || !wire.equal(wire.keyCommitment(wsId, k.epoch, k.key), c))
      throw new NotUsed(`its key for epoch ${k.epoch} doesn't match the log`);
  }
}
