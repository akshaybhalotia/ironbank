// spec/vectors/wire-v1.json → client_formats, generated independently in Python.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as w from "../src/wire.ts";
import * as f from "../src/formats.ts";

const V = JSON.parse(readFileSync(new URL("../../spec/vectors/wire-v1.json", import.meta.url), "utf8")).client_formats;
await w.ready;
const { fromHex, hex } = w;

test("the master key, locked by the password key and the recovery key", () => {
  for (const kind of ["password", "recovery"] as const) {
    const v = V[`umk_by_${kind}`];
    const box = f.lockUmk(kind, fromHex(v.key), fromHex(v.user_id), fromHex(v.umk), fromHex(v.nonce));
    assert.equal(hex(box), v.box);
    assert.equal(hex(f.unlockUmk(kind, fromHex(v.key), fromHex(v.user_id), box)), v.umk);
    assert.throws(() => f.unlockUmk(kind, fromHex(v.key), new Uint8Array(16), box), f.FormatError, "bound to the user id");
  }
  const p = V.umk_by_password;
  assert.throws(() => f.unlockUmk("recovery", fromHex(p.key), fromHex(p.user_id), fromHex(p.box)), f.FormatError, "bound to its purpose");
});

test("the key bundle", () => {
  const v = V.key_bundle;
  const bundle = {
    identitySeed: fromHex(v.fields.identity_seed),
    exchangeSk: fromHex(v.fields.exchange_sk),
    notifySk: fromHex(v.fields.notify_sk),
    recoveryCode: fromHex(v.fields.recovery_code),
  };
  const box = f.sealBundle(fromHex(v.umk), fromHex(v.user_id), bundle, fromHex(v.nonce));
  assert.equal(hex(box), v.box);
  assert.deepEqual(f.openBundle(fromHex(v.umk), fromHex(v.user_id), box), bundle);
});

test("role name box", () => {
  const r = V.role_name_box;
  const keys = new Map([[r.epoch, fromHex(r.workspace_key)]]);
  const rbox = f.roleNameBox(fromHex(r.workspace_key), r.epoch, fromHex(r.workspace_id), fromHex(r.role_id), r.name, fromHex(r.nonce));
  assert.equal(hex(rbox), r.box);
  assert.equal(f.openRoleNameBox(keys, fromHex(r.workspace_id), fromHex(r.role_id), rbox), r.name);
});

test("invite and pairing links, and the typed pairing code", () => {
  const i = V.invite_link;
  const link = { workspaceId: f.uuidBytes(i.workspace_id), inviteId: f.uuidBytes(i.invite_id), secret: fromHex(i.secret), createHash: fromHex(i.create_hash) };
  const text = f.inviteLink("https://money.example", link);
  assert.equal(text, `https://money.example${i.path}#${i.fragment}`);
  assert.deepEqual(f.parseInviteLink(text), link);

  const p = V.pairing_link;
  const pair = { secret: fromHex(p.secret), exchangePk: fromHex(p.exchange_pk) };
  assert.equal(f.pairingLink("https://money.example", pair), `https://money.example${p.path}#${p.fragment}`);
  assert.deepEqual(f.parsePairingLink(`https://money.example${p.path}#${p.fragment}`), pair);
  assert.equal(f.pairingCode(pair.secret), p.code);
  assert.equal(hex(f.pairingCodeSecret(p.code.toLowerCase().replace(/-/g, " "))), p.secret);
});

test("ids", () => {
  const id = f.newId();
  assert.equal(f.uuidText(id)[14], "4");
  assert.deepEqual(f.uuidBytes(f.uuidText(id)), id);
  const c = f.newChangeId(1796000000000);
  assert.equal(f.uuidText(c).slice(0, 13), "01a229f1-2800");
  assert.equal(f.uuidText(c)[14], "7");
});

test("a copy's id: fixed for the same household entry, since and UMK; another of any is another id", () => {
  const [umk, home, entry] = [new Uint8Array(32).fill(7), new Uint8Array(16).fill(1), new Uint8Array(16).fill(2)];
  assert.equal(w.hex(f.copyId(umk, home, entry, 5)), "692f3b5fdc86a82a9eb6b9d902b073c9"); // pinned: every device must derive it alike
  assert.equal(w.hex(f.copyId(umk, home, entry, 6)), "83a967a1a7f7a3d5f73e7553d196dd61");
  assert.equal(w.hex(f.copyId(new Uint8Array(32).fill(8), home, entry, 5)), "72614574c54283a1dba4120aa1462e06");
});
test("a sealed alert: opened and checked by its recipient; another sender, recipient or signature isn't taken", () => {
  const { sodium } = w;
  const [sender, other] = [sodium.crypto_sign_keypair(), sodium.crypto_sign_keypair()];
  const notifySk = f.random(32);
  const notifyPk = sodium.crypto_scalarmult_base(notifySk);
  const [from, to] = [f.random(16), f.random(16)];
  const text = { title: "Home", body: "Partner paid ₹340.00 for Cabs from your Credit card" };
  const sealed = f.sealAlert(text, from, to, 1766000000000, sender.privateKey, notifyPk);
  const keys = (pk: Uint8Array) => (u: Uint8Array) => (w.equal(u, from) ? pk : null);
  assert.deepEqual(f.openAlert(sealed, notifySk, to, keys(sender.publicKey)), { ...text, from, at: 1766000000000 });
  assert.equal(f.openAlert(sealed, notifySk, to, keys(other.publicKey)), null, "not its sender's key");
  assert.equal(f.openAlert(sealed, notifySk, to, () => null), null, "an unknown sender");
  assert.equal(f.openAlert(sealed, notifySk, f.random(16), keys(sender.publicKey)), null, "sealed for someone else");
  assert.equal(f.openAlert(f.sealAlert(text, from, to, 1, other.privateKey, notifyPk), notifySk, to, keys(sender.publicKey)), null, "signed by another");
  assert.equal(f.openAlert(sealed, f.random(32), to, keys(sender.publicKey)), null, "not your notification key");
});
