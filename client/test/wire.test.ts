// The tests of the wire format against spec/vectors/wire-v1.json. The client
// must make exactly the same bytes as the server.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import * as w from '../src/wire.ts';
import * as readers from '../src/check.ts';

const V = JSON.parse(
  readFileSync(
    new URL('../../spec/vectors/wire-v1.json', import.meta.url),
    'utf8'
  )
);
await w.ready;
const {sodium, fromHex, hex} = w;

/**
 * Read a value from the JSON of the test vectors as a CBOR value.
 *
 * @param v - The JSON value.
 * @returns The same value, checked.
 * @throws Malformed if a value is not a boolean, a number, text, a list or an
 *   object.
 */
function jsonValue(v: unknown): w.Value {
  if (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string')
    return v;
  if (Array.isArray(v)) return v.map(jsonValue);
  return Object.fromEntries(
    Object.entries(readers.rec(v)).map(([k, x]) => [k, jsonValue(x)])
  );
}

/**
 * Read the fields of a test vector, and decode the byte fields from hex.
 *
 * @param raw - The fields, as the JSON has them.
 * @param byteFields - The keys of the byte fields.
 * @returns The fields.
 * @throws Malformed if a byte field is not text.
 */
function fields(raw: Record<string, unknown>, byteFields: string[]): w.Fields {
  return Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [
      k,
      byteFields.includes(k) ? fromHex(readers.str(v)) : jsonValue(v),
    ])
  );
}

test('password: Argon2id and the split', () => {
  const p = V.password;
  const stretched = w.stretchPassword(
    p.password,
    fromHex(p.salt),
    p.opslimit,
    p.memlimit
  );
  assert.equal(hex(stretched), p.stretched);
  const [auth, unlock] = w.splitPassword(stretched);
  assert.equal(hex(auth), p.auth_key);
  assert.equal(hex(unlock), p.password_key);
});

test('recovery code', () => {
  const r = V.recovery;
  assert.equal(hex(w.recoveryCodeBytes(r.code)), r.bytes);
  assert.equal(hex(w.recoveryCodeBytes(r.code_lowercase_no_hyphens)), r.bytes);
  assert.equal(w.recoveryCodeText(fromHex(r.bytes)), r.code);
  assert.equal(hex(w.recoveryKey(r.code)), r.recovery_key);
  assert.throws(() => w.recoveryCodeBytes('too-short'), w.WireError);
});

test('data change: envelope, encryption, signature', () => {
  const c = V.change;
  const envelope = w.encode(fields(c.envelope_fields, c.envelope_bytes_fields));
  assert.equal(hex(envelope), c.envelope);
  assert.equal(hex(w.encode(w.decode(fromHex(c.payload)))), c.payload);
  const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    fromHex(c.payload),
    envelope,
    null,
    fromHex(c.nonce),
    fromHex(c.workspace_key)
  );
  assert.equal(hex(ct), c.ciphertext);
  const input = w.changeSigningInput(envelope, fromHex(c.nonce), ct);
  assert.equal(hex(input), c.signing_input);
  const keys = sodium.crypto_sign_seed_keypair(fromHex(c.device_signing_seed));
  assert.equal(hex(keys.publicKey), c.device_signing_public);
  assert.equal(
    hex(sodium.crypto_sign_detached(input, keys.privateKey)),
    c.signature
  );
  assert.ok(w.verify(keys.publicKey, input, fromHex(c.signature)));
  assert.ok(
    !w.verify(
      keys.publicKey,
      w.concat(input, new Uint8Array([0])),
      fromHex(c.signature)
    )
  );
});

test('key commitment', () => {
  const k = V.key_commitment;
  assert.equal(
    hex(w.keyCommitment(fromHex(k.workspace_id), k.epoch, fromHex(k.key))),
    k.commitment
  );
});

test('control entry: body, hash, signature', () => {
  const c = V.control;
  const body = w.encode(fields(c.body_fields, c.body_bytes_fields));
  assert.equal(hex(body), c.body);
  assert.equal(hex(w.controlHash(body)), c.hash);
  assert.equal(hex(w.controlSigningInput(body)), c.signing_input);
  const keys = sodium.crypto_sign_seed_keypair(
    fromHex(c.identity_signing_seed)
  );
  assert.equal(
    hex(
      sodium.crypto_sign_detached(w.controlSigningInput(body), keys.privateKey)
    ),
    c.signature
  );
  assert.equal(
    hex(sodium.crypto_scalarmult_base(fromHex(c.exchange_secret))),
    c.body_fields.exchange_pk
  );
});

test('join proof and pairing MAC', () => {
  const j = V.join_proof;
  const invite = sodium.crypto_sign_seed_keypair(
    w.inviteSeed(fromHex(j.invite_secret))
  );
  assert.equal(hex(invite.publicKey), j.invite_pk);
  const input = w.joinSigningInput(
    fromHex(j.workspace_id),
    fromHex(j.invite_id),
    fromHex(j.member),
    fromHex(j.identity_pk),
    fromHex(j.exchange_pk)
  );
  assert.equal(hex(input), j.signing_input);
  assert.equal(
    hex(sodium.crypto_sign_detached(input, invite.privateKey)),
    j.proof
  );
  const p = V.pairing_mac;
  assert.equal(
    hex(w.pairingMac(fromHex(p.pairing_secret), fromHex(p.payload))),
    p.mac
  );
});

test('sealed box opens', () => {
  const s = V.sealed_box;
  const opened = sodium.crypto_box_seal_open(
    fromHex(s.sealed),
    fromHex(s.recipient_public),
    fromHex(s.recipient_secret)
  );
  assert.equal(hex(opened), s.opens_to);
});

test('decode refuses anything but canonical CBOR', () => {
  const ok = w.encode({a: 1, bb: fromHex('00')});
  assert.deepEqual(w.decode(ok), {a: 1, bb: fromHex('00')});
  const bad = {
    'keys out of order': 'a2626262016161 01'.replace(/ /g, ''),
    'non-shortest integer': 'a161611801',
    'a float': 'a16161f93c00',
    null: 'a16161f6',
    'a tag': 'a16161c11a00000000',
    'indefinite length': 'a161615f4100ff',
    'an integer past 2^53': 'a161611b0020000000000000',
    'duplicate keys': 'a26161016161 02'.replace(/ /g, ''),
    'not a map': '8101',
    'trailing bytes': 'a1616101 00'.replace(/ /g, ''),
  };
  for (const [what, h] of Object.entries(bad))
    assert.throws(() => w.decode(fromHex(h)), w.WireError, what);
  assert.throws(() => w.encode({a: 1.5}), w.WireError);
  assert.throws(() => w.encode({a: 2 ** 53}), w.WireError);
});
