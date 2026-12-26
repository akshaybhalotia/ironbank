// The tests of src/formats.ts against client_formats in
// spec/vectors/wire-v1.json. Python generated these test vectors apart from
// the client.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import * as w from '../src/wire.ts';
import * as f from '../src/formats.ts';

const V = JSON.parse(
  readFileSync(
    new URL('../../spec/vectors/wire-v1.json', import.meta.url),
    'utf8'
  )
).client_formats;
await w.ready;
const {fromHex, hex} = w;

test('the master key, locked by the password key and the recovery key', () => {
  for (const kind of ['password', 'recovery'] as const) {
    const v = V[`umk_by_${kind}`];
    const box = f.lockUmk(
      kind,
      fromHex(v.key),
      fromHex(v.user_id),
      fromHex(v.umk),
      fromHex(v.nonce)
    );
    assert.equal(hex(box), v.box);
    assert.equal(
      hex(f.unlockUmk(kind, fromHex(v.key), fromHex(v.user_id), box)),
      v.umk
    );
    assert.throws(
      () => f.unlockUmk(kind, fromHex(v.key), new Uint8Array(16), box),
      f.FormatError,
      'bound to the user id'
    );
  }
  const p = V.umk_by_password;
  assert.throws(
    () =>
      f.unlockUmk(
        'recovery',
        fromHex(p.key),
        fromHex(p.user_id),
        fromHex(p.box)
      ),
    f.FormatError,
    'bound to its purpose'
  );
});

test('the key bundle', () => {
  const v = V.key_bundle;
  const bundle = {
    identitySeed: fromHex(v.fields.identity_seed),
    exchangeSk: fromHex(v.fields.exchange_sk),
    notifySk: fromHex(v.fields.notify_sk),
    recoveryCode: fromHex(v.fields.recovery_code),
  };
  const box = f.sealBundle(
    fromHex(v.umk),
    fromHex(v.user_id),
    bundle,
    fromHex(v.nonce)
  );
  assert.equal(hex(box), v.box);
  assert.deepEqual(
    f.openBundle(fromHex(v.umk), fromHex(v.user_id), box),
    bundle
  );
});

test('role name box', () => {
  const r = V.role_name_box;
  const keys = new Map([[r.epoch, fromHex(r.workspace_key)]]);
  const rbox = f.roleNameBox(
    fromHex(r.workspace_key),
    r.epoch,
    fromHex(r.workspace_id),
    fromHex(r.role_id),
    r.name,
    fromHex(r.nonce)
  );
  assert.equal(hex(rbox), r.box);
  assert.equal(
    f.openRoleNameBox(keys, fromHex(r.workspace_id), fromHex(r.role_id), rbox),
    r.name
  );
});

test('invite and pairing links, and the typed pairing code', () => {
  const i = V.invite_link;
  const link = {
    workspaceId: f.uuidBytes(i.workspace_id),
    inviteId: f.uuidBytes(i.invite_id),
    secret: fromHex(i.secret),
    createHash: fromHex(i.create_hash),
  };
  const text = f.inviteLink('https://money.example', link);
  assert.equal(text, `https://money.example${i.path}#${i.fragment}`);
  assert.deepEqual(f.parseInviteLink(text), link);

  const p = V.pairing_link;
  const pair = {secret: fromHex(p.secret), exchangePk: fromHex(p.exchange_pk)};
  assert.equal(
    f.pairingLink('https://money.example', pair),
    `https://money.example${p.path}#${p.fragment}`
  );
  assert.deepEqual(
    f.parsePairingLink(`https://money.example${p.path}#${p.fragment}`),
    pair
  );
  assert.equal(f.pairingCode(pair.secret), p.code);
  assert.equal(
    hex(f.pairingCodeSecret(p.code.toLowerCase().replace(/-/g, ' '))),
    p.secret
  );
});

test('ids', () => {
  const id = f.newId();
  assert.equal(f.uuidText(id)[14], '4');
  assert.deepEqual(f.uuidBytes(f.uuidText(id)), id);
  const c = f.newChangeId(1796000000000);
  assert.equal(f.uuidText(c).slice(0, 13), '01a229f1-2800');
  assert.equal(f.uuidText(c)[14], '7');
});

test("a copy's id: fixed for the same household entry, since and UMK; another of any is another id", () => {
  const [umk, home, entry] = [
    new Uint8Array(32).fill(7),
    new Uint8Array(16).fill(1),
    new Uint8Array(16).fill(2),
  ];
  assert.equal(
    w.hex(f.copyId(umk, home, entry, 5)),
    '692f3b5fdc86a82a9eb6b9d902b073c9'
  ); // Pinned: each device must derive it the same.
  assert.equal(
    w.hex(f.copyId(umk, home, entry, 6)),
    '83a967a1a7f7a3d5f73e7553d196dd61'
  );
  assert.equal(
    w.hex(f.copyId(new Uint8Array(32).fill(8), home, entry, 5)),
    '72614574c54283a1dba4120aa1462e06'
  );
});

