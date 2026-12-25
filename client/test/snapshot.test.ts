// The tests of how snapshots are sealed and checked (protocol.md, Snapshots,
// and step 7, 5a), without a server.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import * as wire from '../src/wire.ts';
import * as rules from '../src/rules.ts';
import * as snap from '../src/snapshot.ts';

await wire.ready;
const {sodium} = wire;

const ws = sodium.randombytes_buf(16);
const key = sodium.crypto_secretstream_xchacha20poly1305_keygen();
const file = sodium.randombytes_buf(snap.PIECE * 2 + 100); // Three pieces.
/**
 * Check that a function throws `NotUsed` with a message that matches.
 *
 * @param fn - The function.
 * @param why - The pattern of the message.
 * @returns undefined.
 * @throws AssertionError if the function does not throw that error.
 */
const refused = (fn: () => unknown, why: RegExp) =>
  assert.throws(
    fn,
    (e: unknown) => e instanceof snap.NotUsed && why.test(e.message)
  );

test('a sealed file opens to the same bytes, at any size', () => {
  for (const n of [1, snap.PIECE, snap.PIECE + 1, file.length]) {
    const f = file.subarray(0, n);
    assert.deepEqual(
      snap.open(snap.seal(f, key, ws, 600, 0), key, ws, 600, 0),
      f
    );
  }
});

test('a changed piece, a cut, an addition, or other details refuse to open', () => {
  const sealed = snap.seal(file, key, ws, 600, 0);
  const changed = sealed.slice();
  changed[24 + snap.PIECE + 40] ^= 1;
  refused(() => snap.open(changed, key, ws, 600, 0), /changed/);
  refused(
    () =>
      snap.open(
        sealed.subarray(0, 24 + (snap.PIECE + 17) * 2),
        key,
        ws,
        600,
        0
      ),
    /stops before its end/
  );
  const extra = snap.seal(file.subarray(0, 10), key, ws, 600, 0);
  refused(
    () => snap.open(wire.concat(extra, extra.subarray(24)), key, ws, 600, 0),
    /changed|after its end/
  );
  // The first piece names its seq.
  refused(() => snap.open(sealed, key, ws, 601, 0), /changed/);
  refused(
    () => snap.open(sealed, key, sodium.randombytes_buf(16), 600, 0),
    /changed/
  );
});

/**
 * Make a state with one device, whose member has the role that the test
 * chooses.
 *
 * @param role - The role of the member.
 * @param revoked - True if the device is revoked.
 * @returns The state, the signing keys, the ID of the device and the ID of the
 *   user.
 */
function stateWith(role: string, revoked = false) {
  const signer = sodium.crypto_sign_keypair();
  const user = wire.hex(sodium.randombytes_buf(16));
  const device = sodium.randombytes_buf(16);
  const s = rules.emptyState();
  s.members.set(user, {
    role,
    identityPk: new Uint8Array(32),
    exchangePk: new Uint8Array(32),
    active: true,
  });
  s.devices.set(wire.hex(device), {
    userId: user,
    signPk: signer.publicKey,
    exchangePk: new Uint8Array(32),
    notifyPk: new Uint8Array(32),
    name: 'Phone',
    revoked,
  });
  s.keyCommitments.set(0, wire.keyCommitment(ws, 0, key));
  return {s, signer, device, user};
}

/**
 * Make the record of the latest snapshot, as the server lists it.
 *
 * @param sealed - The sealed file.
 * @param device - The ID of the device that made the snapshot.
 * @param signSk - The private signing key of the device.
 * @param seq - The seq of the snapshot.
 * @returns The record.
 */
function latestFor(
  sealed: Uint8Array,
  device: Uint8Array,
  signSk: Uint8Array,
  seq = 600
): snap.Latest {
  const id = wire.hex(device);
  const uuid = `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
  return {
    seq,
    epoch: 0,
    device_id: uuid,
    size: sealed.length,
    hash: wire.b64e(wire.blake2b(sealed)),
    signature: wire.b64e(snap.signature(sealed, signSk, ws, seq, 0)),
  };
}

test('the maker must be a current device of a member who could write, at its seq', () => {
  const sealed = snap.seal(file, key, ws, 600, 0);
  const ok = stateWith('spender');
  assert.equal(
    snap.checkMaker(
      latestFor(sealed, ok.device, ok.signer.privateKey),
      ok.s,
      ok.s
    ).name,
    'Phone'
  );
  const viewer = stateWith('viewer');
  refused(
    () =>
      snap.checkMaker(
        latestFor(sealed, viewer.device, viewer.signer.privateKey),
        viewer.s,
        viewer.s
      ),
    /could not write/
  );
  const stale = stateWith('earner', true);
  refused(
    () =>
      snap.checkMaker(
        latestFor(sealed, stale.device, stale.signer.privateKey),
        stale.s,
        stale.s
      ),
    /current device/
  );
  const gone = stateWith('earner');
  gone.s.members.get(gone.user)!.active = false;
  refused(
    () =>
      snap.checkMaker(
        latestFor(sealed, gone.device, gone.signer.privateKey),
        gone.s,
        gone.s
      ),
    /member/
  );
  const unknown = {
    ...latestFor(sealed, ok.device, ok.signer.privateKey),
    epoch: 3,
  };
  refused(
    () => snap.checkMaker(unknown, ok.s, ok.s),
    /key that the log does not have/
  );
});

test("the signature is checked over the file as it came, not the server's word for its hash", () => {
  const sealed = snap.seal(file, key, ws, 600, 0);
  const {device, signer} = stateWith('earner');
  const latest = latestFor(sealed, device, signer.privateKey);
  snap.checkSigned(sealed, latest, ws, signer.publicKey);
  refused(
    () =>
      snap.checkSigned(
        sealed,
        latest,
        ws,
        sodium.crypto_sign_keypair().publicKey
      ),
    /signature/
  ); // The wrong signer.
  const tampered = sealed.slice();
  tampered[100] ^= 1;
  refused(
    () => snap.checkSigned(tampered, latest, ws, signer.publicKey),
    /is not the one/
  );
  refused(
    () =>
      snap.checkSigned(
        tampered,
        {...latest, hash: wire.b64e(wire.blake2b(tampered))},
        ws,
        signer.publicKey
      ),
    /signature/
  );
});

test("the file's seq, control entries and keys must be the log's", () => {
  const control = [1, 2, 700].map(seq => ({
    seq,
    body: sodium.randombytes_buf(40),
    signature: sodium.randombytes_buf(64),
  }));
  const {s} = stateWith('earner');
  const read = {
    ok: true,
    appliedSeq: 600,
    control: control.slice(0, 2),
    keys: [{epoch: 0, key}],
  };
  snap.checkFile(read, 600, control, ws, s);
  refused(
    () => snap.checkFile({...read, ok: false}, 600, control, ws, s),
    /damaged/
  );
  refused(
    () => snap.checkFile({...read, appliedSeq: 599}, 600, control, ws, s),
    /up to 599/
  );
  refused(
    () =>
      snap.checkFile(
        {...read, control: control.slice(0, 1)},
        600,
        control,
        ws,
        s
      ),
    /control entries/
  );
  refused(
    () =>
      snap.checkFile(
        {
          ...read,
          control: [
            control[0],
            {...control[1], body: sodium.randombytes_buf(40)},
          ],
        },
        600,
        control,
        ws,
        s
      ),
    /control entries/
  );
  refused(
    () =>
      snap.checkFile(
        {...read, keys: [{epoch: 0, key: sodium.randombytes_buf(32)}]},
        600,
        control,
        ws,
        s
      ),
    /epoch 0/
  );
});
