// The engine against the real server (bin/e2e). Skipped when no server is given.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Device, PASSWORD, SERVER, signedUp } from "./helpers.ts";
import * as wire from "../src/wire.ts";

const opts = { skip: !SERVER && "needs a server: run bin/e2e" };
await wire.ready;

async function household(name = "Home") {
  const earner = await signedUp("earner");
  const ws = await earner.device.engine.createHousehold(name);
  return { earner, ws };
}

async function join(earner: Device, ws: string, role: string) {
  const joiner = await signedUp("joiner");
  const link = await earner.engine.invite(ws, role);
  const checked = await joiner.device.engine.checkInvite(link);
  assert.deepEqual([checked.workspaceId, checked.role], [ws, role]);
  await joiner.device.engine.requestJoin(link);
  assert.equal((await joiner.device.engine.waitingToJoin()).length, 1, "waiting to be let in");
  await earner.engine.syncAll(); // the earner's device admits them (D9)
  assert.deepEqual(await joiner.device.engine.waitingToJoin(), [], "let in");
  return joiner;
}

test("one edit takes 3 requests, and catching up 1 plus one per workspace", opts, async () => {
  const { earner, ws } = await household();
  earner.device.requests.length = 0;
  await earner.device.engine.renameWorkspace(ws, "Counted");
  assert.deepEqual(earner.device.requests, ["GET workspaces/…/log", "POST workspaces/…/log", "GET workspaces/…/log"]);
  earner.device.requests.length = 0;
  await earner.device.engine.syncAll(); // the personal workspace and the household
  assert.deepEqual(earner.device.requests.sort(), ["GET me", "GET workspaces/…/log", "GET workspaces/…/log"]);
});

test("with live updates on, as in the app: opening and an edit cost no more", opts, async () => {
  const { earner, ws } = await household();
  const stop = new AbortController();
  earner.device.requests.length = 0;
  const listening = earner.device.engine.live(stop.signal).catch(() => {});
  await earner.device.engine.syncAll(); // opening: the stream's first frames arrive meanwhile
  await new Promise((r) => setTimeout(r, 500));
  await earner.device.engine.renameWorkspace(ws, "Counted live");
  await new Promise((r) => setTimeout(r, 2500)); // the edit's own update comes back (this server polls every 2s)
  stop.abort();
  await listening;
  const counted = earner.device.requests.filter((r) => r !== "GET stream").sort();
  const opening = ["GET me", "GET workspaces/…/log", "GET workspaces/…/log"];
  const edit = ["GET workspaces/…/log", "POST workspaces/…/log", "GET workspaces/…/log"];
  assert.deepEqual(counted, [...opening, ...edit].sort());
});

test("sign up, then sign in on a second device with the password", opts, async () => {
  const { device: laptop, username, code } = await signedUp("owner");
  const [personal] = await laptop.engine.listWorkspaces();
  assert.equal(personal.kind, "personal");
  assert.equal(personal.role, "earner");
  assert.equal(personal.pending, 0, "the display name was sent");

  const phone = await Device.create();
  assert.equal(await phone.engine.signIn({ username, password: PASSWORD, deviceName: "Phone" }), "ready");
  const members = await phone.engine.members(personal.id);
  assert.deepEqual(members.map((m) => [m.name, m.nameIsUsername, m.role]), [[username, false, "earner"]]);
  const devices = await phone.engine.devices();
  assert.deepEqual(devices.map((d) => d.name).sort(), ["Laptop", "Phone"]);

  // the recovery code is in the key bundle, so the phone can show it again after a password check (D6).
  // Signing in with the password counts as one, for 5 minutes, as on the server; age it to see the check.
  assert.equal(phone.engine.recoveryCode(), code);
  (phone.engine as any).reauthAt = 0;
  assert.throws(() => phone.engine.recoveryCode(), /Confirm your password/);
  await phone.engine.reauth(PASSWORD);
  assert.equal(phone.engine.recoveryCode(), code);
});

