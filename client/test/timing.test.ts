// How long a new device's first sync takes with 3,000 imported entries, on a CPU slowed fourfold as a slow phone.
// bin/e2e runs it alone in a container given a quarter of a CPU. Over 15 seconds, snapshots come first (build.md, PR 7).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Device, PASSWORD, opts, signedUp } from "./helpers.ts";
import * as wire from "../src/wire.ts";

const ENTRIES = 3000;
const LIMIT_MS = 15000;

async function firstSignIn(username: string): Promise<number> {
  const device = await Device.create();
  const t = performance.now();
  await device.engine.signIn({ username, password: PASSWORD, deviceName: "Phone" });
  return performance.now() - t;
}

test(`a new device's first sync of ${ENTRIES} imported entries, on a CPU slowed fourfold`, { ...opts, timeout: 30 * 60 * 1000 }, async () => {
  const empty = await signedUp("empty");
  const full = await signedUp("importer");
  const e = full.device.engine;
  await e.syncAll();
  const [personal] = await e.listWorkspaces();
  const ws = personal.id;
  const me = (e.whoami()!.userId as string).replaceAll("-", "");
  const day = "2026-01-01";
  await e.setMainCurrency(ws, "INR");
  const savings = await e.addAccount(ws, { name: "Joint savings", type: "savings", currency: "INR", opening: 100000000, opened: day });
  const card = await e.addAccount(ws, { name: "Home card", type: "card", currency: "INR", opening: 0, opened: day });
  await e.setMonthDay(ws, 1);
  const food = await e.addGroup(ws, "Food", "red");
  const head = await e.addHead(ws, { name: "Groceries", group: food, currency: "INR", kind: "monthly", amount: 800000, from: day });

  // As an import adds them: mostly spends, some refunds, transfers and income, sent in batches.
  const t0 = performance.now();
  const lap = (what: string) => console.log(`${what}: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  const write = (type: string, fields: Record<string, unknown>) => (e as any).write(ws, type, crypto.getRandomValues(new Uint8Array(16)), "create", fields, false);
  const ids = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, ["account", "from", "to", "head", "whose"].includes(k) ? wire.fromHex(v as string) : v]));
  for (let i = 0; i < ENTRIES; i++) {
    const date = `2026-${String(1 + (i % 11)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`;
    const note = `Row ${i}`;
    if (i % 20 === 1) await write("refund", ids({ account: card, head, amount: 5000, date, note }));
    else if (i % 20 === 2) await write("transfer", ids({ from: savings, to: card, amount: 100000, date, note }));
    else if (i % 20 === 3) await write("income", ids({ account: savings, amount: 9000000, kind: "other", whose: me, date, note }));
    else await write("spend", ids({ account: i % 2 ? card : savings, head, amount: 1000 + i, date, note }));
    if (i % 500 === 499) {
      lap(`${i + 1} written`);
      await e.sync(ws);
      lap(`${i + 1} sent`);
    }
  }
  await e.sync(ws);
  const sent = (await e.accountEntries(ws, savings)).length + (await e.accountEntries(ws, card)).length;
  assert.ok(sent >= ENTRIES, `all ${ENTRIES} recorded (${sent} rows, transfers on both accounts)`);

  lap("all sent and checked");
  const baseline = await firstSignIn(empty.username); // the password's work and a near-empty workspace
  const total = await firstSignIn(full.username);
  const sync = total - baseline;
  console.log(`first sign-in: ${(total / 1000).toFixed(1)} s with ${ENTRIES} entries, ${(baseline / 1000).toFixed(1)} s with none; the sync ${(sync / 1000).toFixed(1)} s`);
  assert.ok(sync < LIMIT_MS, `the first sync took ${(sync / 1000).toFixed(1)} s, over ${LIMIT_MS / 1000} s: snapshots come first`);
});
