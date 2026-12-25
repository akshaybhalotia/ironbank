// The tests of the cryptography of the app lock, in Node. The tests examine the
// hash of the PIN, and the answer of a passkey with a face or a fingerprint.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {assertionOk, b64, derToRaw, pinHash, unb64} from '../src/ui/pin.ts';

test("the PIN's hash: the same PIN and salt give the same hash, another salt another", async () => {
  const salt = new Uint8Array(16).fill(7);
  assert.equal(await pinHash('123456', salt), await pinHash('123456', salt));
  assert.notEqual(await pinHash('123456', salt), await pinHash('123457', salt));
  assert.notEqual(
    await pinHash('123456', salt),
    await pinHash('123456', new Uint8Array(16).fill(8))
  );
});

/**
 * Write one half of a signature as a DER INTEGER.
 *
 * @param n - The half, big-endian.
 * @returns The bytes of the INTEGER.
 */
function int(n: Uint8Array): number[] {
  let i = 0;
  while (i < n.length - 1 && n[i] === 0) i++;
  const v = n.slice(i);
  return v[0] & 0x80 ? [0x02, v.length + 1, 0, ...v] : [0x02, v.length, ...v];
}

/**
 * Change the raw r‖s signature that WebCrypto makes into DER, as WebAuthn
 * sends it.
 *
 * Each half is an INTEGER, with a 0 byte at the start when its top bit is set.
 *
 * @param raw - The raw signature: r and then s, 32 bytes each.
 * @returns The signature as DER.
 */
function rawToDer(raw: Uint8Array): Uint8Array<ArrayBuffer> {
  const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}

test('DER signatures convert to raw r‖s', () => {
  const raw = new Uint8Array(64).map((byte, i) =>
    i === 0 || i === 32 ? 0x80 + i : i + 1
  );
  assert.deepEqual(derToRaw(rawToDer(raw)), raw);
  const short = new Uint8Array(64).map((byte, i) => (i < 2 ? 0 : i));
  assert.deepEqual(
    derToRaw(rawToDer(short)),
    short,
    'a short r keeps its leading zeros'
  );
});

test("a face-or-fingerprint passkey's answer: good, or refused for each way it can be wrong", async () => {
  const keys = await crypto.subtle.generateKey(
    {name: 'ECDSA', namedCurve: 'P-256'},
    true,
    ['sign', 'verify']
  );
  const publicKey = b64(await crypto.subtle.exportKey('spki', keys.publicKey));
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  /**
   * Make the answer of the passkey to a challenge, signed with the test key.
   *
   * @param o - The parts to change: the type, the challenge or the flags.
   * @returns The client data, the authenticator data and the signature, as
   *   WebAuthn gives them.
   */
  const answer = async (
    o: {type?: string; challenge?: Uint8Array; flags?: number} = {}
  ) => {
    const sent = b64(o.challenge ?? challenge)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const clientDataJSON = new TextEncoder().encode(
      JSON.stringify({
        type: o.type ?? 'webauthn.get',
        challenge: sent,
        origin: 'https://money.example',
      })
    );
    const authenticatorData = new Uint8Array(37);
    // The user is present and verified.
    authenticatorData[32] = o.flags ?? 0x05;
    const hash = new Uint8Array(
      await crypto.subtle.digest('SHA-256', clientDataJSON)
    );
    const raw = new Uint8Array(
      await crypto.subtle.sign(
        {name: 'ECDSA', hash: 'SHA-256'},
        keys.privateKey,
        new Uint8Array([...authenticatorData, ...hash])
      )
    );
    return {
      clientDataJSON: clientDataJSON.buffer,
      authenticatorData: authenticatorData.buffer,
      signature: rawToDer(raw).buffer,
    };
  };
  assert.equal(await assertionOk(await answer(), challenge, publicKey), true);
  assert.equal(
    await assertionOk(
      await answer({challenge: new Uint8Array(32)}),
      challenge,
      publicKey
    ),
    false,
    'another challenge'
  );
  assert.equal(
    await assertionOk(await answer({flags: 0x01}), challenge, publicKey),
    false,
    'present but not verified'
  );
  assert.equal(
    await assertionOk(
      await answer({type: 'webauthn.create'}),
      challenge,
      publicKey
    ),
    false,
    'not a get'
  );
  const tampered = await answer();
  new Uint8Array(tampered.authenticatorData)[0] ^= 1;
  assert.equal(
    await assertionOk(tampered, challenge, publicKey),
    false,
    'signed data changed'
  );
  assert.deepEqual(unb64(b64(challenge)), challenge);
});