test("a household: invite, join, names, roles, removal and rotation", opts, async () => {
  const { earner, ws } = await household("Home");
  const joiner = await join(earner.device, ws, "spender");
  const [, shared] = await joiner.device.engine.listWorkspaces();
  assert.deepEqual([shared.id, shared.name, shared.role], [ws, "Home", "spender"]);

  await joiner.device.engine.setDisplayName(ws, "The other one");
  await earner.device.engine.syncAll();
  const names = (await earner.device.engine.members(ws)).map((m) => m.name).sort();
  assert.deepEqual(names, [earner.username, "The other one"].sort());

  // a spender can't rename the workspace, and the device says so before the server would
  await assert.rejects(joiner.device.engine.renameWorkspace(ws, "Mine now"), /role doesn't allow/);

  await earner.device.engine.reauth(PASSWORD);
  await earner.device.engine.removeMember(ws, (await joiner.device.engine.whoami())!.userId.replace(/-/g, ""));
  const after = await earner.device.engine.listWorkspaces();
  assert.equal(after.length, 2);
  await earner.device.engine.renameWorkspace(ws, "Just us");
  assert.equal((await earner.device.engine.listWorkspaces())[1].name, "Just us", "written under the new key");
  await joiner.device.engine.syncAll();
  const gone = (await joiner.device.engine.listWorkspaces()).find((w) => w.id === ws)!;
  assert.deepEqual([gone.status, gone.name], ["gone", "Home"], "removed: their copy stays, marked gone, and stops syncing");
  joiner.device.engine.forgetWorkspace(ws);
  assert.equal((await joiner.device.engine.listWorkspaces()).length, 1);
});

test("custom roles, a manual rotation and a password change", opts, async () => {
  const { earner, ws } = await household();
  const joiner = await join(earner.device, ws, "viewer");
  const joinerId = (await joiner.device.engine.whoami())!.userId.replace(/-/g, "");
  await earner.device.engine.reauth(PASSWORD);
  const role = await earner.device.engine.defineRole(ws, "Bill payer", ["workspace:update"]);
  await earner.device.engine.setRole(ws, joinerId, role);
  await joiner.device.engine.syncAll();
  const me = (await joiner.device.engine.members(ws)).find((m) => m.me)!;
  assert.deepEqual([me.role, me.roleName], [role, "Bill payer"]);
  await joiner.device.engine.renameWorkspace(ws, "Renamed by the bill payer");

  await earner.device.engine.rotate(ws);
  await joiner.device.engine.renameWorkspace(ws, "Under the new key");
  await earner.device.engine.syncAll();
  const [, w] = await earner.device.engine.listWorkspaces();
  assert.deepEqual([w.status, w.name], ["ok", "Under the new key"]);

  await earner.device.engine.changePassword("a different long passphrase");
  const phone = await Device.create();
  await assert.rejects(phone.engine.signIn({ username: earner.username, password: PASSWORD, deviceName: "Phone" }), /don't match/);
  assert.equal(await phone.engine.signIn({ username: earner.username, password: "a different long passphrase", deviceName: "Phone" }), "ready");
});

test("a member who leaves: an earner's device rotates without asking for the password", opts, async () => {
  const { earner, ws } = await household();
  const joiner = await join(earner.device, ws, "viewer");
  await joiner.device.engine.leave(ws);
  await earner.device.engine.syncAll();
  const problems = earner.device.engine.workspaceProblems(ws);
  assert.equal(problems.status, "ok");
  await earner.device.engine.renameWorkspace(ws, "Rotated");
  assert.equal((await earner.device.engine.listWorkspaces())[1].name, "Rotated");
});

test("a departure cancels open invites: the invitee is told, the link stops working, and a new invite works", opts, async () => {
  const { earner, ws } = await household();
  const spender = await join(earner.device, ws, "spender");
  const link = await earner.device.engine.invite(ws, "viewer");
  const invitee = await signedUp("invitee");
  await invitee.device.engine.requestJoin(link);
  await spender.device.engine.leave(ws); // the earner's device hasn't seen this yet
  assert.deepEqual((await invitee.device.engine.waitingToJoin()).map((w) => w.cancelled), [true], "told it was cancelled");
  await assert.rejects(invitee.device.engine.requestJoin(link), /used or cancelled/);
  const fresh = await earner.device.engine.invite(ws, "viewer");
  await invitee.device.engine.requestJoin(fresh);
  await earner.device.engine.syncAll();
  assert.deepEqual(await invitee.device.engine.waitingToJoin(), [], "let in through the new invite");
});

test("offline changes wait, then go out with the next sync", opts, async () => {
  const { earner, ws } = await household();
  earner.device.offline = true;
  await earner.device.engine.renameWorkspace(ws, "Written offline");
  assert.equal((await earner.device.engine.listWorkspaces())[1].pending, 1);
  earner.device.offline = false;
  await earner.device.engine.syncAll();
  const [, w] = await earner.device.engine.listWorkspaces();
  assert.deepEqual([w.name, w.pending], ["Written offline", 0]);
});

test("a change refused by the server goes to needs attention; the next one still lands", opts, async () => {
  const { earner, ws } = await household();
  const joiner = await join(earner.device, ws, "earner");
  joiner.device.offline = true;
  await joiner.device.engine.renameWorkspace(ws, "Before the demotion");
  await earner.device.engine.reauth(PASSWORD);
  const joinerId = (await joiner.device.engine.whoami())!.userId.replace(/-/g, "");
  await earner.device.engine.setRole(ws, joinerId, "viewer");
  await joiner.device.engine.setDisplayName(ws, "Still allowed").catch(() => {});
  joiner.device.offline = false;
  await joiner.device.engine.syncAll();
  assert.deepEqual(joiner.device.engine.attention().map((a) => a.code), ["not_allowed"]);
  await earner.device.engine.syncAll();
  const names = (await earner.device.engine.members(ws)).map((m) => m.name);
  assert.ok(names.includes("Still allowed"), "the next change reused the refused one's device_seq");
});

test("approving a new device: typed code, and scanned link", opts, async () => {
  const { device: laptop, username } = await signedUp("owner");
  for (const how of ["code", "link"] as const) {
    const phone = await Device.create();
    await phone.engine.signIn({ username, password: PASSWORD, deviceName: `Phone ${how}` });
    // as if signed in with a passkey: the server session exists, the data is still locked
    (phone.engine as any).db.exec("update account set umk = null, identity_seed = null, exchange_sk = null, notify_sk = null, recovery_code = null");
    assert.equal(await phone.engine.start(), "locked");
    const shown = await phone.engine.startPairing();
    assert.equal(await phone.engine.checkPairing(), false);
    assert.match(await laptop.engine.approveDevice(how === "code" ? shown.code.toLowerCase() : shown.link), /Phone/);
    assert.equal(await phone.engine.checkPairing(), true);
    assert.equal(phone.engine.status, "ready");
  }
  await assert.rejects(laptop.engine.approveDevice("0000-0000-0000-0000-0000-0000"), /no new device/);
});

test("unlocking with the recovery code, and replacing it", opts, async () => {
  const { device: laptop, username, code } = await signedUp("owner");
  const phone = await Device.create();
  await phone.engine.signIn({ username, password: PASSWORD, deviceName: "Phone" });
  (phone.engine as any).db.exec("update account set umk = null");
  await phone.engine.start();
  await assert.rejects(phone.engine.unlockWithRecoveryCode(laptop.engine.newRecoveryCode()), /isn't right/);
  await phone.engine.unlockWithRecoveryCode(code.toLowerCase());
  assert.equal(phone.engine.status, "ready");

  await laptop.engine.reauth(PASSWORD);
  const fresh = await laptop.engine.replaceRecoveryCode();
  const tablet = await Device.create();
  await tablet.engine.signIn({ username, password: PASSWORD, deviceName: "Tablet" });
  (tablet.engine as any).db.exec("update account set umk = null");
  await tablet.engine.start();
  await assert.rejects(tablet.engine.unlockWithRecoveryCode(code), /isn't right/, "the old code no longer works");
  await tablet.engine.unlockWithRecoveryCode(fresh);
  await tablet.engine.reauth(PASSWORD);
  assert.equal(tablet.engine.recoveryCode(), fresh, "and the bundle holds the new one");
});

test("revoking a device: just signing out, and lost or stolen (D7)", opts, async () => {
  const { earner, ws } = await household();
  const member = await join(earner.device, ws, "spender");
  const phone = await Device.create();
  await phone.engine.signIn({ username: earner.username, password: PASSWORD, deviceName: "Phone" });
  const tablet = await Device.create();
  await tablet.engine.signIn({ username: earner.username, password: PASSWORD, deviceName: "Tablet" });
  const desktop = await Device.create(); // not lost: it keeps working after the keys are replaced
  await desktop.engine.signIn({ username: earner.username, password: PASSWORD, deviceName: "Desktop" });

  await earner.device.engine.reauth(PASSWORD);
  const ids = Object.fromEntries((await earner.device.engine.devices()).map((d) => [d.name, d.id]));
  assert.equal(await earner.device.engine.revokeDevice(ids.Phone, false), null);
  await assert.rejects(phone.engine.syncAll(), /signed out/);
  assert.equal(phone.engine.status, "signed_out", "revoked: the phone wiped its copy");

  const code = await earner.device.engine.revokeDevice(ids.Tablet, true, PASSWORD);
  assert.ok(code, "lost: new keys, and a new recovery code to show");
  await assert.rejects(tablet.engine.syncAll(), /signed out/);
  assert.equal(earner.device.engine.workspaceProblems(ws).status, "ok");
  await earner.device.engine.renameWorkspace(ws, "After the theft");
  await member.device.engine.syncAll();
  const [, w] = await member.device.engine.listWorkspaces();
  assert.deepEqual([w.status, w.name], ["ok", "After the theft"], "the other member follows the replaced keys and the rotation");

  // the desktop, open on the household, gets the next change live: it finds its keys replaced, and locks rather
  // than calling the rotated key planted. Then it unlocks again (here with the password) and reads on.
  await desktop.engine.sync(ws);
  assert.equal(desktop.engine.status, "locked");
  assert.equal(desktop.engine.workspaceProblems(ws).status, "ok");
  assert.equal(await desktop.engine.signIn({ username: earner.username, password: PASSWORD, deviceName: "Desktop" }), "ready");
  const [, d] = await desktop.engine.listWorkspaces();
  assert.deepEqual([d.status, d.name], ["ok", "After the theft"]);

  // the stolen tablet signs in again (it knows the password): a new device, unlocked by the new keys
  assert.equal(await tablet.engine.signIn({ username: earner.username, password: PASSWORD, deviceName: "Tablet again" }), "ready");
});

test("a lost-device key replacement that fails halfway finishes when tried again", opts, async () => {
  const { earner, ws } = await household();
  const member = await join(earner.device, ws, "viewer");
  const tablet = await Device.create();
  await tablet.engine.signIn({ username: earner.username, password: PASSWORD, deviceName: "Tablet" });
  await earner.device.engine.reauth(PASSWORD);
  const tabletId = (await earner.device.engine.devices()).find((d) => d.name === "Tablet")!.id;
  await assert.rejects(earner.device.engine.revokeDevice(tabletId, true, "not the password"));
  assert.ok(!earner.device.posts.some((p) => p.path.endsWith("/revoke")), "a wrong password changes nothing");
  earner.device.failOnce = /\/account\/keys$/;
  await assert.rejects(earner.device.engine.revokeDevice(tabletId, true, PASSWORD), /offline/);
  const code = await earner.device.engine.revokeDevice(tabletId, true, PASSWORD);
  assert.ok(code);
  await earner.device.engine.renameWorkspace(ws, "Finished");
  for (const d of [earner.device, member.device]) {
    await d.engine.syncAll();
    const w = (await d.engine.listWorkspaces()).find((x) => x.id === ws)!;
    assert.deepEqual([w.status, w.name], ["ok", "Finished"]);
  }
  // the recovery code it returned is the one the account now has
  const phone = await Device.create();
  await phone.engine.signIn({ username: earner.username, password: PASSWORD, deviceName: "Phone" });
  (phone.engine as any).db.exec("update account set umk = null");
  await phone.engine.start();
  await phone.engine.unlockWithRecoveryCode(code!);
});

test("live updates: another member's change arrives without asking", opts, async () => {
  const { earner, ws } = await household();
  const joiner = await join(earner.device, ws, "spender");
  const stop = new AbortController();
  const seen = new Promise<void>((resolve) => {
    joiner.device.engine.on((e) => {
      if (e.type === "workspace" && e.id === ws) {
        void joiner.device.engine.listWorkspaces().then((l) => l[1]?.name === "Live" && resolve());
      }
    });
  });
  const listening = joiner.device.engine.live(stop.signal).catch(() => {});
  await new Promise((r) => setTimeout(r, 300));
  await earner.device.engine.renameWorkspace(ws, "Live");
  await seen;
  stop.abort();
  await listening;
});