// These IDs are pinned (review C.1.7). If a device derives a different ID, it
// writes a second "Households" group. Then its Home head and its shares are
// refused.
test("your Home head's, the Households group's and a share's ids: derived alike on every device (protocol.md, D3)", () => {
  const [umk, home] = [new Uint8Array(32).fill(7), new Uint8Array(16).fill(1)];
  assert.equal(
    w.hex(f.homeId(umk, home, 'head INR')),
    '3eac245abb7829fcaab5cae944347656'
  );
  assert.equal(
    w.hex(f.homeId(umk, new Uint8Array(16), 'group households')),
    '060fe758e851dc127c5d6dc72161fd9f'
  );
  assert.equal(
    w.hex(f.homeId(umk, home, 'share 2026-12-01 INR')),
    '8156ce4ec8f0ac4733b546d4a14cca37'
  );
  assert.notEqual(
    w.hex(f.homeId(new Uint8Array(32).fill(8), home, 'head INR')),
    '3eac245abb7829fcaab5cae944347656'
  );
});
test("a sealed alert: what happened, no text; opened and checked by its recipient; another sender, recipient, signature or an old one isn't taken (review A.7)", () => {
  const {sodium} = w;
  const [sender, other] = [
    sodium.crypto_sign_keypair(),
    sodium.crypto_sign_keypair(),
  ];
  const notifySk = f.random(32);
  const notifyPk = sodium.crypto_scalarmult_base(notifySk);
  const [from, to] = [f.random(16), f.random(16)];
  const what = {
    workspace: f.random(16),
    type: 'spend',
    action: 'create',
    entity: f.random(16),
  };
  const at = 1766000000000;
  const sealed = f.sealAlert(what, from, to, at, sender.privateKey, notifyPk);
  /**
   * Make a look-up of identity keys that knows only one key.
   *
   * @param pk - The public key to give.
   * @returns A function that gives `pk` for the sender in the workspace of
   *   the notification, and null for all other users and workspaces.
   */
  const keys = (pk: Uint8Array) => (u: Uint8Array, ws: Uint8Array) =>
    w.equal(u, from) && w.equal(ws, what.workspace) ? pk : null;
  /**
   * Open and check a sealed notification.
   *
   * @param box - The sealed notification.
   * @param k - The look-up of identity keys.
   * @param me - The user who opens it.
   * @param sk - The private key that opens it.
   * @param now - The time of the check, in milliseconds.
   * @returns The notification, its sender and its time, or null if the check
   *   fails.
   */
  const open = (
    box: Uint8Array,
    k = keys(sender.publicKey),
    me = to,
    sk = notifySk,
    now = at + 60_000
  ) => f.openAlert(box, sk, me, k, now);
  assert.deepEqual(open(sealed), {...what, from, at});
  assert.equal(
    open(sealed, keys(other.publicKey)),
    null,
    "not its sender's key"
  );
  assert.equal(
    open(sealed, () => null),
    null,
    'not a member of the workspace it names'
  );
  assert.equal(
    open(sealed, undefined, f.random(16)),
    null,
    'sealed for someone else'
  );
  assert.equal(
    open(f.sealAlert(what, from, to, at, other.privateKey, notifyPk)),
    null,
    'signed by another'
  );
  assert.equal(
    open(sealed, undefined, to, f.random(32)),
    null,
    'not your notification key'
  );
  assert.equal(
    open(sealed, undefined, to, notifySk, at + f.ALERT_MAX_AGE + 1),
    null,
    'more than two days old: a replay'
  );
  assert.equal(
    f.openAlert(
      f.sealAlert(
        {...what, type: 'transfer'},
        from,
        to,
        at,
        sender.privateKey,
        notifyPk
      ),
      notifySk,
      to,
      keys(sender.publicKey),
      at
    )?.type,
    'transfer'
  );
});

test("the derived record IDs are BLAKE2b with a 16-byte digest, pinned against Python's hashlib (review A.8)", () => {
  const rule = Uint8Array.from({length: 16}, (slot, i) => i);
  assert.equal(
    w.hex(f.occurrenceId(rule, '2026-12-01', 'entry')),
    '2ae1699c51e625e700e9514f3dd416c8'
  );
  assert.equal(
    w.hex(f.occurrenceId(rule, '2026-12-01', 'due')),
    'e6709ec40ccbec26df470ab74ad3ef6c'
  );
  assert.equal(
    w.hex(f.statementId(new Uint8Array(16).fill(7), '2026-12-15')),
    'a2118b716ef82041556722f3344d02e6'
  );
  assert.equal(
    w.hex(
      f.draftHeadId(new Uint8Array(16).fill(9), new Uint8Array(16).fill(3))
    ),
    '3c4d6a268ef5ed2a91ca3810e10b04c8'
  );
});

test('what a device signs at sign-in, byte for byte as the server builds it (review A.13)', () => {
  const input = w.signinDeviceSigningInput(
    new Uint8Array(32).fill(1),
    new Uint8Array(16).fill(2),
    'first-user'
  );
  assert.equal(
    w.hex(input),
    '74616c6c79626f756e642f7369676e696e2d6465766963652f763101010101010101010101010101010101010101010101010101010101010101010202020202020202020202020202020266697273742d75736572'
  );
});
