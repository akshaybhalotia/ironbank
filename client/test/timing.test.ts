// How long a new device's first sync takes with 3,000 imported entries, on a CPU slowed fourfold as a slow phone.
// bin/e2e runs it alone in a container given a quarter of a CPU. From a snapshot it must take under 15 seconds; the
// full replay is timed and printed, without a limit (step 7, 8a).
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {Device, PASSWORD, opts, signedUp} from './helpers.ts';
import * as wire from '../src/wire.ts';
import * as readers from '../src/check.ts';

const ENTRIES = 3000;
const LIMIT_MS = 15000;

async function firstSignIn(username: string, replay = false): Promise<number> {
  const device = await Device.create();
  if (replay)
    device.rewrite = path =>
      /^workspaces\/[0-9a-f-]+\/snapshots$/.test(path)
        ? {snapshot: null}
        : undefined; // none to start from
  const t = performance.now();
  await device.engine.signIn({
    username,
    password: PASSWORD,
    deviceName: 'Phone',
  });
  const took = performance.now() - t;
  await device.engine['snapshotting']; // a replaying device uploads its own after: not during the next one
  return took;
}

/**
 * Turns an entry's ID fields from hex into bytes, as the engine writes them.
 * @param o - The entry's fields, IDs in hex.
 * @returns The same fields, IDs as bytes.
 */
function ids(o: wire.Fields): wire.Fields {
  return Object.fromEntries(
    Object.entries(o).map(([k, v]) => [
      k,
      ['account', 'from', 'to', 'head', 'whose'].includes(k)
        ? wire.fromHex(readers.str(v))
        : v,
    ])
  );
}

/**
 * Writes a time in seconds, to a tenth.
 * @param ms - The time in milliseconds.
 * @returns The time, as "1.5 s".
 */
function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

test(
  `a new device's first sync of ${ENTRIES} imported entries, on a CPU slowed fourfold`,
  {...opts, timeout: 30 * 60 * 1000},
  async () => {
    const empty = await signedUp('empty');
    const full = await signedUp('importer');
    const e = full.device.engine;
    await e.syncAll();
    const [personal] = await e.listWorkspaces();
    const ws = personal.id;
    const me = readers.str(e.whoami()!.userId).replaceAll('-', '');
    const day = '2026-01-01';
    await e.setMainCurrency(ws, 'INR');
    const savings = await e.addAccount(ws, {
      name: 'Joint savings',
      type: 'savings',
      currency: 'INR',
      opening: 100000000,
      opened: day,
    });
    const card = await e.addAccount(ws, {
      name: 'Home card',
      type: 'card',
      currency: 'INR',
      opening: 0,
      opened: day,
    });
    await e.setMonthDay(ws, 1);
    const food = await e.addGroup(ws, 'Food', 'red');
    const head = await e.addHead(ws, {
      name: 'Groceries',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 800000,
      from: day,
    });

    // As an import adds them: mostly spends, some refunds, transfers and income, sent in batches.
    const t0 = performance.now();
    const lap = (what: string) =>
      console.log(`${what}: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    const write = (type: string, fields: wire.Fields) =>
      e.write(
        ws,
        type,
        crypto.getRandomValues(new Uint8Array(16)),
        'create',
        fields,
        false
      );
    for (let i = 0; i < ENTRIES; i++) {
      const date = `2026-${String(1 + (i % 11)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`;
      const note = `Row ${i}`;
      if (i % 20 === 1)
        await write(
          'refund',
          ids({account: card, head, amount: 5000, date, note})
        );
      else if (i % 20 === 2)
        await write(
          'transfer',
          ids({from: savings, to: card, amount: 100000, date, note})
        );
      else if (i % 20 === 3)
        await write(
          'income',
          ids({
            account: savings,
            amount: 9000000,
            kind: 'other',
            whose: me,
            date,
            note,
          })
        );
      else
        await write(
          'spend',
          ids({
            account: i % 2 ? card : savings,
            head,
            amount: 1000 + i,
            date,
            note,
          })
        );
      if (i % 500 === 499) {
        lap(`${i + 1} written`);
        await e.sync(ws);
        lap(`${i + 1} sent`);
      }
    }
    await e.sync(ws);
    const sent =
      (await e.accountEntries(ws, savings)).length +
      (await e.accountEntries(ws, card)).length;
    assert.ok(
      sent >= ENTRIES,
      `all ${ENTRIES} recorded (${sent} rows, transfers on both accounts)`
    );

    lap('all sent and checked');
    await e['snapshotting']; // the one made past 500 changes
    await e['makeSnapshot'](ws, true); // and one at the head, as a week on
    lap('snapshot uploaded');
    const baseline = await firstSignIn(empty.username); // the password's work and a near-empty workspace
    const replay = (await firstSignIn(full.username, true)) - baseline;
    const total = await firstSignIn(full.username);
    const sync = total - baseline;
    console.log(
      `first sign-in: ${seconds(total)} with ${ENTRIES} entries, ${seconds(baseline)} with none; the sync ${seconds(sync)} from a snapshot, ${seconds(replay)} replaying the log`
    );
    assert.ok(
      sync < LIMIT_MS,
      `the first sync from a snapshot took ${seconds(sync)}, over ${LIMIT_MS / 1000} s`
    );
  }
);
