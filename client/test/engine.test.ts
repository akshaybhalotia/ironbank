// Tests of the engine against the real server (bin/e2e).
// The tests do not run if no server is given.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {
  Device,
  PASSWORD,
  household,
  join,
  lockedDevice,
  opts,
  signedUp,
  username as uniqueUsername,
} from './helpers.ts';
import * as wire from '../src/wire.ts';
import * as f from '../src/formats.ts';
import {localDay, monthStart, nextStart} from '../src/months.ts';
import {plan, type Segment} from '../src/loan.ts';
import {totals} from '../src/analytics.ts';
import * as snap from '../src/snapshot.ts';
import * as readers from '../src/check.ts';
import type {Engine} from '../src/engine.ts';

await wire.ready;

/**
 * Compare two texts by their UTF-16 code units.
 *
 * This is the same sequence that `Array#sort` gives with no compare function.
 *
 * @param a - One text.
 * @param b - The other text.
 * @returns A number below zero if `a` comes first, a number above zero if `b`
 *   comes first, or 0 if the two texts are the same.
 */
function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Get the ID of a signed-in user in hex, without the dashes.
 *
 * @param who - The user, as `whoami` gives the user.
 * @returns The ID.
 * @throws Malformed if the user ID is not text.
 */
function userHex(who: ReturnType<Engine['whoami']>): string {
  return readers.str(who?.userId).replaceAll('-', '');
}

/**
 * Get the user ID of the owner of a device in hex, without the dashes.
 *
 * @param d - The signed-up user and the device of that user.
 * @returns The ID.
 */
function deviceUserHex(d: {device: Device}): string {
  return userHex(d.device.engine.whoami());
}

/**
 * Get the kinds of the notifications on a device.
 *
 * @param d - The device.
 * @returns The kind of each notification, in the sequence of the list.
 */
async function notificationKinds(d: Device): Promise<string[]> {
  return (await d.engine.notifications()).map(n => n.kind);
}

/**
 * Make a new random ID for a record.
 *
 * @returns The ID.
 */
function newEntityId(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(16));
}

/**
 * Get a day that is a number of days from today, on the calendar of this
 * device.
 *
 * @param n - The number of days ahead. A number below zero gives a day in
 *   the past.
 * @returns The day, as YYYY-MM-DD.
 */
function daysFromToday(n: number): string {
  return localDay(new Date(Date.now() + n * 86_400_000));
}

test(
  'one edit takes 3 requests, and catching up 1 plus one per workspace',
  opts,
  async () => {
    const {earner, ws} = await household();
    earner.device.requests.length = 0;
    await earner.device.engine.renameWorkspace(ws, 'Counted');
    assert.deepEqual(earner.device.requests, [
      'GET workspaces/…/log',
      'POST workspaces/…/log',
      'GET workspaces/…/log',
    ]);
    earner.device.requests.length = 0;
    const events: string[] = [];
    earner.device.engine.on(e => events.push(e.type));
    // Two workspaces: the personal workspace and the household.
    await earner.device.engine.syncAll();
    assert.deepEqual(earner.device.requests.toSorted(), [
      'GET me',
      'GET workspaces/…/log',
      'GET workspaces/…/log',
    ]);
    assert.deepEqual(
      events,
      [],
      'nothing new: nothing for the screens to load again'
    );
  }
);

test(
  'with live updates on, as in the app: opening and an edit cost no more',
  opts,
  async () => {
    const {earner, ws} = await household();
    const stop = new AbortController();
    earner.device.requests.length = 0;
    const listening = earner.device.engine.live(stop.signal).catch(() => {});
    // The app opens. The first frames of the stream arrive during this sync.
    await earner.device.engine.syncAll();
    await new Promise(r => setTimeout(r, 500));
    await earner.device.engine.renameWorkspace(ws, 'Counted live');
    // The stream sends back the change of the edit.
    // This server looks for changes every 2 seconds.
    await new Promise(r => setTimeout(r, 2500));
    stop.abort();
    await listening;
    const counted = earner.device.requests
      .filter(r => r !== 'GET stream')
      .toSorted();
    const opening = ['GET me', 'GET workspaces/…/log', 'GET workspaces/…/log'];
    const edit = [
      'GET workspaces/…/log',
      'POST workspaces/…/log',
      'GET workspaces/…/log',
    ];
    assert.deepEqual(counted, [...opening, ...edit].toSorted());
  }
);

test(
  'signing in, as in the app: the account it fetched serves the pass the worker starts, and the password question',
  opts,
  async () => {
    const {username} = await signedUp('again');
    const phone = await Device.create();
    phone.engine.on(
      e =>
        e.type === 'status' &&
        e.status === 'ready' &&
        void phone.engine.catchUp().catch(() => {})
    ); // `worker.ts` does the same.
    await phone.engine.signIn({
      username,
      password: PASSWORD,
      deviceName: 'Phone',
    });
    assert.equal(await phone.engine.needsPassword(), false);
    assert.deepEqual(
      phone.requests.filter(r => r === 'GET me'),
      [],
      "no GET me: sign-in's answer is the account"
    );
  }
);

test(
  'signing up, as in the app: one pass, which sends the display name',
  opts,
  async () => {
    const device = await Device.create();
    device.engine.on(
      e =>
        e.type === 'status' &&
        e.status === 'ready' &&
        void device.engine.catchUp().catch(() => {})
    ); // `worker.ts` does the same.
    const name = uniqueUsername('new');
    await device.engine.signUp({
      username: name,
      password: PASSWORD,
      deviceName: 'Laptop',
      recoveryCode: device.engine.newRecoveryCode(),
    });
    assert.deepEqual(device.requests, [
      'GET setup',
      'POST signup',
      'GET workspaces/…/log',
      'POST workspaces/…/log',
      'GET workspaces/…/log',
    ]);
    const [personal] = await device.engine.listWorkspaces();
    assert.deepEqual(
      (await device.engine.members(personal.id)).map(m => [
        m.name,
        m.nameIsUsername,
      ]),
      [[name, false]],
      'the profile went out with it'
    );
  }
);

test(
  'sign up, then sign in on a second device with the password',
  opts,
  async () => {
    const {device: laptop, username, code} = await signedUp('owner');
    const [personal] = await laptop.engine.listWorkspaces();
    assert.equal(personal.kind, 'personal');
    assert.equal(personal.role, 'earner');
    assert.equal(personal.pending, 0, 'the display name was sent');

    const phone = await Device.create();
    assert.equal(
      await phone.engine.signIn({
        username,
        password: PASSWORD,
        deviceName: 'Phone',
      }),
      'ready'
    );
    const members = await phone.engine.members(personal.id);
    assert.deepEqual(
      members.map(m => [m.name, m.nameIsUsername, m.role]),
      [[username, false, 'earner']]
    );
    const devices = await phone.engine.devices();
    assert.deepEqual(devices.map(d => d.name).toSorted(), ['Laptop', 'Phone']);

    // The recovery code is in the key bundle.
    // Thus the phone can show the code again after a password check (D6).
    // A sign-in with the password is also a password check, for 5 minutes,
    // as on the server. Make that check old to see the password check occur.
    assert.equal(phone.engine.recoveryCode(), code);
    phone.engine['reauthAt'] = 0;
    assert.throws(
      () => phone.engine.recoveryCode(),
      /Type your password again first/
    );
    await phone.engine.reauth(PASSWORD);
    assert.equal(phone.engine.recoveryCode(), code);
  }
);

test(
  'a household: invite, join, names, roles, removal and rotation',
  opts,
  async () => {
    const {earner, ws} = await household('Home');
    const joiner = await join(earner.device, ws, 'spender');
    const [, shared] = await joiner.device.engine.listWorkspaces();
    assert.deepEqual(
      [shared.id, shared.name, shared.role],
      [ws, 'Home', 'spender']
    );

    await joiner.device.engine.setDisplayName(ws, 'The other one');
    await earner.device.engine.syncAll();
    const names = (await earner.device.engine.members(ws))
      .map(m => m.name)
      .toSorted((a, b) => byCodeUnits(String(a), String(b)));
    assert.deepEqual(names, [earner.username, 'The other one'].toSorted());
    await earner.device.engine.setDisplayName(ws, 'The first one');
    earner.device.requests.length = 0;
    const named = (await earner.device.engine.members(ws))
      .map(m => m.name)
      .toSorted((a, b) => byCodeUnits(String(a), String(b)));
    assert.deepEqual(
      [named, earner.device.requests],
      [['The first one', 'The other one'], []],
      'everyone named: no usernames fetched'
    );

    // A spender cannot rename the workspace.
    // The device gives this error before the server can.
    await assert.rejects(
      joiner.device.engine.renameWorkspace(ws, 'Mine now'),
      /role does not let you do this/
    );

    await earner.device.engine.reauth(PASSWORD);
    await earner.device.engine.removeMember(
      ws,
      joiner.device.engine.whoami()!.userId.replace(/-/g, '')
    );
    const after = await earner.device.engine.listWorkspaces();
    assert.equal(after.length, 2);
    await earner.device.engine.renameWorkspace(ws, 'Just us');
    assert.equal(
      (await earner.device.engine.listWorkspaces())[1].name,
      'Just us',
      'written under the new key'
    );
    await joiner.device.engine.syncAll();
    const gone = (await joiner.device.engine.listWorkspaces()).find(
      w => w.id === ws
    )!;
    assert.deepEqual(
      [gone.status, gone.name],
      ['gone', 'Home'],
      'removed: their copy stays, marked gone, and stops syncing'
    );
    joiner.device.engine.forgetWorkspace(ws);
    assert.equal((await joiner.device.engine.listWorkspaces()).length, 1);
  }
);

test(
  'custom roles, a manual rotation and a password change',
  opts,
  async () => {
    const {earner, ws} = await household();
    const joiner = await join(earner.device, ws, 'viewer');
    const joinerId = joiner.device.engine.whoami()!.userId.replace(/-/g, '');
    await earner.device.engine.reauth(PASSWORD);
    const role = await earner.device.engine.defineRole(ws, 'Bill payer', [
      'workspace:update',
    ]);
    await earner.device.engine.setRole(ws, joinerId, role);
    await joiner.device.engine.syncAll();
    const me = (await joiner.device.engine.members(ws)).find(m => m.me)!;
    assert.deepEqual([me.role, me.roleName], [role, 'Bill payer']);
    await joiner.device.engine.renameWorkspace(ws, 'Renamed by the bill payer');

    await earner.device.engine.rotate(ws);
    await joiner.device.engine.renameWorkspace(ws, 'Under the new key');
    await earner.device.engine.syncAll();
    const [, w] = await earner.device.engine.listWorkspaces();
    assert.deepEqual([w.status, w.name], ['ok', 'Under the new key']);

    await earner.device.engine.changePassword('a different long passphrase');
    const phone = await Device.create();
    await assert.rejects(
      phone.engine.signIn({
        username: earner.username,
        password: PASSWORD,
        deviceName: 'Phone',
      }),
      /username or the password is not correct/
    );
    assert.equal(
      await phone.engine.signIn({
        username: earner.username,
        password: 'a different long passphrase',
        deviceName: 'Phone',
      }),
      'ready'
    );
  }
);

test(
  'a former member let back in: their copy comes back, and nothing is left waiting',
  opts,
  async () => {
    const {earner, ws} = await household('Home');
    const joiner = await join(earner.device, ws, 'spender');
    await earner.device.engine.reauth(PASSWORD);
    await earner.device.engine.removeMember(
      ws,
      joiner.device.engine.whoami()!.userId.replace(/-/g, '')
    );
    await joiner.device.engine.syncAll();
    assert.equal(
      (await joiner.device.engine.listWorkspaces()).find(w => w.id === ws)!
        .status,
      'gone'
    );
    await joiner.device.engine.requestJoin(
      await earner.device.engine.invite(ws, 'viewer')
    );
    await earner.device.engine.syncAll(); // The joiner gets access again (D9).
    await joiner.device.engine.syncAll();
    const back = (await joiner.device.engine.listWorkspaces()).find(
      w => w.id === ws
    )!;
    assert.deepEqual([back.status, back.role], ['ok', 'viewer']);
    assert.deepEqual(
      await joiner.device.engine.waitingToJoin(),
      [],
      'not waiting any more'
    );
    assert.equal(
      (await joiner.device.engine.notifications()).filter(
        n => n.kind === 'let-in'
      ).length,
      2,
      'told each time'
    );
  }
);

test(
  "a member who leaves: an earner's device rotates without asking for the password",
  opts,
  async () => {
    const {earner, ws} = await household();
    const joiner = await join(earner.device, ws, 'viewer');
    await joiner.device.engine.leave(ws);
    await earner.device.engine.syncAll();
    const problems = earner.device.engine.workspaceProblems(ws);
    assert.equal(problems.status, 'ok');
    await earner.device.engine.renameWorkspace(ws, 'Rotated');
    assert.equal(
      (await earner.device.engine.listWorkspaces())[1].name,
      'Rotated'
    );
  }
);

test(
  'a departure cancels open invites: the invitee is told, the link stops working, and a new invite works',
  opts,
  async () => {
    const {earner, ws} = await household();
    const spender = await join(earner.device, ws, 'spender');
    const link = await earner.device.engine.invite(ws, 'viewer');
    const invitee = await signedUp('invitee');
    await invitee.device.engine.requestJoin(link);
    // The device of the earner does not know about this leave yet.
    await spender.device.engine.leave(ws);
    assert.deepEqual(
      (await invitee.device.engine.waitingToJoin()).map(w => w.cancelled),
      [true],
      'told it was cancelled'
    );
    await assert.rejects(
      invitee.device.engine.requestJoin(link),
      /used this invite, or an earner canceled it/
    );
    const fresh = await earner.device.engine.invite(ws, 'viewer');
    await invitee.device.engine.requestJoin(fresh);
    await earner.device.engine.syncAll();
    assert.deepEqual(
      await invitee.device.engine.waitingToJoin(),
      [],
      'let in through the new invite'
    );
  }
);

test(
  'cancelling one invite: no password check, its invitee is told, and the other invites stay open',
  opts,
  async () => {
    const {earner, ws} = await household();
    const link = await earner.device.engine.invite(ws, 'spender');
    const other = await earner.device.engine.invite(ws, 'viewer');
    const invitee = await signedUp('invitee');
    await invitee.device.engine.requestJoin(link);
    earner.device.engine['reauthAt'] = 0; // The password check was long ago.
    await earner.device.engine.cancelInvite(
      ws,
      wire.hex(f.parseInviteLink(link).inviteId)
    );
    assert.deepEqual(
      (await invitee.device.engine.waitingToJoin()).map(w => w.cancelled),
      [true],
      'told it was cancelled'
    );
    await assert.rejects(
      invitee.device.engine.requestJoin(link),
      /used this invite, or an earner canceled it/
    );
    await invitee.device.engine.requestJoin(other);
    await earner.device.engine.syncAll();
    assert.deepEqual(
      await invitee.device.engine.waitingToJoin(),
      [],
      'let in through the other invite'
    );
  }
);

test('offline changes wait, then go out with the next sync', opts, async () => {
  const {earner, ws} = await household();
  earner.device.offline = true;
  await earner.device.engine.renameWorkspace(ws, 'Written offline');
  assert.equal((await earner.device.engine.listWorkspaces())[1].pending, 1);
  earner.device.offline = false;
  await earner.device.engine.syncAll();
  const [, w] = await earner.device.engine.listWorkspaces();
  assert.deepEqual([w.name, w.pending], ['Written offline', 0]);
});

test(
  'a refusal that a pull cures is tried again, not dropped (review A.17)',
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    earner.device.rejectOnce = {path: /\/log$/, reason: 'device_seq_gap'};
    await e.renameWorkspace(ws, 'Sent after a pull');
    const [, w] = await e.listWorkspaces();
    assert.deepEqual([w.name, w.pending], ['Sent after a pull', 0]);
    assert.deepEqual(e.attention(), [], "nothing in Changes that didn't count");
  }
);

test(
  "signing out sends what's waiting first, and asks before erasing what it can't send",
  opts,
  async () => {
    const {earner, ws} = await household();
    earner.device.offline = true;
    await earner.device.engine.renameWorkspace(ws, 'Written offline');
    assert.equal(earner.device.engine.isOnline(), false);
    const unsent = await earner.device.engine.signOut();
    assert.deepEqual(
      unsent.map(u => [u.workspace_id, u.entity_type]),
      [[ws, 'workspace']]
    );
    assert.equal(
      earner.device.engine.status,
      'ready',
      'nothing erased without asking'
    );
    earner.device.offline = false;
    assert.deepEqual(
      await earner.device.engine.signOut(),
      [],
      'sent, then signed out'
    );
    assert.equal(earner.device.engine.status, 'signed_out');
    const reader = await Device.create();
    await reader.engine.signIn({
      username: earner.username,
      password: PASSWORD,
      deviceName: 'Reader',
    });
    assert.equal(
      (await reader.engine.listWorkspaces()).find(w => w.id === ws)!.name,
      'Written offline'
    );
  }
);

test(
  'a failed sync is noted once, and the next one that works clears it',
  opts,
  async () => {
    const {earner, ws} = await household();
    earner.device.rewrite = path =>
      // A response that is not correct.
      path.includes('/log?') ? {entries: null, keys: []} : undefined;
    await assert.rejects(earner.device.engine.syncAll());
    const failed = (await earner.device.engine.listWorkspaces()).find(
      w => w.id === ws
    )!;
    assert.ok(failed.syncFailure, 'noted');
    assert.equal(
      failed.status,
      'ok',
      "a failure isn't a verdict on the workspace"
    );
    earner.device.rewrite = null;
    await earner.device.engine.syncAll();
    assert.equal(
      (await earner.device.engine.listWorkspaces()).find(w => w.id === ws)!
        .syncFailure,
      null
    );
  }
);

test(
  'open invites; moving their maker off earner cancels them, then forgetting the cancelled request',
  opts,
  async () => {
    const {earner, ws} = await household();
    const second = await join(earner.device, ws, 'earner');
    await second.device.engine.reauth(PASSWORD);
    const link = await second.device.engine.invite(ws, 'earner');
    const secondId = second.device.engine.whoami()!.userId.replace(/-/g, '');
    const invitee = await signedUp('invitee');
    await invitee.device.engine.requestJoin(link);
    // There is no sync before this, because a sync lets the invitee in.
    const [seen] = await second.device.engine.openInvites(ws);
    assert.deepEqual(
      [seen.role, seen.by, seen.waiting, typeof seen.madeAt],
      ['earner', secondId, true, 'number']
    );
    await earner.device.engine.reauth(PASSWORD);
    await earner.device.engine.setRole(ws, secondId, 'spender');
    await second.device.engine.syncAll();
    assert.deepEqual(
      await second.device.engine.openInvites(ws),
      [],
      'the link they saw no longer works'
    );
    assert.deepEqual(await earner.device.engine.openInvites(ws), []);
    assert.deepEqual(
      (await invitee.device.engine.waitingToJoin()).map(w => w.cancelled),
      [true]
    );
    invitee.device.engine.forgetJoin(ws);
    assert.deepEqual(
      await invitee.device.engine.waitingToJoin(),
      [],
      'dismissed'
    );
  }
);

test(
  "notifications: the server takes this device's push subscription, and signing out removes it first",
  opts,
  async () => {
    const {device} = await signedUp('notified');
    assert.match(
      await device.engine.pushKey(),
      /^[A-Za-z0-9_-]{80,}$/,
      "the server's VAPID key, for the browser to subscribe with"
    );
    await device.engine.savePushSubscription({
      endpoint: 'https://push.example.test/tallybound',
      keys: {p256dh: 'BPk', auth: 'xyz'},
    });
    const sent = device.requests.length;
    await device.engine.savePushSubscription({
      endpoint: 'https://push.example.test/tallybound',
      keys: {p256dh: 'BPk', auth: 'xyz'},
    });
    assert.equal(
      device.requests.length,
      sent,
      "the same one again, as on each open, isn't sent"
    );
    await assert.rejects(
      device.engine.savePushSubscription({
        endpoint: 'http://push.example.test/',
        keys: {p256dh: 'BPk', auth: 'xyz'},
      }),
      /https/
    );
    const before = device.requests.length;
    await device.engine.signOut();
    assert.deepEqual(
      device.requests.slice(before).filter(r => /push|signout/.test(r)),
      ['DELETE push/subscription', 'POST signout']
    );
  }
);

test(
  "the notifications log: what's recorded, once each, from each workspace's first sync on, and read per device",
  opts,
  async () => {
    const {earner, ws} = await household('Home');
    const e = earner.device.engine;
    assert.deepEqual(
      await notificationKinds(earner.device),
      [],
      "nothing from before this device's first sync"
    );

    const joiner = await join(earner.device, ws, 'spender');
    const joinerId = joiner.device.engine.whoami()!.userId.replace(/-/g, '');
    await e.syncAll();
    const [joined] = await e.notifications();
    assert.deepEqual(
      [
        joined.kind,
        joined.workspaceId,
        joined.member,
        joined.roleName,
        joined.read,
      ],
      ['joined', ws, joinerId, 'spender', false]
    );
    assert.equal(
      joined.who,
      joiner.device.engine.whoami()!.username,
      "named, from their profile or the server's list"
    );
    assert.deepEqual(
      await notificationKinds(joiner.device),
      ['let-in'],
      'not their own joining, which came with their first sync'
    );

    await e.reauth(PASSWORD);
    await e.setRole(ws, joinerId, 'viewer');
    // A viewer keeps no saved copy.
    // The device removes the copy and reads the log again from seq 0.
    await joiner.device.engine.syncAll();
    const role = (await joiner.device.engine.notifications()).find(
      n => n.kind === 'role'
    )!;
    assert.deepEqual(
      [role.roleName, role.by],
      ['viewer', e.whoami()!.userId.replace(/-/g, '')]
    );
    assert.deepEqual(
      await notificationKinds(joiner.device),
      ['role', 'let-in'],
      'read again, nothing recorded twice'
    );
    // As if the device removed old notifications.
    joiner.device.engine['db'].exec('delete from notifications');
    joiner.device.engine['discardCopy'](ws);
    await joiner.device.engine.syncAll();
    assert.deepEqual(
      await notificationKinds(joiner.device),
      [],
      'a copy read again from seq 0 records nothing it had passed'
    );

    // The other devices of the earner: one device waits for approval,
    // and one device is signed out.
    // For the signed-out device, each workspace gets an entry, but the
    // notifications show one row.
    const phone = await lockedDevice(earner.username);
    await phone.engine.startPairing();
    await e.syncAll();
    const waiting = (await e.notifications()).find(
      n => n.kind === 'device-waiting'
    )!;
    assert.equal(waiting.name, 'Phone');
    const tablet = await Device.create();
    await tablet.engine.signIn({
      username: earner.username,
      password: PASSWORD,
      deviceName: 'Tablet',
    });
    await e.reauth(PASSWORD);
    await e.revokeDevice(
      (await e.devices()).find(d => d.name === 'Tablet')!.id,
      false
    );
    await e.syncAll();
    const revoked = (await e.notifications()).filter(
      n => n.kind === 'device-revoked'
    );
    assert.deepEqual(
      revoked.map(n => [n.name, n.lost, n.read]),
      [['Tablet', false, true]],
      'two workspaces, one row; read, since this device did it'
    );

    assert.equal(e.unreadNotifications(), 2);
    e.markRead(joined.id);
    assert.equal(e.unreadNotifications(), 1);
    e.markRead();
    assert.equal(e.unreadNotifications(), 0, 'mark all as read');
    assert.equal(
      joiner.device.engine.unreadNotifications(),
      0,
      'read state is per device'
    );

    await e.removeMember(ws, joinerId);
    await joiner.device.engine.syncAll();
    assert.deepEqual(
      await notificationKinds(joiner.device),
      ['gone'],
      "removed: the server won't send the entry, so it's seen as gone"
    );

    e['db'].exec({
      sql: 'update notifications set at = ?',
      bind: [Date.now() - 91 * 86_400_000],
    });
    await e.syncAll();
    assert.deepEqual(
      await notificationKinds(earner.device),
      [],
      'kept 90 days'
    );
  }
);

test(
  'a change refused by the server goes to needs attention; the next one still lands',
  opts,
  async () => {
    const {earner, ws} = await household();
    const joiner = await join(earner.device, ws, 'earner');
    joiner.device.offline = true;
    await joiner.device.engine.renameWorkspace(ws, 'Before the demotion');
    await earner.device.engine.reauth(PASSWORD);
    const joinerId = joiner.device.engine.whoami()!.userId.replace(/-/g, '');
    await earner.device.engine.setRole(ws, joinerId, 'viewer');
    await joiner.device.engine
      .setDisplayName(ws, 'Still allowed')
      .catch(() => {});
    joiner.device.offline = false;
    await joiner.device.engine.syncAll();
    assert.deepEqual(
      joiner.device.engine
        .attention()
        .map(a => [a.code, a.entity_type, a.action]),
      [['not_allowed', 'workspace', 'update']]
    );
    const refused = (await joiner.device.engine.notifications()).filter(
      n => n.kind === 'didnt-count'
    );
    assert.deepEqual(
      refused.map(n => [n.workspaceId, n.code]),
      [[ws, 'not_allowed']],
      'and in the notifications log'
    );
    joiner.device.engine.dismissAttention();
    assert.deepEqual(joiner.device.engine.attention(), [], 'dismissed');
    await earner.device.engine.syncAll();
    const names = (await earner.device.engine.members(ws)).map(m => m.name);
    assert.ok(
      names.includes('Still allowed'),
      "the next change reused the refused one's device_seq"
    );
  }
);

test('approving a new device: typed code, and scanned link', opts, async () => {
  const {device: laptop, username} = await signedUp('owner');
  for (const how of ['code', 'link'] as const) {
    const phone = await lockedDevice(username, `Phone ${how}`);
    assert.equal(phone.engine.status, 'locked');
    const shown = await phone.engine.startPairing();
    assert.equal(await phone.engine.checkPairing(), false);
    const typed = how === 'code' ? shown.code.toLowerCase() : shown.link;
    assert.equal(
      await laptop.engine.waitingDevice(typed),
      `Phone ${how}`,
      'named before approving'
    );
    assert.match(await laptop.engine.approveDevice(typed), /Phone/);
    assert.equal(await phone.engine.checkPairing(), true);
    assert.equal(phone.engine.status, 'ready');
  }
  await assert.rejects(
    laptop.engine.approveDevice('0000-0000-0000-0000-0000-0000'),
    /no new device/
  );
});

test('unlocking with the recovery code, and replacing it', opts, async () => {
  const {device: laptop, username, code} = await signedUp('owner');
  const phone = await lockedDevice(username);
  await assert.rejects(
    phone.engine.unlockWithRecoveryCode(laptop.engine.newRecoveryCode()),
    /is not correct/
  );
  await phone.engine.unlockWithRecoveryCode(code.toLowerCase());
  assert.equal(phone.engine.status, 'ready');

  await laptop.engine.reauth(PASSWORD);
  const fresh = await laptop.engine.replaceRecoveryCode();
  const tablet = await lockedDevice(username, 'Tablet');
  await assert.rejects(
    tablet.engine.unlockWithRecoveryCode(code),
    /is not correct/,
    'the old code no longer works'
  );
  await tablet.engine.unlockWithRecoveryCode(fresh);
  await tablet.engine.reauth(PASSWORD);
  assert.equal(
    tablet.engine.recoveryCode(),
    fresh,
    'and the bundle holds the new one'
  );
});

test(
  'revoking a device: just signing out, and lost or stolen (D7)',
  opts,
  async () => {
    const {earner, ws} = await household();
    const member = await join(earner.device, ws, 'spender');
    const phone = await Device.create();
    await phone.engine.signIn({
      username: earner.username,
      password: PASSWORD,
      deviceName: 'Phone',
    });
    const tablet = await Device.create();
    await tablet.engine.signIn({
      username: earner.username,
      password: PASSWORD,
      deviceName: 'Tablet',
    });
    // This device is not lost.
    // It continues to work after the earner replaces the keys.
    const desktop = await Device.create();
    await desktop.engine.signIn({
      username: earner.username,
      password: PASSWORD,
      deviceName: 'Desktop',
    });

    await earner.device.engine.reauth(PASSWORD);
    const ids = Object.fromEntries(
      (await earner.device.engine.devices()).map(d => [d.name, d.id])
    );
    assert.equal(
      await earner.device.engine.revokeDevice(ids.Phone, false),
      null
    );
    await assert.rejects(phone.engine.syncAll(), /signed out/);
    assert.equal(
      phone.engine.status,
      'signed_out',
      'revoked: the phone wiped its copy'
    );

    const code = await earner.device.engine.revokeDevice(
      ids.Tablet,
      true,
      PASSWORD
    );
    assert.ok(code, 'lost: new keys, and a new recovery code to show');
    await assert.rejects(tablet.engine.syncAll(), /signed out/);
    assert.equal(earner.device.engine.workspaceProblems(ws).status, 'ok');
    await earner.device.engine.renameWorkspace(ws, 'After the theft');
    await member.device.engine.syncAll();
    const [, w] = await member.device.engine.listWorkspaces();
    assert.deepEqual(
      [w.status, w.name],
      ['ok', 'After the theft'],
      'the other member follows the replaced keys and the rotation'
    );

    // The desktop has the household open, and gets the next change live.
    // The desktop finds that its keys are replaced.
    // It locks, and it does not call the rotated key planted.
    // Then the desktop unlocks again (here with the password).
    // Then it continues to read.
    await desktop.engine.sync(ws);
    assert.equal(desktop.engine.status, 'locked');
    assert.equal(desktop.engine.workspaceProblems(ws).status, 'ok');
    assert.equal(
      await desktop.engine.signIn({
        username: earner.username,
        password: PASSWORD,
        deviceName: 'Desktop',
      }),
      'ready'
    );
    const [, d] = await desktop.engine.listWorkspaces();
    assert.deepEqual([d.status, d.name], ['ok', 'After the theft']);
    // The certificate of the desktop went with the old key (review B.1.2).
    // When the new key signs the certificate again, the changes of the desktop
    // count.
    await desktop.engine.syncAll();
    const cert = (await desktop.engine['open'](ws)).state.devices.get(
      wire.hex(f.uuidBytes(ids.Desktop))
    );
    assert.deepEqual(
      [cert?.revoked, cert?.replaced],
      [false, false],
      'certified again'
    );
    await desktop.engine.renameWorkspace(ws, 'From the desktop');
    await earner.device.engine.syncAll();
    assert.equal(
      (await earner.device.engine.listWorkspaces())[1].name,
      'From the desktop'
    );

    // The stolen tablet signs in again (it knows the password).
    // It is a new device, and the new keys unlock it.
    assert.equal(
      await tablet.engine.signIn({
        username: earner.username,
        password: PASSWORD,
        deviceName: 'Tablet again',
      }),
      'ready'
    );
  }
);

test(
  'a lost-device key replacement that fails halfway finishes when tried again',
  opts,
  async () => {
    const {earner, ws} = await household();
    const member = await join(earner.device, ws, 'viewer');
    const tablet = await Device.create();
    await tablet.engine.signIn({
      username: earner.username,
      password: PASSWORD,
      deviceName: 'Tablet',
    });
    await earner.device.engine.reauth(PASSWORD);
    const tabletId = (await earner.device.engine.devices()).find(
      d => d.name === 'Tablet'
    )!.id;
    await assert.rejects(
      earner.device.engine.revokeDevice(tabletId, true, 'not the password')
    );
    assert.ok(
      !earner.device.posts.some(p => p.path.endsWith('/revoke')),
      'a wrong password changes nothing'
    );
    earner.device.failOnce = /\/account\/keys$/;
    await assert.rejects(
      earner.device.engine.revokeDevice(tabletId, true, PASSWORD),
      /offline/
    );
    const half = (await earner.device.engine.devices()).find(
      d => d.name === 'Tablet'
    );
    assert.equal(
      half?.unfinished,
      'lost',
      'listed, to finish, though the server no longer lists it'
    );
    earner.device.refuseOnce = /\/revoke$/;
    await assert.rejects(
      earner.device.engine.revokeDevice(tabletId, true, PASSWORD),
      /Type your password again first/
    );
    assert.equal(
      (await earner.device.engine.devices()).find(d => d.name === 'Tablet')
        ?.unfinished,
      'lost',
      'a refused retry keeps it'
    );
    const code = await earner.device.engine.revokeDevice(
      tabletId,
      true,
      PASSWORD
    );
    assert.ok(code);
    assert.ok(
      !(await earner.device.engine.devices()).some(d => d.name === 'Tablet'),
      'finished'
    );
    await earner.device.engine.renameWorkspace(ws, 'Finished');
    for (const d of [earner.device, member.device]) {
      await d.engine.syncAll();
      const w = (await d.engine.listWorkspaces()).find(x => x.id === ws)!;
      assert.deepEqual([w.status, w.name], ['ok', 'Finished']);
    }
    // The recovery code that `revokeDevice` gave is the code that the
    // account has now.
    const phone = await lockedDevice(earner.username);
    await phone.engine.unlockWithRecoveryCode(code!);
  }
);

test(
  'a sign-out the server refuses leaves nothing to finish',
  opts,
  async () => {
    const {device: laptop, username} = await signedUp('owner');
    const phone = await Device.create();
    await phone.engine.signIn({
      username,
      password: PASSWORD,
      deviceName: 'Phone',
    });
    const phoneId = (await laptop.engine.devices()).find(
      d => d.name === 'Phone'
    )!.id;
    laptop.refuseOnce = /\/revoke$/;
    await assert.rejects(
      laptop.engine.revokeDevice(phoneId, false),
      /Type your password again first/
    );
    const listed = (await laptop.engine.devices()).find(
      d => d.name === 'Phone'
    );
    assert.deepEqual(
      [listed?.unfinished, listed?.id],
      [undefined, phoneId],
      'listed as before, with Sign out and Report lost'
    );
  }
);

test(
  "live updates: another member's change arrives without asking",
  opts,
  async () => {
    const {earner, ws} = await household();
    const joiner = await join(earner.device, ws, 'spender');
    const stop = new AbortController();
    const seen = new Promise<void>(resolve => {
      joiner.device.engine.on(e => {
        if (e.type === 'workspace' && e.id === ws) {
          void joiner.device.engine
            .listWorkspaces()
            .then(l => l[1]?.name === 'Live' && resolve());
        }
      });
    });
    const listening = joiner.device.engine.live(stop.signal).catch(() => {});
    await new Promise(r => setTimeout(r, 300));
    await earner.device.engine.renameWorkspace(ws, 'Live');
    await seen;
    stop.abort();
    await listening;
  }
);

test(
  "accounts: an earner adds, edits, closes, reopens and deletes them; others see it; spenders and offline devices can't",
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    const day = '2026-12-01';
    const personal = (await e.listWorkspaces()).find(
      w => w.kind === 'personal'
    )!;
    // The personal workspace has no record of its own at this time.
    // This step makes one.
    await e.setMainCurrency(personal.id, 'USD');
    assert.deepEqual(
      [
        (await e.listWorkspaces()).find(w => w.id === personal.id)!.currency,
        personal.name,
      ],
      ['USD', null]
    );
    await e.setMainCurrency(ws, 'INR');
    const savings = await e.addAccount(ws, {
      name: 'Joint savings',
      type: 'savings',
      currency: 'INR',
      opening: 12000000,
      opened: day,
    });
    await e.addAccount(ws, {
      name: 'Home card',
      type: 'card',
      currency: 'INR',
      opening: -1240000,
      opened: day,
    });
    const gold = await e.addAccount(ws, {
      name: 'Gold coins',
      type: 'own',
      own_type: 'Gold',
      owed: false,
      currency: 'INR',
      opening: 6000000,
      opened: day,
    });
    assert.deepEqual(
      (await e.accounts(ws)).map(a => [a.name, a.side, a.balance, a.minor]),
      [
        ['Joint savings', 'held', 12000000, 2],
        ['Home card', 'owed', -1240000, 2],
        ['Gold coins', 'held', 6000000, 2],
      ]
    );

    await assert.rejects(e.closeAccount(ws, savings), /zero balance/);
    await e.editAccount(ws, savings, {name: 'Old savings', opening: 0});
    await e.closeAccount(ws, savings);
    await assert.rejects(
      e.editAccount(ws, savings, {currency: 'USD'}),
      /fixed_field/,
      'the currency never changes'
    );

    const spender = await join(earner.device, ws, 'spender');
    const s = spender.device.engine;
    await s.syncAll();
    assert.equal(
      (await s.listWorkspaces()).find(w => w.id === ws)!.currency,
      'INR'
    );
    assert.deepEqual(
      (await s.accounts(ws)).map(a => [a.name, a.closed]),
      [
        ['Old savings', true],
        ['Home card', false],
        ['Gold coins', false],
      ]
    );
    await assert.rejects(
      s.addAccount(ws, {
        name: 'Mine',
        type: 'cash',
        currency: 'INR',
        opening: 0,
        opened: day,
      }),
      /role does not let you do this/
    );

    await e.reopenAccount(ws, savings);
    await e.deleteAccount(ws, gold);
    await s.syncAll();
    assert.deepEqual(
      (await s.accounts(ws)).map(a => [a.name, a.closed]),
      [
        ['Old savings', false],
        ['Home card', false],
      ]
    );

    earner.device.offline = true;
    // The engine sees that the device is offline.
    await e.syncAll().catch(() => {});
    await assert.rejects(
      e.addAccount(ws, {
        name: 'Cash',
        type: 'cash',
        currency: 'INR',
        opening: 0,
        opened: day,
      }),
      {code: 'offline'}
    );
  }
);

test(
  'loans: one taken and one given, with terms; a part-payment; the terms changed from an EMI; a loan stays a loan',
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    await e.setMainCurrency(ws, 'INR');
    const terms = [
      {
        from: 1,
        rate: 90000,
        rate_per: 'y',
        every: 1,
        every_unit: 'm',
        split: 'p',
        emi: 1245501,
        emis: 60,
      },
    ];
    const savings = await e.addAccount(ws, {
      name: 'Joint savings',
      type: 'savings',
      currency: 'INR',
      opening: 100000000,
      opened: '2026-01-01',
    });
    const car = await e.addAccount(ws, {
      name: 'Car loan',
      type: 'loan_taken',
      currency: 'INR',
      opening: -60000000,
      opened: '2026-01-01',
      principal: 60000000,
      first_emi: '2026-01-05',
      terms,
    });
    const lent = await e.addAccount(ws, {
      name: 'Lent to Friend',
      type: 'loan_given',
      lent_to: 'Friend',
      currency: 'INR',
      opening: 5000000,
      opened: '2026-01-01',
      principal: 5000000,
      terms: [],
    });
    await assert.rejects(
      e.addAccount(ws, {
        name: 'No amount',
        type: 'loan_taken',
        currency: 'INR',
        opening: 0,
        opened: '2026-01-01',
        terms: [],
      }),
      /missing_field/
    );
    await assert.rejects(
      e.addAccount(ws, {
        name: 'Who',
        type: 'loan_taken',
        lent_to: 'Friend',
        currency: 'INR',
        opening: 0,
        opened: '2026-01-01',
        principal: 1,
      }),
      /bad_field/
    );
    await assert.rejects(
      e.addAccount(ws, {
        name: 'Cash',
        type: 'cash',
        currency: 'INR',
        opening: 0,
        opened: '2026-01-01',
        principal: 1,
      }),
      /bad_field/
    );

    await e.addEntry(ws, 'transfer', {
      from: savings,
      to: car,
      amount: 5000000,
      date: '2026-06-20',
    }); // A payment of a part of the loan.
    await e.addEntry(ws, 'transfer', {
      from: lent,
      to: savings,
      amount: 1000000,
      date: '2026-07-01',
    }); // Money that comes back.
    assert.deepEqual(
      (await e.accounts(ws)).map(a => [a.name, a.side, a.balance]),
      [
        ['Joint savings', 'held', 96000000],
        ['Car loan', 'owed', -55000000],
        ['Lent to Friend', 'held', 4000000],
      ]
    );
    assert.deepEqual(
      (await e.accountEntries(ws, car)).map(x => [x.date, x.moved]),
      [['2026-06-20', 5000000]]
    );

    const changed = [
      terms[0],
      {
        from: 13,
        rate: 87500,
        rate_per: 'y',
        every: 1,
        every_unit: 'm',
        split: 'p',
        emi: 1230000,
        emis: 48,
      },
    ];
    await e.editAccount(ws, car, {terms: changed});
    await assert.rejects(
      e.editAccount(ws, car, {type: 'loan_given'}),
      /bad_field/,
      'a loan stays the loan it was'
    );
    await assert.rejects(
      e.editAccount(ws, savings, {type: 'loan_taken', principal: 1}),
      /bad_field/,
      "an account doesn't become a loan"
    );
    await assert.rejects(
      e.editAccount(ws, car, {terms: [{...terms[0], from: 2}]}),
      /bad_field/,
      'the first terms start at EMI 1'
    );

    const other = await join(earner.device, ws, 'earner');
    await other.device.engine.syncAll();
    const seen = (await other.device.engine.accounts(ws)).find(
      a => a.id === car
    )!;
    assert.deepEqual(
      [seen.principal, seen.first_emi, seen.terms],
      [60000000, '2026-01-05', changed]
    );
    assert.equal(
      (await other.device.engine.accounts(ws)).find(a => a.id === lent)!
        .lent_to,
      'Friend'
    );
  }
);

test(
  "entries: a spender's transfer, an earner's income, edits and deletes others see and are told of; closed accounts and accounts with entries",
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    const day = '2026-12-01';
    await e.setMainCurrency(ws, 'INR');
    const savings = await e.addAccount(ws, {
      name: 'Joint savings',
      type: 'savings',
      currency: 'INR',
      opening: 12000000,
      opened: day,
    });
    const cash = await e.addAccount(ws, {
      name: 'Cash in hand',
      type: 'cash',
      currency: 'INR',
      opening: 0,
      opened: day,
    });
    const travel = await e.addAccount(ws, {
      name: 'Travel card',
      type: 'wallet',
      currency: 'USD',
      opening: 0,
      opened: day,
    });
    const spender = await join(earner.device, ws, 'spender');
    const s = spender.device.engine;
    await s.syncAll();
    const [earnerId, spenderId] = [userHex(e.whoami()), userHex(s.whoami())];

    const t = await s.addEntry(ws, 'transfer', {
      from: savings,
      to: cash,
      amount: 150000,
      date: '2026-12-13',
      note: 'For the week',
    });
    await assert.rejects(
      s.addEntry(ws, 'income', {
        account: savings,
        amount: 100,
        kind: 'salary',
        whose: spenderId,
        date: '2026-12-13',
      }),
      /role does not let you do this/
    );
    await e.syncAll();
    await e.addEntry(ws, 'income', {
      account: savings,
      amount: 8500000,
      kind: 'salary',
      whose: earnerId,
      date: '2026-12-09',
    });
    await assert.rejects(
      e.addEntry(ws, 'transfer', {
        from: savings,
        to: travel,
        amount: 1670000,
        date: '2026-12-12',
      }),
      /missing_field/,
      'two currencies: both amounts'
    );
    await e.addEntry(ws, 'transfer', {
      from: savings,
      to: travel,
      amount: 1670000,
      amount_to: 20000,
      date: '2026-12-12',
    });
    await assert.rejects(
      e.addEntry(ws, 'transfer', {
        from: savings,
        to: cash,
        amount: 100,
        date: '2026-11-30',
      }),
      /before_start/
    );
    await assert.rejects(
      e.addEntry(ws, 'transfer', {
        from: cash,
        to: cash,
        amount: 100,
        date: '2026-12-13',
      }),
      /same_account/
    );
    /**
     * Get the name, the balance and the `hasEntries` value of each account.
     *
     * @param engine - The engine to read.
     * @returns For each account: the name, the balance, and true if the account
     *   has entries.
     */
    const balances = async (engine: typeof e) =>
      (await engine.accounts(ws)).map(a => [a.name, a.balance, a.hasEntries]);
    assert.deepEqual(await balances(e), [
      ['Joint savings', 18680000, true],
      ['Cash in hand', 150000, true],
      ['Travel card', 20000, true],
    ]);
    await assert.rejects(e.deleteAccount(ws, cash), /has_entries/);
    await assert.rejects(e.closeAccount(ws, cash), /zero balance/);

    await e.editEntry(ws, 'transfer', t, {amount: 200000});
    await s.syncAll();
    const changed = (await s.notifications()).find(
      n => n.kind === 'entry-changed'
    );
    assert.deepEqual(
      [
        changed?.entityType,
        changed?.by,
        changed?.entry?.fromName,
        changed?.entry?.toName,
      ],
      ['transfer', earnerId, 'Joint savings', 'Cash in hand']
    );
    assert.deepEqual(
      [changed?.byName, changed?.byIsUsername],
      [e.whoami()!.username, false],
      'their own signed name'
    );
    const log = await s.log(ws);
    assert.deepEqual(
      [
        log.rows[0].type,
        log.rows[0].action,
        log.rows[0].was!.amount,
        log.rows[0].fields!.amount,
        log.rows[0].addedBy,
      ],
      ['transfer', 'update', 150000, 200000, spenderId]
    );
    assert.ok(
      log.rows.some(
        r =>
          r.type === 'member' &&
          r.action === 'join' &&
          r.member === spenderId &&
          r.role === 'spender'
      )
    );
    assert.deepEqual(
      log.names[earnerId],
      {name: e.whoami()!.username, username: false},
      'their own name, signed when they made the household'
    );

    // Devices and the Log accept a `create` for an entry that is already there.
    // But they ignore it.
    await s.write(ws, 'transfer', wire.fromHex(t), 'create', {
      from: wire.fromHex(cash),
      to: wire.fromHex(savings),
      amount: 99,
      date: '2026-12-13',
    });
    await e.syncAll();
    const again = (await e.log(ws)).rows.filter(r => r.id === t);
    assert.deepEqual(
      again.map(r => r.action),
      ['update', 'create'],
      "the second create isn't a row"
    );
    assert.equal(
      again[0].now!.amount,
      200000,
      "and doesn't change what the entry opens with"
    );

    await e.deleteEntry(ws, 'transfer', t);
    await s.syncAll();
    assert.ok((await s.notifications()).some(n => n.kind === 'entry-deleted'));
    assert.deepEqual(await balances(s), [
      ['Joint savings', 18830000, true],
      ['Cash in hand', 0, false],
      ['Travel card', 20000, true],
    ]);

    // Restore (version 15): the entry comes back as it was.
    // The member who added the entry gets a notification.
    await assert.rejects(
      e.restore(ws, 'account', savings),
      /not_restorable/,
      "an account isn't restored"
    );
    await e.editAccount(ws, cash, {name: 'Wallet'});
    await e.restore(ws, 'transfer', t);
    await assert.rejects(e.restore(ws, 'transfer', t), /not_deleted/);
    await s.syncAll();
    assert.ok((await s.notifications()).some(n => n.kind === 'entry-restored'));
    assert.deepEqual(
      await balances(s),
      [
        ['Joint savings', 18630000, true],
        ['Wallet', 200000, true],
        ['Travel card', 20000, true],
      ],
      'its amount as last changed'
    );
    const h = await s.history(ws, 'transfer', t);
    assert.deepEqual(
      h.changes.map(c => [c.action, c.by]),
      [
        ['create', spenderId],
        ['update', earnerId],
        ['delete', earnerId],
        ['restore', earnerId],
      ],
      "the ignored create isn't there"
    );
    assert.deepEqual(h.changes[1].fields, [
      {field: 'amount', from: '₹1,500.00', to: '₹2,000.00'},
    ]);
    assert.ok(
      h.changes[0].fields.some(
        x => x.field === 'to' && x.to === 'Cash in hand'
      ),
      'the name it had then (2b)'
    );
    assert.equal(h.deleted, false);
    assert.ok(
      (await s.log(ws)).rows.some(r => r.id === t && r.action === 'restore')
    );
    await e.deleteEntry(ws, 'transfer', t);
    await e.syncAll();
    await s.syncAll();
    assert.equal((await s.history(ws, 'transfer', t)).deleted, true);
    await e.closeAccount(ws, cash);
    await assert.rejects(
      e.addEntry(ws, 'transfer', {
        from: savings,
        to: cash,
        amount: 100,
        date: '2026-12-14',
      }),
      /account_closed/
    );
    assert.deepEqual(
      (await e.accountEntries(ws, savings)).map(r => [r.type, r.moved, r.date]),
      [
        ['transfer', -1670000, '2026-12-12'],
        ['income', 8500000, '2026-12-09'],
      ]
    );
    assert.equal(
      (await e.notifications()).filter(n => n.kind.startsWith('entry-')).length,
      0,
      'your own changes tell nobody'
    );
  }
);

test(
  "budget heads: groups, heads, moves; a spender's spend works offline and shows at once; Books' sum; going over; a used head",
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    const day = '2026-12-01';
    await e.setMainCurrency(ws, 'INR');
    const savings = await e.addAccount(ws, {
      name: 'Joint savings',
      type: 'savings',
      currency: 'INR',
      opening: 12000000,
      opened: day,
    });
    const travel = await e.addAccount(ws, {
      name: 'Travel card',
      type: 'wallet',
      currency: 'USD',
      opening: 50000,
      opened: day,
    });
    const terms = [
      {
        from: 1,
        rate: 90000,
        rate_per: 'y',
        every: 1,
        every_unit: 'm',
        split: 'p',
        emi: 1245501,
        emis: 60,
      },
    ];
    const car = await e.addAccount(ws, {
      name: 'Car loan',
      type: 'loan_taken',
      currency: 'INR',
      opening: -60000000,
      opened: day,
      principal: 60000000,
      first_emi: '2026-12-05',
      terms,
    });
    const spender = await join(earner.device, ws, 'spender');
    const s = spender.device.engine;
    await s.syncAll();
    const [earnerId, spenderId] = [userHex(e.whoami()), userHex(s.whoami())];

    const food = await e.addGroup(ws, 'Food', 'red');
    const head = {
      name: 'Groceries',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 800000,
      from: day,
    };
    // The month from 30 Nov, with the month's day set to the 31st.
    const T = '2026-12-16';
    await assert.rejects(
      e.addHead(ws, head),
      /no_month_day/,
      "the month's day comes with the first head"
    );
    await e.setMonthDay(ws, 31);
    await assert.rejects(e.setMonthDay(ws, 1), /already_set/);
    await assert.rejects(
      e.addHead(ws, head),
      /no_ratio/,
      "two members: Home's ratio too"
    );
    await e.setRatio(ws, '2026-12-01', [
      {member: earnerId, part: 6000},
      {member: spenderId, part: 4000},
    ]);
    const groceries = await e.addHead(ws, head);
    const tripHead = {
      name: 'Trip',
      group: food,
      currency: 'USD',
      kind: 'target',
      target: 100000,
      by: '2027-06-30',
      refill: true,
      from: day,
    };
    await assert.rejects(
      e.addHead(ws, tripHead),
      /missing_field/,
      'dollars: its amount in rupees too'
    );
    const trip = await e.addHead(ws, {...tripHead, amount_main: 8500000});
    await assert.rejects(
      s.addHead(ws, {...head, name: 'Mine'}),
      /role does not let you do this/
    );
    await e.addMove(ws, {to: groceries, amount: 800000, date: '2026-12-02'});
    await e.addMove(ws, {
      to: trip,
      amount: 20000,
      amount_main: 1700000,
      date: '2026-12-02',
    });
    await assert.rejects(
      e.addMove(ws, {
        from: groceries,
        to: trip,
        amount: 100,
        date: '2026-12-02',
      }),
      /bad_field/,
      'two currencies'
    );
    await e.addEntry(ws, 'transfer', {
      from: savings,
      to: car,
      amount: 1245501,
      date: '2026-12-05',
    });
    /**
     * Get the sums of the budget for the month of `T`.
     *
     * @param engine - The engine to read.
     * @returns The sums for each currency.
     */
    const sums = async (engine: typeof e) => (await engine.budget(ws, T)).sums;
    // Each head has its money for the month.
    // One head gets ₹8,000.00.
    // The other head gets $1,000.00 over the 7 months to the month named June,
    // rounded up.
    assert.deepEqual(
      await sums(e),
      {
        INR: {
          inAccounts: 12000000,
          heads: 1600000,
          notYetGiven: 10400000,
          loans: true,
        },
        USD: {
          inAccounts: 50000,
          heads: 34286,
          notYetGiven: 15714,
          loans: false,
        },
      },
      'the loan counts from the day it was added: paying it leaves the sum as it was'
    );
    const month = (await e.budget(ws, T)).month;
    assert.deepEqual(
      [month!.start, month!.name, month!.next, month!.n, month!.of],
      ['2026-11-30', '2026-12', '2027-01', 17, 31]
    );

    // The spender is offline.
    // The spend and its edit show on all the screens immediately.
    // Then the device sends them in sequence.
    await s.syncAll();
    spender.device.offline = true;
    await s.syncAll().catch(() => {});
    const spend = await s.addEntry(ws, 'spend', {
      account: savings,
      head: groceries,
      amount: 125000,
      date: '2026-12-13',
      note: 'Weekly vegetables',
    });
    await s.editEntry(ws, 'spend', spend, {note: 'Vegetables'});
    await assert.rejects(
      s.addMove(ws, {to: groceries, amount: 1, date: '2026-12-13'}),
      {code: 'offline'}
    );
    const mine = (await s.budget(ws, T)).heads.find(h => h.id === groceries);
    assert.deepEqual(
      [mine!.month.spent, mine!.balance, mine!.used],
      [125000, 1475000, true]
    );
    assert.deepEqual(
      (await s.budget(ws, T)).recent,
      [groceries],
      "the spend form's chips: an unsent spend counts"
    );
    assert.equal(
      (await s.accounts(ws)).find(a => a.id === savings)!.balance,
      12000000 - 1245501 - 125000
    );
    const waiting = (await s.log(ws)).rows.filter(r => r.unsent);
    assert.deepEqual(
      waiting.map(r => [r.type, r.action, r.fields?.note]),
      [
        ['spend', 'update', 'Vegetables'],
        ['spend', 'create', 'Weekly vegetables'],
      ]
    );
    assert.equal(
      (await s.accountEntries(ws, savings)).find(r => r.id === spend)!.unsent,
      true
    );
    spender.device.offline = false;
    await s.syncAll();
    assert.deepEqual(
      (await s.log(ws)).rows.filter(r => r.unsent),
      [],
      'sent'
    );
    await e.syncAll();
    const seen = (await e.log(ws)).rows.filter(r => r.id === spend);
    assert.deepEqual(
      seen.map(r => [r.action, r.by]),
      [
        ['update', spenderId],
        ['create', spenderId],
      ]
    );
    assert.deepEqual(
      (await e.budget(ws, T)).recent,
      [],
      "another member's spends aren't yours"
    );

    // A spend in dollars on a head in rupees: the amount that is not yet given
    // changes in the two currencies.
    await e.addEntry(ws, 'spend', {
      account: travel,
      head: groceries,
      amount: 4200,
      amount_head: 352000,
      date: '2026-12-14',
    });
    assert.deepEqual(await sums(e), {
      INR: {
        inAccounts: 11875000,
        heads: 1123000,
        notYetGiven: 10752000,
        loans: true,
      },
      USD: {inAccounts: 45800, heads: 34286, notYetGiven: 11514, loans: false},
    });
    const refund = await e.addEntry(ws, 'refund', {
      account: savings,
      head: groceries,
      amount: 3000,
      date: '2026-12-14',
      note: 'Spoilt milk',
    });
    await e.addEntry(ws, 'spend', {
      account: savings,
      head: groceries,
      amount: 1200000,
      date: '2026-12-15',
    });
    const over = (await e.log(ws, T)).rows.filter(r => r.type === 'over');
    assert.deepEqual(
      over.map(r => [r.fields?.head, r.fields?.amount, r.by]),
      [[groceries, 74000, null]],
      'one row, when the month drops below zero'
    );
    await e.deleteEntry(ws, 'refund', refund);
    assert.equal(
      (await e.log(ws, T)).rows.filter(r => r.type === 'over').length,
      1,
      'already over that month: no new row'
    );
    assert.equal(
      (await e.budget(ws, T)).heads.find(h => h.id === groceries)!.balance,
      -77000
    );

    // A used head: its group and name change immediately (17a).
    // Its money changes only through a draft, and the head stays.
    // A group that has heads also stays.
    const drinks = await e.addGroup(ws, 'Drinks', 'teal');
    await assert.rejects(e.editHead(ws, groceries, {amount: 1}), /head_used/);
    await e.editHead(ws, groceries, {name: 'Food shopping'});
    await e.editHead(ws, groceries, {name: 'Groceries', group: drinks});
    await assert.rejects(e.deleteHead(ws, groceries), /head_used/);
    await assert.rejects(e.deleteGroup(ws, drinks), /has_heads/);
    await assert.rejects(
      e.editHead(ws, trip, {kind: 'monthly', amount: 5000}),
      /head_used/,
      'a move names it'
    );
    await e.syncAll();
    await s.syncAll();
    const budget = await s.budget(ws, T);
    assert.deepEqual(
      budget.groups.map(g => [g.name, g.heads.map(h => h.name)]),
      [
        ['Food', ['Trip']],
        ['Drinks', ['Groceries']],
      ]
    );
    assert.deepEqual([budget.monthDay, budget.ratio.length], [31, 1]);

    await e.editEntry(ws, 'spend', spend, {amount: 130000});
    await s.syncAll();
    const told = (await s.notifications()).find(
      n => n.kind === 'entry-changed'
    );
    assert.deepEqual(
      [told?.entityType, told?.entry?.headName, told?.entry?.accountName],
      ['spend', 'Groceries', 'Joint savings']
    );
  }
);

test(
  "a target: waits for a choice once reached, answered offline into next month's draft, counted once that's live",
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const goals = await e.addGroup(ws, 'Long-term', 'teal');
    const trip = await e.addHead(ws, {
      name: 'Trip',
      group: goals,
      currency: 'INR',
      kind: 'target',
      target: 100000,
      by: '2027-06-30',
      refill: true,
      from: '2026-12-01',
    });
    await e.addMove(ws, {to: trip, amount: 100000, date: '2026-12-02'});
    const jan = '2027-01-05';
    const b = await e.budget(ws, jan);
    assert.deepEqual(
      b.heads[0].months.map(m => [m.given, m.state]),
      [
        [14286, 'saving'],
        [0, 'waiting'],
      ],
      "December's share of 7 months, then reached"
    );
    assert.deepEqual(
      b.waiting.map(w => [w.head, w.start, w.ask]),
      [[trip, '2027-01-01', 'reached']]
    );
    earner.device.offline = true;
    await assert.rejects(
      e.answerTarget(
        ws,
        trip,
        {month: '2027-01-01', choice: 'pause'},
        '2026-12-20'
      ),
      /answered that first/,
      'not asked yet in December'
    );
    const draft = await e.answerTarget(
      ws,
      trip,
      {month: '2027-01-01', choice: 'pause'},
      jan
    );
    const now = await e.budget(ws, jan);
    assert.deepEqual(
      [now.waiting, now.heads[0].month.state, now.heads[0].answeredIn?.name],
      [[], 'waiting', '2027-02'],
      'not asked again; January gets nothing (1b)'
    );
    await assert.rejects(
      e.answerTarget(ws, trip, {month: '2027-01-01', choice: 'stop'}, jan),
      /answered that first/
    );
    await assert.rejects(
      e.makeLive(ws, draft, jan),
      /offline/,
      'making it live needs a connection'
    );
    earner.device.offline = false;
    await e.syncAll();
    await e.makeLive(ws, draft, jan);
    await e.syncAll();
    const feb = (await e.budget(ws, '2027-02-05')).heads[0].months.map(m => [
      m.start,
      m.given,
      m.state,
    ]);
    assert.deepEqual(
      [feb, e.attention()],
      [
        [
          ['2026-12-01', 14286, 'saving'],
          ['2027-01-01', 0, 'waiting'],
          ['2027-02-01', 0, 'reached'],
        ],
        [],
      ]
    );
  }
);

test(
  "income: set once, the check's figures with amounts in rupees, an ended month's leftover answered offline, and a second answer refused",
  opts,
  async () => {
    const {device} = await signedUp('earner');
    const e = device.engine;
    const ws = (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id;
    const me = readers.str(e.whoami()!.userId).replaceAll('-', '');
    const day = '2026-11-01';
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const salary = await e.addAccount(ws, {
      name: 'Salary account',
      type: 'current',
      currency: 'INR',
      opening: 0,
      opened: day,
    });
    const savings = await e.addAccount(ws, {
      name: 'Savings',
      type: 'savings',
      currency: 'INR',
      opening: 0,
      opened: day,
    });
    const card = await e.addAccount(ws, {
      name: 'Card',
      type: 'card',
      currency: 'INR',
      opening: 0,
      opened: day,
    });
    const dollars = await e.addAccount(ws, {
      name: 'Dollar account',
      type: 'savings',
      currency: 'USD',
      opening: 0,
      opened: day,
    });
    const g = await e.addGroup(ws, 'Everyday', 'red');
    const groceries = await e.addHead(ws, {
      name: 'Groceries',
      group: g,
      currency: 'INR',
      kind: 'monthly',
      amount: 1500000,
      from: day,
    });
    await e.addHead(ws, {
      name: 'Cloud storage',
      group: g,
      currency: 'USD',
      kind: 'monthly',
      amount: 1000,
      amount_main: 85000,
      from: day,
    }); // $10.00 = ₹850.00
    const nov = '2026-11-20';
    assert.equal((await e.budget(ws, nov)).income, null, 'not set yet');
    await e.setExpected(ws, day, 12000000);
    await assert.rejects(
      e.setExpected(ws, day, 13000000),
      /already_set/,
      'set once'
    );
    await e.addEntry(ws, 'income', {
      account: salary,
      amount: 10000000,
      kind: 'salary',
      whose: me,
      date: day,
    });
    await assert.rejects(
      e.addEntry(ws, 'income', {
        account: dollars,
        amount: 10000,
        kind: 'other',
        whose: me,
        date: '2026-11-15',
      }),
      /missing_field/,
      'dollars: in rupees too'
    );
    await e.addEntry(ws, 'income', {
      account: dollars,
      amount: 10000,
      amount_main: 850000,
      kind: 'other',
      whose: me,
      date: '2026-11-15',
    });
    await e.addMove(ws, {to: groceries, amount: 100000, date: nov});
    const given = 1500000 + 85000 + 100000;
    assert.deepEqual((await e.budget(ws, nov)).income!.month, {
      start: day,
      name: '2026-11',
      expected: 12000000,
      given,
      cameIn: 10850000,
      days: [day, '2026-11-15'],
    });
    const dec = '2026-12-03';
    const b = await e.budget(ws, dec);
    assert.deepEqual(
      b.income!.waiting,
      [{start: day, name: '2026-11', amount: 10850000 - given}],
      'what came in less what budget heads got'
    );
    assert.deepEqual(
      [b.income!.month.given, b.income!.month.cameIn, b.income!.month.days],
      [1585000, 0, []],
      'December so far'
    );
    await assert.rejects(
      e.write(ws, 'leftover', newEntityId(), 'create', {
        month: day,
        account: wire.fromHex(card),
      }),
      /bad_field/,
      'not a card'
    );
    device.offline = true;
    await assert.rejects(
      e.answerLeftovers(ws, [{month: '2026-12-01', account: savings}], dec),
      /answered that first/,
      "December hasn't ended"
    );
    await e.answerLeftovers(ws, [{month: day, account: savings}], dec);
    assert.deepEqual(
      (await e.budget(ws, dec)).income!.waiting,
      [],
      'answered at once, offline'
    );
    await assert.rejects(
      e.write(ws, 'leftover', newEntityId(), 'create', {
        month: day,
        account: wire.fromHex(salary),
      }),
      /already_answered/
    );
    device.offline = false;
    await e.syncAll();
    assert.deepEqual(
      [(await e.budget(ws, dec)).income!.waiting, e.attention()],
      [[], []]
    );
    const rows = (await e.log(ws, dec)).rows;
    assert.deepEqual(
      rows
        .filter(r => r.type === 'leftover')
        .map(r => [r.fields?.name, r.fields?.account]),
      [['2026-11', savings]]
    );
    assert.ok(
      rows.some(r => r.type === 'workspace' && r.changed?.includes('expected'))
    );
  }
);

test(
  "long-term money: where it's held, this month's list, a head that owes an account, closing refused, and a transfer named later",
  opts,
  async () => {
    const {device} = await signedUp('earner');
    const e = device.engine;
    const ws = (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id;
    const day = '2026-11-01';
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const salary = await e.addAccount(ws, {
      name: 'Salary account',
      type: 'current',
      currency: 'INR',
      opening: 20000000,
      opened: day,
    });
    const liquid = await e.addAccount(ws, {
      name: 'Liquid fund',
      type: 'mf',
      currency: 'INR',
      opening: 500000,
      opened: day,
    });
    const deposit = await e.addAccount(ws, {
      name: 'Laptop deposit',
      type: 'deposit',
      currency: 'INR',
      opening: 0,
      opened: day,
    });
    const card = await e.addAccount(ws, {
      name: 'Card',
      type: 'card',
      currency: 'INR',
      opening: 0,
      opened: day,
    });
    const g = await e.addGroup(ws, 'Long-term', 'violet');
    const fund = await e.addHead(ws, {
      name: 'Emergency fund',
      group: g,
      currency: 'INR',
      kind: 'yearly',
      amount: 9000000,
      from: day,
    }); // ₹7,500.00 a month
    const laptop = await e.addHead(ws, {
      name: 'Laptop',
      group: g,
      currency: 'INR',
      kind: 'years',
      amount: 7200000,
      every: 3,
      from: day,
    }); // ₹2,000.00
    const nov = '2026-11-05';
    /**
     * Read the budget on a day, with the `holding` of the two heads.
     *
     * @param today - The day. If no day is given, the day is `nov`.
     * @returns The budget, and the `holding` of the emergency fund and of
     *   Laptop.
     */
    const view = async (today = nov) => {
      const b = await e.budget(ws, today);
      /**
       * Find the `holding` of a head in the budget.
       *
       * @param id - The ID of the head.
       * @returns The `holding` of the head.
       */
      const of = (id: string) => b.heads.find(h => h.id === id)!.holding;
      return {b, fund: of(fund), laptop: of(laptop)};
    };
    let v = await view();
    assert.deepEqual(
      v.b.toMove.map(x => [x.name, x.toMove, x.into]),
      [
        ['Emergency fund', 750000, null],
        ['Laptop', 200000, null],
      ],
      'nothing held anywhere yet'
    );
    assert.equal(v.b.notMatching.length, 2);
    assert.deepEqual(
      v.fund!.accounts.map(a => a.name).toSorted(),
      ['Laptop deposit', 'Liquid fund', 'Salary account'],
      'not the card'
    );

    // Money that is already there (6b): one time for each head and account,
    // and not on a card.
    await e.addHeld(ws, {head: fund, account: liquid, amount: 500000});
    await assert.rejects(
      e.addHeld(ws, {head: fund, account: liquid, amount: 100}),
      /already_set/
    );
    await assert.rejects(
      e.addHeld(ws, {head: fund, account: card, amount: 100}),
      /bad_field/
    );
    v = await view();
    assert.deepEqual(
      [
        v.fund!.rows.map(r => [r.name, r.n]),
        v.fund!.gap,
        v.fund!.toMove,
        v.fund!.into,
      ],
      [[['Liquid fund', 500000]], 250000, 250000, liquid]
    );

    // "Record transfer" for each: the list does not show them now,
    // and they match.
    await e.addEntry(ws, 'transfer', {
      from: salary,
      to: liquid,
      amount: 250000,
      date: nov,
      head: fund,
    });
    await e.addEntry(ws, 'transfer', {
      from: salary,
      to: deposit,
      amount: 200000,
      date: nov,
      head: laptop,
    });
    v = await view();
    assert.deepEqual(
      [v.b.toMove, v.b.notMatching, v.fund!.gap, v.laptop!.gap, v.laptop!.from],
      [[], [], 0, 0, salary]
    );
    await assert.rejects(
      e.addEntry(ws, 'transfer', {
        from: salary,
        to: card,
        amount: 100,
        date: nov,
        head: g,
      }),
      /no_head/,
      "a group isn't a head"
    );

    // A spend from the Laptop deposit is more than the deposit held.
    // The Laptop head owes the deposit (13b).
    // The money for December goes back into the deposit.
    await e.addEntry(ws, 'spend', {
      account: deposit,
      head: laptop,
      amount: 300000,
      date: nov,
    });
    v = await view();
    assert.deepEqual(
      [v.laptop!.rows.map(r => r.n), v.laptop!.gap, v.laptop!.into],
      [[-100000], 0, deposit]
    );
    v = await view('2026-12-03');
    assert.deepEqual(
      [v.laptop!.gap, v.laptop!.toMove, v.laptop!.into],
      [200000, 200000, deposit],
      "December's ₹2,000.00 repays it"
    );

    // Money moved out of the liquid fund.
    // The transfer did not name the head.
    // The liquid fund cannot close (9b) until that transfer names the head
    // (16c).
    const out = await e.addEntry(ws, 'transfer', {
      from: liquid,
      to: salary,
      amount: 750000,
      date: nov,
    });
    await assert.rejects(e.closeAccount(ws, liquid), /holds_money/);
    await e.editEntry(ws, 'transfer', out, {head: fund});
    v = await view();
    assert.deepEqual(
      v.fund!.rows.map(r => [r.name, r.n]),
      [['Salary account', 750000]],
      'it moved with the money'
    );
    await e.closeAccount(ws, liquid);

    // You cannot delete a head that has money for it.
    // You can delete the money that it had at the start.
    // Then you can delete the head (12a).
    const spare = await e.addHead(ws, {
      name: 'Spare',
      group: g,
      currency: 'INR',
      kind: 'yearly',
      amount: 120000,
      from: day,
    });
    const held = await e.addHeld(ws, {
      head: spare,
      account: salary,
      amount: 100,
    });
    await assert.rejects(e.deleteHead(ws, spare), /head_used/);
    await e.deleteHeld(ws, held);
    await e.deleteHead(ws, spare);

    // After a restore, the head starts again with no money.
    // It gets money from the month after the restore.
    // It does not get money from the month when it was first added.
    await e.restore(ws, 'head', spare, nov);
    const back = (await e.budget(ws, '2026-12-03')).heads.find(
      h => h.id === spare
    );
    assert.deepEqual(
      [back!.from, back!.months[0].start, back!.months.length],
      ['2026-12-01', '2026-12-01', 1]
    );
    assert.equal(
      (await e.history(ws, 'head', spare)).changes.at(-1)!.fields[0].to,
      '2026-12-01'
    );

    const rows = (await e.log(ws, nov)).rows;
    assert.equal(
      rows.filter(r => r.type === 'held').length,
      3,
      'two added, and one of them deleted'
    );
    assert.ok(rows.some(r => r.type === 'transfer' && r.fields?.head === fund));
  }
);

test(
  "EMIs: recorded against their due EMIs, the whole amount on a head, Books' sum unchanged by the principal, one received as income, and a transfer turned into one",
  opts,
  async () => {
    const {device} = await signedUp('earner');
    const e = device.engine;
    const ws = (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id;
    const day = '2026-01-01';
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const terms: Segment[] = [
      {
        from: 1,
        rate: 90000,
        rate_per: 'y',
        every: 1,
        every_unit: 'm',
        split: 'p',
        emi: 1245501,
        emis: 60,
      },
    ];
    const savings = await e.addAccount(ws, {
      name: 'Savings',
      type: 'savings',
      currency: 'INR',
      opening: 200000000,
      opened: day,
    });
    const card = await e.addAccount(ws, {
      name: 'Card',
      type: 'card',
      currency: 'INR',
      opening: 0,
      opened: day,
    });
    const car = await e.addAccount(ws, {
      name: 'Car loan',
      type: 'loan_taken',
      currency: 'INR',
      opening: -60000000,
      opened: day,
      principal: 60000000,
      first_emi: '2026-01-05',
      terms,
    });
    const cousin = await e.addAccount(ws, {
      name: 'Lent to Cousin',
      type: 'loan_given',
      lent_to: 'Cousin',
      currency: 'INR',
      opening: 6000000,
      opened: day,
      principal: 6000000,
      first_emi: '2026-01-10',
      terms: [{...terms[0], rate: 80000, emi: 500000, emis: 13}],
    });
    const g = await e.addGroup(ws, 'Bills', 'violet');
    const head = await e.addHead(ws, {
      name: 'Car loan',
      group: g,
      currency: 'INR',
      kind: 'monthly',
      amount: 1245501,
      from: day,
    });
    await e.setExpected(ws, '2026-12-01', 10000000);

    // January to November, as given in the plan of the lender with the
    // part-payment in June.
    await e.addEntry(ws, 'transfer', {
      from: savings,
      to: car,
      amount: 5000000,
      date: '2026-06-20',
    });
    const rows = plan(
      {principal: 60000000, first_emi: '2026-01-05', terms},
      {paid: [{date: '2026-06-20', amount: 5000000}]}
    );
    for (const r of rows.slice(0, 11))
      await e.addEntry(ws, 'emi', {
        loan: car,
        account: savings,
        amount: r.emi,
        principal: r.principal,
        due: r.date,
        head,
        date: r.date,
      });
    /**
     * Find the car loan in the accounts.
     *
     * @returns The account of the car loan.
     */
    const loanNow = async () => (await e.accounts(ws)).find(a => a.id === car)!;
    assert.deepEqual(
      [(await loanNow()).balance, (await loanNow()).emiDues!.length],
      [-rows[10].left, 11],
      "what's owed falls by each principal"
    );
    await assert.rejects(
      e.addEntry(ws, 'emi', {
        loan: car,
        account: savings,
        amount: 1,
        principal: 0,
        due: rows[10].date,
        head,
        date: rows[10].date,
      }),
      /already_set/,
      'once per EMI'
    );
    await assert.rejects(
      e.addEntry(ws, 'emi', {
        loan: car,
        account: card,
        amount: 1,
        principal: 0,
        due: rows[11].date,
        head,
        date: rows[11].date,
      }),
      /bad_field/,
      'not from a card'
    );

    // The EMI for December: the full amount comes off the head and off the
    // account.
    // "Not yet given to a budget head" in Books does not change (asked
    // 2026-12-19).
    /**
     * Get the sums in rupees on 18 December.
     *
     * @returns The sums for INR.
     */
    const sums = async () => (await e.budget(ws, '2026-12-18')).sums.INR;
    const was = await sums();
    const dec = await e.addEntry(ws, 'emi', {
      loan: car,
      account: savings,
      amount: rows[11].emi,
      principal: rows[11].principal,
      due: rows[11].date,
      head,
      date: rows[11].date,
    });
    const now = await sums();
    assert.deepEqual(
      [
        was.inAccounts - now.inAccounts,
        was.heads - now.heads,
        now.notYetGiven - was.notYetGiven,
      ],
      [rows[11].emi, rows[11].emi, 0]
    );
    assert.deepEqual(
      (await e.headEntries(ws, head))
        .slice(0, 1)
        .map(x => [x.type, x.moved, x.loanName]),
      [['emi', -rows[11].emi, 'Car loan']]
    );
    assert.deepEqual(
      (await e.accountEntries(ws, savings))
        .slice(0, 1)
        .map(x => [x.type, x.moved, x.principal]),
      [['emi', -rows[11].emi, rows[11].principal]]
    );
    await e.editEntry(ws, 'emi', dec, {
      principal: rows[11].principal + 4600,
      amount: rows[11].emi,
    }); // How the lender divides the EMI (9a).
    await assert.rejects(
      e.editEntry(ws, 'emi', dec, {due: rows[12].date}),
      /fixed_field/
    );
    assert.equal((await loanNow()).balance, -(rows[11].left - 4600));

    // Money received from Cousin: the principal decreases the amount owed to
    // you. The interest is income in the check (7a).
    /**
     * Get the income that came in this month, on 18 December.
     *
     * @returns The amount that came in.
     */
    const came = async () =>
      (await e.budget(ws, '2026-12-18')).income!.month.cameIn;
    const before = await came();
    await e.addEntry(ws, 'emi', {
      loan: cousin,
      account: savings,
      amount: 500000,
      principal: 460000,
      due: '2026-12-10',
      whose: e.whoami()!.userId.replace(/-/g, ''),
      date: '2026-12-10',
    });
    assert.equal((await came()) - before, 40000);
    assert.equal(
      (await e.accounts(ws)).find(a => a.id === cousin)!.balance,
      6000000 - 460000
    );

    // "This was an EMI" (10a): the device adds the EMI first, and then it
    // deletes the transfer.
    const late = await e.addEntry(ws, 'transfer', {
      from: savings,
      to: car,
      amount: rows[12].emi,
      date: '2026-12-18',
    });
    const r = await e.emiFromTransfer(ws, late, {
      loan: car,
      account: savings,
      amount: rows[12].emi,
      principal: rows[12].principal,
      due: rows[12].date,
      head,
      date: '2026-12-18',
    });
    assert.equal(r.deleted, true);
    assert.deepEqual(
      (await e.accountEntries(ws, car)).slice(0, 1).map(x => [x.type, x.id]),
      [['emi', r.id]]
    );

    const log = (await e.log(ws, '2026-12-18')).rows;
    assert.equal(
      log.filter(x => x.type === 'emi').length,
      15,
      '13 paid, one received, one edit'
    );
  }
);

test(
  'an unsent spend: survives a lost answer and a failed pull, is sent once, lands after a key rotation, and a delete before sending follows it',
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    await e.setMainCurrency(ws, 'INR');
    const savings = await e.addAccount(ws, {
      name: 'Joint savings',
      type: 'savings',
      currency: 'INR',
      opening: 12000000,
      opened: '2026-12-01',
    });
    await e.setMonthDay(ws, 1);
    await e.setRatio(ws, '2026-12-01', [
      {
        member: readers.str(e.whoami()!.userId).replaceAll('-', ''),
        part: 10000,
      },
    ]);
    const food = await e.addGroup(ws, 'Food', 'red');
    const groceries = await e.addHead(ws, {
      name: 'Groceries',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 800000,
      from: '2026-12-01',
    });
    const spender = await join(earner.device, ws, 'spender');
    const s = spender.device.engine;
    await s.syncAll();
    /**
     * Get the money spent from the first head on 16 December.
     *
     * @returns The amount spent.
     */
    const spent = async () =>
      (await s.budget(ws, '2026-12-16')).heads[0].month.spent;
    /**
     * Count the entries that the device of the spender posted to the log.
     *
     * @returns The number of entries.
     */
    const sent = () =>
      spender.device.posts
        .filter(p => p.path.endsWith('/log'))
        .flatMap(p => p.body.entries).length;

    // The device sends the spend, and then the pull after it is not successful.
    // The spend still shows, and the device does not send it again.
    spender.device.offline = true;
    await s.syncAll().catch(() => {});
    await s.addEntry(ws, 'spend', {
      account: savings,
      head: groceries,
      amount: 125000,
      date: '2026-12-13',
    });
    spender.device.offline = false;
    let posted = false;
    spender.device.rewrite = path => {
      if (path.endsWith('/log')) posted = true;
      else if (posted && path.includes('/log?'))
        throw new TypeError('network dropped');
    };
    const before = sent();
    await s.syncAll().catch(() => {});
    assert.equal(await spent(), 125000, 'still shown');
    spender.device.rewrite = null;
    await s.syncAll();
    assert.deepEqual([await spent(), sent() - before], [125000, 1], 'once');

    // The response is lost. The log has the spend.
    // Thus the device does not send it again.
    const lost = sent();
    spender.device.rewrite = path => {
      if (path.endsWith('/log')) {
        spender.device.rewrite = null;
        throw new TypeError('answer lost');
      }
    };
    await s.addEntry(ws, 'spend', {
      account: savings,
      head: groceries,
      amount: 5000,
      date: '2026-12-13',
    }); // The device sends it immediately.
    assert.equal(await spent(), 130000, 'shown while its answer is lost');
    await s.syncAll();
    assert.deepEqual([await spent(), sent() - lost], [130000, 1]);

    // The spender writes a spend offline, and then the keys of the household
    // change. The spend still gets into the log (protocol.md, rule 3).
    // A delete in the queue behind it follows it.
    spender.device.offline = true;
    await s.syncAll().catch(() => {});
    const late = await s.addEntry(ws, 'spend', {
      account: savings,
      head: groceries,
      amount: 7000,
      date: '2026-12-14',
    });
    const gone = await s.addEntry(ws, 'spend', {
      account: savings,
      head: groceries,
      amount: 9000,
      date: '2026-12-14',
    });
    await s.deleteEntry(ws, 'spend', gone);
    assert.equal(await spent(), 137000, 'the deleted one counts for nothing');
    await e.rotate(ws);
    spender.device.offline = false;
    await s.syncAll();
    await e.syncAll();
    const rows = (await e.log(ws)).rows
      .filter(r => r.id === late || r.id === gone)
      .map(r => [r.id === late ? 'late' : 'gone', r.action]);
    assert.deepEqual(rows, [
      ['gone', 'delete'],
      ['gone', 'create'],
      ['late', 'create'],
    ]);
    assert.equal(
      (await e.budget(ws, '2026-12-16')).heads[0].month.spent,
      137000
    );
    assert.deepEqual(s.attention(), [], 'nothing refused');
  }
);

test(
  "reconciling: a first reconcile, the next one's starting point, changed since it balanced, corrections, and a spender refused",
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    await e.setMainCurrency(ws, 'INR');
    const day = '2026-12-01';
    const savings = await e.addAccount(ws, {
      name: 'Joint savings',
      type: 'savings',
      currency: 'INR',
      opening: 12000000,
      opened: day,
    });
    const cash = await e.addAccount(ws, {
      name: 'Cash in hand',
      type: 'cash',
      currency: 'INR',
      opening: 0,
      opened: day,
    });
    const me = readers.str(e.whoami()!.userId).replaceAll('-', '');
    const salary = await e.addEntry(ws, 'income', {
      account: savings,
      amount: 8500000,
      kind: 'salary',
      whose: me,
      date: '2026-12-09',
    });
    const t = await e.addEntry(ws, 'transfer', {
      from: savings,
      to: cash,
      amount: 150000,
      date: '2026-12-13',
    });
    /**
     * Get the status of the reconcile for an account.
     *
     * @param id - The ID of the account.
     * @returns The day the account balanced, true if it changed after that day,
     *   and the number of corrections.
     */
    const status = async (id: string) =>
      (({balancedOn, changedSince, corrections}) => ({
        balancedOn,
        changedSince,
        corrections: corrections.length,
      }))((await e.accounts(ws)).find(a => a.id === id)!);

    let view = await e.reconcileView(ws, savings);
    assert.deepEqual(
      [view.base, view.first, view.since, view.entries.map(x => x.id)],
      [12000000, true, day, [salary, t]],
      'first: from the starting balance'
    );
    assert.deepEqual(await status(savings), {
      balancedOn: null,
      changedSince: false,
      corrections: 0,
    });
    await e.saveReconcile(ws, savings, {
      date: '2026-12-12',
      balance: 20500000,
      ticked: [salary],
    });
    assert.deepEqual(await status(savings), {
      balancedOn: '2026-12-12',
      changedSince: false,
      corrections: 0,
    });
    view = await e.reconcileView(ws, savings);
    assert.deepEqual(
      [view.base, view.first, view.since, view.entries.map(x => x.id)],
      [20500000, false, '2026-12-12', [t]],
      'next: from what was ticked'
    );
    await e.editEntry(ws, 'income', salary, {amount: 8600000});
    assert.equal(
      (await status(savings)).changedSince,
      true,
      'a ticked entry changed'
    );
    view = await e.reconcileView(ws, savings);
    assert.equal(
      view.base,
      20600000,
      'and the next reconcile counts the change'
    );
    assert.deepEqual(
      view.changed.map(c => [
        c.change,
        'id' in c ? c.id : undefined,
        c.was,
        c.now,
        c.by,
      ]),
      [['edited', salary, 8500000, 8600000, me]],
      'and names it'
    );
    assert.equal(view.changedTotal, 100000);
    await e.editAccount(ws, savings, {opening: 12100000});
    view = await e.reconcileView(ws, savings);
    assert.deepEqual(
      view.changed
        .filter(c => c.change === 'opening')
        .map(c => [c.was, c.now, c.by]),
      [[12000000, 12100000, me]],
      'a changed starting balance names who changed it'
    );
    await e.editAccount(ws, savings, {opening: 12000000});

    const corr = await e.addEntry(ws, 'correction', {
      account: cash,
      amount: 4000,
      date: '2026-12-14',
    });
    await e.saveReconcile(ws, cash, {
      date: '2026-12-14',
      balance: 154000,
      ticked: [t, corr],
    });
    assert.deepEqual(await status(cash), {
      balancedOn: '2026-12-14',
      changedSince: false,
      corrections: 1,
    });
    await assert.rejects(
      e.editEntry(ws, 'correction', corr, {amount: 5000}),
      /fixed_field/,
      'delete it and reconcile again'
    );
    // No device accepts a tick for an entry on a different account
    // (`bad_tick`). `saveReconcile` removes such ticks before it gets there.
    await assert.rejects(
      e.write(ws, 'reconcile', f.newId(), 'create', {
        account: wire.fromHex(savings),
        date: '2026-12-15',
        balance: 0,
        ticked: [wire.fromHex(corr)],
      }),
      /bad_tick/
    );
    await assert.rejects(e.deleteAccount(ws, cash), /has_entries/);

    const spender = await join(earner.device, ws, 'spender');
    const s = spender.device.engine;
    await s.syncAll();
    assert.equal(
      (await s.accounts(ws)).find(a => a.id === cash)!.balancedOn,
      '2026-12-14',
      'another device sees it'
    );
    await assert.rejects(
      s.saveReconcile(ws, cash, {
        date: '2026-12-15',
        balance: 154000,
        ticked: [],
      }),
      /role does not let you do this/
    );
    await assert.rejects(
      s.addEntry(ws, 'correction', {
        account: cash,
        amount: 100,
        date: '2026-12-15',
      }),
      /role does not let you do this/
    );

    await e.deleteEntry(ws, 'correction', corr);
    assert.deepEqual(
      await status(cash),
      {balancedOn: '2026-12-14', changedSince: true, corrections: 0},
      'apart again'
    );
    const rows = (await e.log(ws)).rows;
    assert.ok(
      rows.some(r => r.type === 'reconcile' && r.fields?.account === cash)
    );
    assert.deepEqual(
      rows.filter(r => r.type === 'correction').map(r => r.action),
      ['delete', 'create']
    );
    assert.equal(
      (await s.notifications()).filter(n => n.kind.startsWith('entry-')).length,
      0,
      'corrections send no alert'
    );

    // A save removes the ticks for entries that are not there now.
    // It also examines again that the account still balances with the entries
    // as they are now.
    const gone = await e.addEntry(ws, 'transfer', {
      from: savings,
      to: cash,
      amount: 1000,
      date: '2026-12-15',
    });
    await e.deleteEntry(ws, 'transfer', gone);
    await assert.rejects(
      e.saveReconcile(ws, savings, {
        date: '2026-12-16',
        balance: 1,
        ticked: [t, gone],
      }),
      /does not balance any more/
    );
    await e.saveReconcile(ws, savings, {
      date: '2026-12-16',
      balance: 20600000 - 150000,
      ticked: [t, gone],
    });
    assert.deepEqual(await status(savings), {
      balancedOn: '2026-12-16',
      changedSince: false,
      corrections: 0,
    });
    // An entry that is added subsequently, with the day of the statement as its
    // date, is not a change. An entry with an earlier date is a change.
    await e.addEntry(ws, 'transfer', {
      from: savings,
      to: cash,
      amount: 500,
      date: '2026-12-16',
    });
    assert.equal(
      (await status(savings)).changedSince,
      false,
      'same day: it may come on the next statement'
    );
    await e.addEntry(ws, 'transfer', {
      from: savings,
      to: cash,
      amount: 500,
      date: '2026-12-15',
    });
    assert.equal(
      (await status(savings)).changedSince,
      true,
      'dated before the statement, added after'
    );

    e.saveReconcileDraft(ws, savings, {
      date: '2026-12-20',
      bank: '2,06,000',
      ticks: [t],
    });
    assert.deepEqual(
      (await e.reconcileView(ws, savings)).draft,
      {date: '2026-12-20', bank: '2,06,000', ticks: [t]},
      'kept on this device'
    );
    assert.equal(
      (await s.reconcileView(ws, savings)).draft,
      null,
      'and only this one'
    );
  }
);

test(
  "a member's account: a viewer lets Home use it, transfers either way are copied into their books on each device, and it stops",
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    await e.setMainCurrency(ws, 'INR');
    const joint = await e.addAccount(ws, {
      name: 'Joint savings',
      type: 'savings',
      currency: 'INR',
      opening: 0,
      opened: '2026-12-01',
    });
    const cash = await e.addAccount(ws, {
      name: 'Cash in hand',
      type: 'cash',
      currency: 'INR',
      opening: 0,
      opened: '2026-12-01',
    });
    const viewer = await join(earner.device, ws, 'viewer');
    const v = viewer.device.engine;
    await v.syncAll();
    const vp = readers.str(
      (await v.listWorkspaces()).find(w => w.kind === 'personal')!.id
    );
    await v.setMainCurrency(vp, 'INR');
    const sav = await v.addAccount(vp, {
      name: 'Savings',
      type: 'savings',
      currency: 'INR',
      opening: 20000000,
      opened: '2026-11-01',
    });

    // Viewers can also do this, because it is their own profile.
    await v.shareAccount(ws, sav);
    await e.syncAll();
    const listed = await e.memberAccounts(ws);
    assert.deepEqual(
      listed.map(m => [m.id, m.label, m.currency, m.opened, m.closed]),
      [[sav, `${viewer.username}'s Savings`, 'INR', '2026-11-01', false]]
    );
    const t1 = await e.addEntry(ws, 'transfer', {
      from: sav,
      to: joint,
      amount: 2500000,
      date: '2026-12-14',
    });
    const t2 = await e.addEntry(ws, 'transfer', {
      from: joint,
      to: sav,
      amount: 300000,
      date: '2026-12-02',
    });
    await assert.rejects(
      e.addEntry(ws, 'transfer', {
        from: sav,
        to: joint,
        amount: 100,
        date: '2026-10-31',
      }),
      /before_start/,
      "from the account's own starting day"
    );
    await assert.rejects(
      e.addEntry(ws, 'income', {
        account: sav,
        amount: 100,
        kind: 'other',
        whose: readers.str(e.whoami()!.userId).replaceAll('-', ''),
        date: '2026-12-14',
      }),
      /member_account/
    );
    assert.deepEqual(
      (await e.accounts(ws)).map(a => a.balance),
      [2200000, 0],
      "Home's own accounts; the member's has no balance here"
    );

    const second = await Device.create(); // The other device of the viewer.
    await second.engine.signIn({
      username: viewer.username,
      password: PASSWORD,
      deviceName: 'Phone',
    });
    // The two devices make the copy. The second `create` is ignored.
    await Promise.all([v.syncAll(), second.engine.syncAll()]);
    await v.syncAll();
    /**
     * List the copies of entries in the savings account of the viewer.
     *
     * @returns For each copy: the type, the amount moved, the date, the
     *   workspace and the other account.
     */
    const copies = async () =>
      (await v.accountEntries(vp, sav)).map(r => [
        r.type,
        r.moved,
        r.date,
        r.where,
        r.other,
      ]);
    assert.deepEqual(await copies(), [
      ['moved', -2500000, '2026-12-14', 'Home', 'Joint savings'],
      ['moved', 300000, '2026-12-02', 'Home', 'Joint savings'],
    ]);
    /**
     * Get the balance of the savings account of the viewer.
     *
     * @returns The balance.
     */
    const balance = async () =>
      (await v.accounts(vp)).find(a => a.id === sav)!.balance;
    assert.equal(await balance(), 17800000);
    assert.equal(
      v.attention().length,
      0,
      "a refused duplicate needs nobody's attention"
    );

    await e.editEntry(ws, 'transfer', t1, {amount: 2400000});
    // Not on the account of the member now: the copy is removed.
    await e.editEntry(ws, 'transfer', t2, {to: cash});
    await v.syncAll();
    assert.deepEqual(
      (await copies()).map(c => c[1]),
      [-2400000]
    );
    await e.editEntry(ws, 'transfer', t2, {to: sav}); // Back on it: a new copy.
    await v.syncAll();
    assert.deepEqual(
      (await copies()).map(c => c[1]),
      [-2400000, 300000]
    );
    assert.equal(await balance(), 17900000);

    // The new name also shows in Home.
    await v.editAccount(vp, sav, {name: 'Salary account'});
    await assert.rejects(
      v.editAccount(vp, sav, {opened: '2026-12-10'}),
      /has_entries/,
      "not past Home's first entry with it"
    );
    await v.shareAccount(ws, sav, true);
    await e.syncAll();
    assert.deepEqual(
      (await e.memberAccounts(ws)).map(m => [m.label, m.closed]),
      [[`${viewer.username}'s Salary account`, true]]
    );
    await assert.rejects(
      e.addEntry(ws, 'transfer', {
        from: sav,
        to: joint,
        amount: 100,
        date: '2026-12-14',
      }),
      /account_closed/
    );
    await assert.rejects(
      e.editEntry(ws, 'transfer', t1, {note: 'x'}),
      /account_closed/,
      'kept as it is once stopped'
    );
    const shared = (await e.log(ws)).rows
      .filter(r => r.type === 'shared')
      .map(r => r.action);
    assert.deepEqual(shared, ['stop', 'rename', 'share']);
    assert.deepEqual(
      (await v.sharing(sav)).map(h => [h.name, h.listed, h.uses]),
      [['Home', true, false]]
    );
  }
);

test(
  "Home's check counts a hand-over between two other currencies by its amount_main (review A.10)",
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    const today = localDay();
    const first = monthStart(today, 1);
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const you = userHex(e.whoami());
    await e.setRatio(ws, first, [{member: you, part: 10000}]);
    const jointUsd = await e.addAccount(ws, {
      name: 'Joint dollars',
      type: 'savings',
      currency: 'USD',
      opening: 0,
      opened: first,
    });
    const vp = readers.str(
      (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id
    );
    await e.setMainCurrency(vp, 'INR');
    const usd = await e.addAccount(vp, {
      name: 'Dollar savings',
      type: 'savings',
      currency: 'USD',
      opening: 1000000,
      opened: first,
    });
    await e.shareAccount(ws, usd);
    await e.syncAll();
    await e.addEntry(ws, 'transfer', {
      from: usd,
      to: jointUsd,
      amount: 10000,
      amount_main: 830000,
      date: today,
    });
    await e.syncAll();
    const me = (await e.budget(ws, today)).home!.month.members.find(
      m => m.member === you
    );
    assert.equal(me!.handed, 830000, '$100.00 handed over, ₹8,300.00 as typed');
  }
);

test(
  "Home and its members: your Home head gets your share and what you hand over; Home's check; spends and refunds from your card; the ratio asked again",
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    // Your device writes shares up to today, on the calendar of that device.
    const today = localDay();
    const first = monthStart(today, 1);
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const joint = await e.addAccount(ws, {
      name: 'Joint savings',
      type: 'savings',
      currency: 'INR',
      opening: 0,
      opened: first,
    });
    const partner = await join(earner.device, ws, 'spender');
    const s = partner.device.engine;
    await s.syncAll();
    const [you, them] = [userHex(e.whoami()), userHex(s.whoami())];
    await e.setRatio(ws, first, [
      {member: you, part: 6000},
      {member: them, part: 4000},
    ]);
    const food = await e.addGroup(ws, 'Food', 'red');
    await e.addHead(ws, {
      name: 'Rent',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 4000000,
      from: today,
    });
    const groceries = await e.addHead(ws, {
      name: 'Groceries',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 2350000,
      from: today,
    });

    // Your own books: an account that Home can use, and your Home head.
    // Your device makes the head with the share for this month.
    const vp = readers.str(
      (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id
    );
    await e.setMainCurrency(vp, 'INR');
    const sav = await e.addAccount(vp, {
      name: 'Savings',
      type: 'savings',
      currency: 'INR',
      opening: 20000000,
      opened: first,
    });
    const card = await e.addAccount(vp, {
      name: 'Credit card',
      type: 'card',
      currency: 'INR',
      opening: 0,
      opened: first,
    });
    await e.shareAccount(ws, sav);
    await e.shareAccount(ws, card);
    await e.syncAll();
    /**
     * Find your Home head in your personal workspace.
     *
     * @returns The Home head, or undefined if there is none.
     */
    const homeHead = async () =>
      (await e.budget(vp, today)).heads.find(h => h.kind === 'home');
    const h = await homeHead();
    assert.ok(h, 'made for you');
    assert.deepEqual(
      [h.name, h.household, h.part, h.left, h.month.given],
      ['Home', ws, 6000, null, 3810000]
    );
    assert.deepEqual(h.share!.heads, [
      {name: 'Rent', amount: 2400000},
      {name: 'Groceries', amount: 1410000},
    ]);
    assert.equal(
      (await e.budget(vp, today)).groups.find(g =>
        g.heads.some(x => x.kind === 'home')
      )!.name,
      'Households'
    );
    await assert.rejects(e.deleteHead(vp, h.id), /not_deletable/);

    // Money that you give to Home: a transfer from your Savings, and a spend
    // by Partner from your card, in Home.
    await e.addEntry(ws, 'transfer', {
      from: sav,
      to: joint,
      amount: 3500000,
      date: today,
    });
    await s.syncAll();
    await s.addEntry(ws, 'spend', {
      account: card,
      head: groceries,
      amount: 34000,
      date: today,
      note: 'Cabs',
    });
    await e.syncAll();
    await e.syncAll(); // The copies come after the shares.
    assert.equal((await homeHead())!.balance, 276000, '₹2,760.00 to hand over');
    const paid = (await e.notifications())
      .filter(n => n.kind === 'paid-from')
      .map(n => [n.action, n.by]);
    assert.deepEqual(
      paid,
      [['create', them]],
      "Partner's spend from your card, in your Notifications"
    );
    const copies = (await e.headEntries(vp, h.id)).map(r => [
      r.type,
      r.kind,
      r.spent_on ?? null,
      r.moved,
    ]);
    assert.deepEqual(
      copies.toSorted((a, b) => byCodeUnits(a.join(), b.join())),
      [
        ['moved', 'spend', 'Groceries', -34000],
        ['moved', 'transfer', null, -3500000],
      ].toSorted((a, b) => byCodeUnits(a.join(), b.join()))
    );

    // The check of Home: the share of each member for this month, and the
    // money that each member gave.
    /**
     * Get the Home check of the household for today.
     *
     * @returns The Home check, as the budget gives it.
     */
    const check = async () => (await e.budget(ws, today)).home;
    assert.deepEqual(
      (await check())!.month.members.map(m => [
        m.member,
        m.share,
        m.handed,
        m.toGo,
      ]),
      [
        [you, 3810000, 3534000, 276000],
        [them, 2540000, 0, 2540000],
      ]
    );
    assert.equal(
      (await e.budget(ws, today)).income!.month.expected,
      6350000,
      "Home's own check: members' shares as expected income"
    );
    assert.equal((await check())!.ask, null);

    // A refund to your card goes back into your Home head.
    await s.addEntry(ws, 'refund', {
      account: card,
      head: groceries,
      amount: 34000,
      date: today,
    });
    await e.syncAll();
    await e.syncAll();
    assert.equal((await homeHead())!.balance, 310000);

    // A person joins. The app asks the earners for the ratio from next month.
    // After they set it, the app asks nothing.
    const third = await join(earner.device, ws, 'viewer');
    await e.syncAll();
    const ask = (await check())!.ask;
    assert.deepEqual(
      [ask!.from, ask!.joined, ask!.left, ask!.heads],
      [nextStart(first, 1), [userHex(third.device.engine.whoami())], [], []]
    );
    await e.setShares(
      ws,
      [
        {member: you, part: 5000},
        {member: them, part: 3000},
        {member: ask!.joined[0], part: 2000},
      ],
      [],
      'Housemate joined',
      today
    );
    assert.equal(
      (await check())!.ask,
      null,
      "answered in next month's draft (18b)"
    );
    assert.equal(
      (await homeHead())!.month.given,
      3810000,
      'this month keeps the old ratio'
    );

    // Partner is removed. The Home head of Partner stays (6d).
    // The head has the day that the server tells only to Partner (24).
    const sp = readers.str(
      (await s.listWorkspaces()).find(w => w.kind === 'personal')!.id
    );
    await s.syncAll();
    await e.removeMember(ws, them);
    await s.syncAll();
    const theirs = (await s.budget(sp, today)).heads.find(
      x => x.kind === 'home'
    );
    assert.equal(theirs!.left!.removed, true);
    assert.equal(
      theirs!.left!.at.slice(0, 10),
      new Date().toISOString().slice(0, 10)
    );
    assert.equal((await homeHead())!.left, null, "you're still in it");
  }
);

test(
  "a household made while a refresh is under way isn't taken for gone",
  opts,
  async () => {
    const {device} = await signedUp('racer');
    const e = device.engine;
    // The `refresh` asks for its list at this point...
    const asOf = e['adds'];
    const stale = await e['get']('me');
    // ...the device makes the household...
    const ws = await e.createHousehold('Home');
    // ...and the list, without the household, arrives after that.
    await e['refresh'](stale, asOf);
    assert.equal(
      (await e.listWorkspaces()).find(w => w.id === ws)?.status,
      'ok'
    );
    assert.equal(
      (await e.notifications()).filter(n => n.kind === 'gone').length,
      0,
      "no false 'no longer a member'"
    );
    await e.renameWorkspace(ws, 'Still ours');
    assert.ok((await e.listWorkspaces()).some(w => w.name === 'Still ours'));
  }
);

test(
  "import: a spender's, sent in batches and resumed; one Log row; a pair joined; heads given; undone by an earner",
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    const day = '2026-12-01';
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
    const groceries = await e.addHead(ws, {
      name: 'Groceries',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 800000,
      from: day,
    });
    const spender = await join(earner.device, ws, 'spender');
    const s = spender.device.engine;
    await s.syncAll();

    const view = await s.importView(ws);
    assert.deepEqual(
      view.accounts.map(a => a.name),
      ['Joint savings', 'Home card']
    );
    assert.equal(view.may.import, true);
    assert.equal(
      view.may.income,
      false,
      "a spender's money-in rows are left out (1b)"
    );
    assert.equal(view.may.undo, false);
    await s.saveColumns(ws, savings, {
      amounts: 'two',
      names: {
        date: 'Txn Date',
        out: 'Withdrawal Amt.',
        in: 'Deposit Amt.',
        note: 'Narration',
      },
      date_format: 'dmy',
    });
    await s.saveColumns(ws, savings, {
      amounts: 'signed',
      names: {date: 'Date', amount: 'Amount'},
      date_format: 'dmy',
      decimal: 'comma',
    });
    assert.equal(
      (await s.importView(ws)).accounts[0].columns!.amounts,
      'signed',
      'changed whole, still one record'
    );
    assert.equal(
      (await s.importView(ws)).accounts[0].columns!.decimal,
      'comma',
      'the decimal mark comes back (review A.1)'
    );

    // The import of the spender: a spend with a head, a spend with no head,
    // a refund, and a card payment from savings.
    const first = await s.saveImport(ws, {
      accounts: [savings],
      entries: [
        {
          type: 'spend',
          fields: {
            account: savings,
            head: groceries,
            amount: 325000,
            date: '2026-12-03',
            note: 'Monthly stock-up',
          },
        },
        {
          type: 'spend',
          fields: {
            account: savings,
            amount: 129900,
            date: '2026-12-09',
            note: 'Online order',
          },
        },
        {
          type: 'refund',
          fields: {
            account: savings,
            head: groceries,
            amount: 45000,
            date: '2026-12-05',
            note: 'Returned',
          },
        },
        {
          type: 'spend',
          fields: {
            account: savings,
            amount: 1240000,
            date: '2026-12-08',
            note: 'Card payment',
          },
        },
      ],
      joins: [],
    });
    assert.equal(first.done, true);
    await e.syncAll();
    let imports = await e.imports(ws);
    assert.deepEqual(
      imports.map(i => [i.accounts, i.rows, i.saved, i.queued, i.undone]),
      [[['Joint savings'], 4, 4, 0, null]]
    );
    const log = await e.log(ws, '2026-12-10');
    assert.equal(
      log.rows.filter(r => r.type === 'import').length,
      1,
      'one row for the import'
    );
    assert.equal(
      log.rows.filter(r => ['spend', 'refund'].includes(r.type)).length,
      0,
      'none per entry'
    );
    assert.equal(
      (await e.notifications()).filter(n => /entry/.test(n.kind)).length,
      0,
      'nobody alerted'
    );

    // Spends with no head wait in a list.
    // When you give a head to one of them, that is an edit.
    const headless = await e.headless(ws);
    // A spend with no head does not cause an error in Budget.
    await e.budget(ws);
    assert.deepEqual(
      headless.rows.map(r => r.note),
      ['Online order', 'Card payment']
    );
    assert.deepEqual(headless.recent, [groceries]);
    const order = headless.rows[0].id;
    await e.editEntry(ws, 'spend', order, {head: groceries});

    // The statement of the card: the other half of the payment joins the
    // spend that waits, as one transfer (11a).
    const known = (await e.importView(ws)).known.find(
      k => k.amount === -1240000
    );
    assert.equal(known!.waiting, true);
    // The connection stops. The transfer waits until the device sends it.
    // The delete of the spend waits until the transfer is in the log
    // (review A.16).
    earner.device.failOnce = /\/log$/;
    const second = await e.saveImport(ws, {
      accounts: [card],
      entries: [],
      joins: [
        {
          known: known!.id,
          knownType: 'spend',
          fields: {
            from: savings,
            to: card,
            amount: 1240000,
            date: '2026-12-08',
            note: 'Card payment',
          },
        },
      ],
    });
    assert.deepEqual(
      [
        second.done,
        (await e.imports(ws)).find(i => i.id === second.id)!.queued,
      ],
      [false, 1],
      'the delete still queued'
    );
    assert.equal(await e.drain(ws), true);
    assert.ok(
      !(await e.accountEntries(ws, savings)).some(
        r => r.type === 'spend' && r.amount === 1240000
      ),
      'the spend is replaced'
    );
    assert.ok(
      (await e.accountEntries(ws, card)).some(r => r.type === 'transfer')
    );

    // Undo (15a): only earners can undo.
    // The changes made after the import stay.
    await assert.rejects(s.undoImport(ws, first.id), /not let you do this/);
    const preview = await e.undoView(ws, first.id);
    assert.equal(preview.gone.length, 2, 'the stock-up and the refund');
    assert.deepEqual(
      preview.stay.map(r => [r.note, r.why]),
      [['Online order', 'changed']]
    );
    assert.deepEqual(await e.undoImport(ws, first.id), {undone: 2, done: true});
    imports = await e.imports(ws);
    assert.deepEqual(
      imports.map(i => [i.rows, i.undone]),
      [
        [4, 2],
        [1, null],
      ]
    );
    const after = await e.log(ws, '2026-12-10');
    assert.equal(
      after.rows.filter(r => r.type === 'import').length,
      3,
      'two imports, and the undo'
    );
    assert.equal(
      after.rows.filter(r => r.action === 'delete').length,
      0,
      "the undo's deletes fold into it"
    );

    // A large import goes 500 entries at a time.
    // A connection that drops stops the import.
    // "Resume" continues the import, and saves nothing two times.
    const many = Array.from({length: 1200}, (slot, i) => ({
      type: 'spend',
      fields: {
        account: card,
        head: groceries,
        amount: 100 + i,
        date: '2026-12-09',
        note: `Row ${i}`,
      },
    }));
    const posts = spender.device.posts.length;
    spender.device.failOnce = /\/log$/;
    const big = await s.saveImport(ws, {
      accounts: [card],
      entries: many,
      joins: [],
    });
    assert.equal(big.done, false);
    const stopped = (await s.imports(ws)).find(i => i.id === big.id)!;
    assert.ok(
      stopped.queued > 0 && stopped.saved < 1200,
      'Saved some of 1,200'
    );
    assert.equal(await s.drain(ws), true);
    const sizes = spender.device.posts
      .slice(posts)
      .filter(p => p.path.endsWith('/log'))
      .map(p => readers.listOf(p.body.entries, readers.rec).length);
    assert.ok(
      sizes.every(n => n <= 500),
      `batches of at most 500: ${sizes.join()}`
    );
    await e.syncAll();
    assert.equal((await e.imports(ws)).find(i => i.id === big.id)!.saved, 1200);
  }
);

test(
  "stickers: worked out from what's recorded; the switch on the personal workspace reaches the user's other devices",
  opts,
  async () => {
    const {device: laptop, username: name} = await signedUp('stickers');
    const e = laptop.engine;
    const [{id: ws}] = await e.listWorkspaces();
    const T = '2026-12-16';
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const savings = await e.addAccount(ws, {
      name: 'Savings',
      type: 'savings',
      currency: 'INR',
      opening: 100000000,
      opened: '2026-11-01',
    });
    const terms = [
      {
        from: 1,
        rate: 90000,
        rate_per: 'y',
        every: 1,
        every_unit: 'm',
        split: 'p',
        emi: 1245501,
        emis: 60,
      },
    ];
    const car = await e.addAccount(ws, {
      name: 'Car loan',
      type: 'loan_taken',
      currency: 'INR',
      opening: -60000000,
      opened: '2026-11-01',
      principal: 60000000,
      first_emi: '2026-12-05',
      terms,
    });
    const food = await e.addGroup(ws, 'Food', 'red');
    const groceries = await e.addHead(ws, {
      name: 'Groceries',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 800000,
      from: '2026-11-01',
    });
    let st = await e.stickers(ws, T);
    assert.deepEqual(
      [st.on, st.firstEntry, st.onTrack, st.heads[groceries], st.fresh],
      [true, null, true, 'came_in_under', false],
      'November ended under; nothing spent is within the pace'
    );
    const first = await e.addEntry(ws, 'spend', {
      account: savings,
      head: groceries,
      amount: 300000,
      date: '2026-12-05',
      note: 'Weekly shop',
    });
    await e.addEntry(ws, 'transfer', {
      from: savings,
      to: car,
      amount: 60000000,
      date: '2026-12-10',
      note: 'Paid off',
    });
    st = await e.stickers(ws, T);
    assert.equal(st.firstEntry, first);
    assert.equal(st.onTrack, true, '₹3,000 of ₹8,000 by day 16');
    assert.deepEqual(st.loans, {[car]: '2026-12-10'});
    assert.equal((await e.stickers(ws, '2026-12-01')).fresh, true);
    assert.equal(
      (await e.stickers(ws, '2027-01-05')).firstEntry,
      null,
      'until that month ends'
    );
    await e.addEntry(ws, 'spend', {
      account: savings,
      head: groceries,
      amount: 300000,
      date: '2026-12-06',
    });
    assert.equal(
      (await e.stickers(ws, T)).onTrack,
      false,
      '₹6,000 is ahead of the pace'
    );

    const phone = await Device.create();
    assert.equal(
      await phone.engine.signIn({
        username: name,
        password: PASSWORD,
        deviceName: 'Phone',
      }),
      'ready'
    );
    await e.setStickers(false);
    assert.deepEqual(await e.stickers(ws, T), {
      on: false,
      heads: {},
      loans: {},
    });
    await phone.engine.syncAll();
    assert.equal(
      await phone.engine.stickersOn(),
      false,
      "on the user's other devices"
    );
    await phone.engine.setStickers(true);
    await e.syncAll();
    assert.equal(await e.stickersOn(), true);
  }
);

test(
  'a full batch sent, then a pull that stops: the rest stays unsent, nothing is marked refused (review A.12)',
  opts,
  async () => {
    const {device, ws} = await (async () => {
      const {device: batchDevice} = await signedUp('batch');
      const [{id}] = await batchDevice.engine.listWorkspaces();
      return {device: batchDevice, ws: readers.str(id)};
    })();
    const e = device.engine;
    await e.setMainCurrency(ws, 'INR');
    const savings = await e.addAccount(ws, {
      name: 'Savings',
      type: 'savings',
      currency: 'INR',
      opening: 100000000,
      opened: '2026-12-01',
    });
    const cash = await e.addAccount(ws, {
      name: 'Cash',
      type: 'cash',
      currency: 'INR',
      opening: 0,
      opened: '2026-12-01',
    });
    const [from, to] = [wire.fromHex(savings), wire.fromHex(cash)];
    for (let i = 0; i < 600; i++) {
      await e['write'](
        ws,
        'transfer',
        crypto.getRandomValues(new Uint8Array(16)),
        'create',
        {from, to, amount: 100 + i, date: '2026-12-02'},
        false
      );
    }
    const db = e['db'];
    /**
     * Count the requests that the device posted to the log.
     *
     * @returns The number of requests.
     */
    const posted = () =>
      device.posts.filter(p => p.path.endsWith('/log')).length;
    const before = posted();
    // After the first batch is in, the next page from the server skips a seq.
    // The pull stops, and the device cannot make sure that the workspace is
    // correct.
    device.rewrite = (path, body) => {
      const entries = body.entries;
      if (
        posted() > before &&
        /\/log\?after=/.test(path) &&
        Array.isArray(entries) &&
        entries.length
      ) {
        const first = readers.rec(entries[0]);
        first.seq = readers.num(first.seq) + 1;
      }
    };
    await e.syncAll().catch(() => {});
    device.rewrite = null;
    assert.equal(
      posted() - before,
      1,
      'one batch sent, not the same one again'
    );
    assert.equal(
      db.selectValue('select count(*) from outbox'),
      600,
      'sent but not yet read back, and the 100 never sent, all kept'
    );
    assert.equal(
      db.selectValue('select count(*) from attention'),
      0,
      'nothing marked as refused'
    );
  }
);

test(
  'stickers turned off before a main currency is set: the record is made (review A.1)',
  opts,
  async () => {
    const {device} = await signedUp('nocurrency');
    const e = device.engine;
    await e.setStickers(false);
    assert.equal(await e.stickersOn(), false);
    await e.setStickers(true);
    assert.equal(await e.stickersOn(), true);
  }
);

test(
  "after a lost device's keys are replaced (D7), your Home head and its shares stay, with no second group (review A.6)",
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    const today = localDay();
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const food = await e.addGroup(ws, 'Food', 'red');
    await e.addHead(ws, {
      name: 'Rent',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 4000000,
      from: today,
    });
    const vp = readers.str(
      (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id
    );
    await e.setMainCurrency(vp, 'INR');
    await e.syncAll();
    /**
     * Get the Home heads in your personal workspace.
     *
     * @returns The Home heads.
     */
    const home = async () =>
      (await e.budget(vp, today)).heads.filter(h => h.kind === 'home');
    const [before] = await home();
    assert.equal(
      before.month.given,
      4000000,
      'your share: all of it, as the only member'
    );

    const tablet = await Device.create();
    await tablet.engine.signIn({
      username: earner.username,
      password: PASSWORD,
      deviceName: 'Tablet',
    });
    await e.reauth(PASSWORD);
    const id = (await e.devices()).find(d => d.name === 'Tablet')!.id;
    assert.ok(await e.revokeDevice(id, true, PASSWORD), 'new keys');
    await e.syncAll();
    await e.syncAll();
    const after = await home();
    assert.deepEqual(
      after.map(h => [h.id, h.month.given]),
      [[before.id, 4000000]],
      'the same head, its share kept'
    );
    assert.equal(
      (await e.budget(vp, today)).groups.filter(g => g.name === 'Households')
        .length,
      1
    );
    assert.equal(
      e['shared'].get(ws)?.endsWith(today),
      true,
      'in step: nothing left to write or refused'
    );
  }
);

test(
  'an alert carries what happened, not words: its recipient writes them from its own copy (review A.7)',
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    const today = localDay();
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const food = await e.addGroup(ws, 'Food', 'red');
    const cabs = await e.addHead(ws, {
      name: 'Cabs',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 500000,
      from: today,
    });
    const vp = readers.str(
      (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id
    );
    await e.setMainCurrency(vp, 'INR');
    const card = await e.addAccount(vp, {
      name: 'Credit card',
      type: 'card',
      currency: 'INR',
      opening: 0,
      opened: today,
    });
    await e.shareAccount(ws, card);
    await e.syncAll();
    const partner = await join(earner.device, ws, 'spender');
    const s = partner.device.engine;
    await s.syncAll();
    await s.addEntry(ws, 'spend', {
      account: card,
      head: cabs,
      amount: 34000,
      date: today,
    });
    await s.syncAll();
    const sent = partner.device.posts
      .filter(p => p.path === 'reminders')
      .flatMap(p =>
        readers
          .listOf(p.body.reminders, readers.rec)
          .map(r => readers.str(r.sealed))
      );
    assert.equal(sent.length, 1, "one alert, to the card's owner");
    await e.syncAll();
    const read = e.openAlert(sent[0]);
    const shown = partner.username.split(/[\p{P}\p{S}]/u)[0];
    assert.match(
      read!.body,
      new RegExp(`^“${shown}” paid ₹340\\.00 for Cabs from your Credit card$`),
      'the name cut and quoted (review A.15)'
    );
    assert.equal(
      e.openAlert(sent[0]),
      null,
      'shown once: a replay gets nothing (review A.15)'
    );
    assert.equal(s.openAlert(sent[0]), null, 'not sealed to the sender');
  }
);

test(
  "the device list shows a certificate in the logs that the server didn't list (review B.1.2)",
  opts,
  async () => {
    const {earner} = await household();
    const phone = await Device.create();
    await phone.engine.signIn({
      username: earner.username,
      password: PASSWORD,
      deviceName: 'Phone',
    });
    await phone.engine.syncAll();
    await earner.device.engine.syncAll();
    earner.device.rewrite = (path, body) =>
      path === 'devices'
        ? {
            ...body,
            devices: readers
              .listOf(body.devices, readers.rec)
              .filter(d => d.name !== 'Phone'),
          }
        : undefined;
    const list = await earner.device.engine.devices();
    earner.device.rewrite = null;
    assert.deepEqual(
      list.filter(d => d.unlisted).map(d => d.name),
      ['Phone'],
      'hidden by the server, listed from the log'
    );
  }
);

test(
  'debts between members (step 4, part 2): a split as its parts, told to whoever it names; netted, part-paid by transfer, then settled outside tallybound to All square',
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    await e.setMainCurrency(ws, 'INR');
    const joint = await e.addAccount(ws, {
      name: 'Joint savings',
      type: 'savings',
      currency: 'INR',
      opening: 5000000,
      opened: '2026-12-01',
    });
    const cash = await e.addAccount(ws, {
      name: 'Cash in hand',
      type: 'cash',
      currency: 'INR',
      opening: 0,
      opened: '2026-12-01',
    });
    const spender = await join(earner.device, ws, 'spender');
    const s = spender.device.engine;
    await s.syncAll();
    await s.setDisplayName(ws, 'Partner');
    /**
     * Get the user ID of the user of an engine in hex, without the dashes.
     *
     * @param x - The engine.
     * @returns The ID.
     * @throws Malformed if the user ID is not text.
     */
    const hex = (x: typeof e) =>
      readers.str(x.whoami()!.userId).replaceAll('-', '');
    const [me, them] = [hex(e), hex(s)];

    // Partner paid ₹1,500.00 for the two of them.
    // The part of Partner is not included.
    // Thus there is one debt of ₹750.00 (7a).
    const ids = await s.addDebt(ws, {
      paid_by: them,
      parts: [
        {member: them, amount: 75000},
        {member: me, amount: 75000},
      ],
      currency: 'INR',
      date: '2026-12-03',
      note: 'Concert tickets',
    });
    assert.equal(ids.length, 1);
    await e.syncAll();
    const told = (await e.notifications()).find(n => n.kind === 'debt');
    assert.equal(told?.text, 'Partner paid ₹750.00 for you');
    // Then you paid ₹500.00 for Partner.
    // When the two debts are netted, you owe ₹250.00.
    // The tickets settle the dinner (3a).
    await e.addDebt(ws, {
      paid_by: me,
      parts: [{member: them, amount: 50000}],
      currency: 'INR',
      date: '2026-12-04',
      note: 'Dinner',
    });
    let d = await e.debts(ws);
    assert.deepEqual(
      d.pairs.map(p => [p.owes, p.to, p.amount]),
      [[me, them, 25000]]
    );
    assert.deepEqual(
      d.pairs[0].debts.map(x => [
        'note' in x ? x.note : undefined,
        x.left,
        x.settled,
      ]),
      [
        ['Concert tickets', 25000, false],
        ['Dinner', 0, true],
      ]
    );
    assert.equal(d.allSquare, false);

    // A part-payment by transfer (2a): you cannot delete the transfer while
    // the settle-up names it.
    await e.settleUp(ws, {
      paid_by: me,
      paid_to: them,
      amount: 10000,
      currency: 'INR',
      date: '2026-12-05',
      from: joint,
      to: cash,
    });
    d = await e.debts(ws);
    assert.deepEqual(
      [d.pairs[0].amount, d.pairs[0].settles.length],
      [15000, 1]
    );
    const t = readers.str(d.pairs[0].settles[0].transfer);
    await assert.rejects(e.deleteEntry(ws, 'transfer', t), /settles_debt/);
    assert.deepEqual(
      (await e.accounts(ws)).map(a => a.balance),
      [4990000, 10000],
      'the money moved'
    );

    // Partner settles the rest outside tallybound, as one of the two (4a).
    // The result is "All square".
    await s.syncAll();
    await s.settleUp(ws, {
      paid_by: me,
      paid_to: them,
      amount: 15000,
      currency: 'INR',
      date: '2026-12-06',
    });
    await e.syncAll();
    d = await e.debts(ws);
    assert.deepEqual(
      [d.pairs[0].amount, d.allSquare, d.pairs[0].debts.every(x => x.settled)],
      [0, true, true]
    );
    assert.ok(
      (await e.notifications()).some(
        n =>
          n.kind === 'debt' &&
          n.text === 'Partner recorded that you settled ₹150.00 with them'
      )
    );

    // The Log has one row for each.
    // The history of a debt names its persons.
    const rows = (await e.log(ws, '2026-12-06')).rows.filter(
      r => r.type === 'debt' || r.type === 'settle'
    );
    assert.deepEqual(
      rows.map(r => [r.type, r.action]),
      [
        ['settle', 'create'],
        ['settle', 'create'],
        ['debt', 'create'],
        ['debt', 'create'],
      ]
    );
    const h = await e.history(ws, 'debt', ids[0]);
    assert.ok(
      h.changes[0].fields.some(x => x.field === 'paid_by' && x.to === 'Partner')
    );
  }
);

test(
  'recurring entries (step 4, part 3): the first now, gone-by dates caught up, the next 60 days queued; one skipped, changed from now on, asked first, stopped',
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    await e.setMainCurrency(ws, 'INR');
    const joint = await e.addAccount(ws, {
      name: 'Joint savings',
      type: 'savings',
      currency: 'INR',
      opening: 5000000,
      opened: daysFromToday(-40),
    });
    const cash = await e.addAccount(ws, {
      name: 'Cash in hand',
      type: 'cash',
      currency: 'INR',
      opening: 0,
      opened: daysFromToday(-40),
    });
    /**
     * List the copies that the server holds in the queue for the workspace.
     *
     * @returns The copies, each with its `change_id` decoded to bytes.
     * @throws Malformed if a value from the server has an incorrect type.
     */
    const queued = async () =>
      readers
        .listOf(
          (
            await e.api.get(
              `workspaces/${f.uuidText(wire.fromHex(ws))}/queue/list`
            )
          ).items,
          readers.rec
        )
        .map((x): Record<string, unknown> & {change_id: Uint8Array} => ({
          ...x,
          change_id: wire.b64d(readers.str(x.change_id)),
        }));
    /**
     * List the Log rows of the `create` action for all the transfers.
     *
     * @returns The rows.
     */
    const transfers = async () =>
      (await e.log(ws)).rows.filter(
        r => r.type === 'transfer' && r.action === 'create'
      );

    // A weekly rule that starts 15 days ago.
    // The device writes the first transfer now.
    // This device also writes the two past dates (the catch-up of 8b).
    // The other dates go in the queue.
    const entry = {from: joint, to: cash, amount: 200000, note: 'Pocket money'};
    const rule = await e.addRule(ws, {
      kind: 'transfer',
      entry,
      every: 1,
      unit: 'w',
      weekends: 'keep',
      ask: false,
      first: {...entry, date: daysFromToday(-15)},
    });
    await e.syncAll();
    const made = await transfers();
    assert.deepEqual(made.map(r => readers.str(r.fields?.date)).toSorted(), [
      daysFromToday(-15),
      daysFromToday(-8),
      daysFromToday(-1),
    ]);
    assert.ok(
      made.every(r => r.repeat?.id === rule),
      'each names its rule in the Log (10a)'
    );
    assert.match(readers.str(made[0].fields!.rule), /^[0-9a-f]{32}$/);
    const q = await queued();
    assert.deepEqual(
      q.map(x => x.entity_type),
      Array(8).fill('transfer'),
      'days 6 to 55: queued, with no device_seq'
    );
    let list = (await e.repeating(ws)).rules;
    assert.deepEqual(
      list.map(r => [r.id, r.next]),
      [[rule, daysFromToday(6)]]
    );

    // If the server still lists a copy 2 hours after its release time, the
    // server will not release it.
    // The device withdraws the copy and makes it again (review A.18).
    const firstCopy = wire.hex(q[0].change_id);
    earner.device.rewrite = (path, body) =>
      /queue\/list/.test(path)
        ? {
            ...body,
            items: readers
              .listOf(body.items, readers.rec)
              .map((x, i) =>
                i === 0 ? {...x, release_at: Date.now() - 3 * 3_600_000} : x
              ),
          }
        : undefined;
    await e.syncAll();
    earner.device.rewrite = null;
    const again = await queued();
    assert.deepEqual(
      [again.length, again.some(x => wire.hex(x.change_id) === firstCopy)],
      [8, false]
    );

    // One date is skipped (4a). The next date is one week after it.
    // The device withdraws the old copy and puts the other dates in the queue
    // again.
    await e.ruleOnce(ws, rule, daysFromToday(6), {skip: true});
    await e.syncAll();
    assert.equal((await e.repeating(ws)).rules[0].next, daysFromToday(13));
    assert.equal((await queued()).length, 7, 'the skipped one withdrawn');
    const page = await e.rulePage(ws, rule);
    assert.deepEqual(
      page!.coming.slice(0, 2).map(d => [d.day, d.state]),
      [
        [daysFromToday(6), 'skipped'],
        [daysFromToday(13), 'next'],
      ]
    );
    assert.equal(page!.made.length, 3);

    // A change from now on (answer 1): a new rule from day 13 continues from
    // this rule. The list shows only the new rule.
    const next = await e.changeRule(ws, rule, daysFromToday(13), {
      entry: {...entry, amount: 250000},
    });
    await e.syncAll();
    list = (await e.repeating(ws)).rules;
    assert.deepEqual(
      list.map(r => [r.id, r.amount, r.next]),
      [[next, 250000, daysFromToday(13)]]
    );
    assert.deepEqual(
      (await e.rulePage(ws, next))!.before.map(b => b.id),
      [rule]
    );
    assert.ok((await queued()).every(x => readers.num(x.seen_seq) > 0));

    // A rule that asks first (5a): its date in the past waits for a yes.
    // Then the test confirms it with a different amount.
    const income = {
      account: joint,
      amount: 9000000,
      kind: 'salary',
      whose: readers.str(e.whoami()!.userId).replaceAll('-', ''),
    };
    const pay = await e.addRule(ws, {
      kind: 'income',
      entry: income,
      every: 1,
      unit: 'w',
      weekends: 'keep',
      ask: true,
      first: {...income, date: daysFromToday(-8)},
    });
    await e.syncAll();
    const waiting = await e.waitingDues(ws);
    assert.deepEqual(
      waiting.map(d => [d.rule.id, d.due, d.entry.amount]),
      [[pay, daysFromToday(-1), 9000000]]
    );
    await e.confirmDue(ws, waiting[0].id, {
      ...income,
      amount: 9100000,
      date: daysFromToday(-1),
    });
    assert.deepEqual(await e.waitingDues(ws), []);
    const got = (await e.log(ws)).rows.find(
      r => r.type === 'income' && r.fields?.amount === 9100000
    );
    assert.equal(got?.repeat?.ask, true);

    // A stopped rule has no next date.
    // The rows of the rule show this, and the rule has a history.
    await e.stopRule(ws, next);
    assert.equal(
      (await e.repeating(ws)).rules.find(r => r.id === next)!.next,
      null
    );
    const words = (await e.log(ws)).rows
      .filter(r => r.type === 'rule')
      .map(r => [r.action, r.changed]);
    assert.ok(
      words.some(
        ([a, c]) => a === 'update' && Array.isArray(c) && c.includes('ends')
      )
    );
    assert.ok((await e.history(ws, 'rule', rule)).changes.length >= 2);
  }
);

test(
  'reminders (step 4, part 4): your own, 60 days ahead; the day before, waiting for you, EMIs due; a kind turned off, a rule stopped, your time',
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    await e.setMainCurrency(ws, 'INR');
    const joint = await e.addAccount(ws, {
      name: 'Joint savings',
      type: 'savings',
      currency: 'INR',
      opening: 5000000,
      opened: daysFromToday(-10),
    });
    const cash = await e.addAccount(ws, {
      name: 'Cash in hand',
      type: 'cash',
      currency: 'INR',
      opening: 0,
      opened: daysFromToday(-10),
    });
    const terms = [
      {
        from: 1,
        rate: 90000,
        rate_per: 'y',
        every: 1,
        every_unit: 'm',
        split: 'p',
        emi: 1245501,
        emis: 12,
      },
    ];
    await e.addAccount(ws, {
      name: 'Car loan',
      type: 'loan_taken',
      currency: 'INR',
      opening: -14000000,
      opened: daysFromToday(-10),
      principal: 14000000,
      first_emi: daysFromToday(5),
      terms,
    });
    const entry = {from: joint, to: cash, amount: 200000, note: 'Pocket money'};
    await e.addRule(ws, {
      kind: 'transfer',
      entry,
      every: 1,
      unit: 'w',
      weekends: 'keep',
      ask: false,
      first: {...entry, date: daysFromToday(-1)},
    });
    const income = {
      account: joint,
      amount: 9000000,
      kind: 'salary',
      whose: readers.str(e.whoami()!.userId).replaceAll('-', ''),
    };
    const pay = await e.addRule(ws, {
      kind: 'income',
      entry: income,
      every: 1,
      unit: 'w',
      weekends: 'keep',
      ask: true,
      first: {...income, date: daysFromToday(-6)},
    });
    await e.syncAll();
    /**
     * Count the reminders of each kind that the server will send in the future.
     *
     * @returns The number for each of `emi`, `day_before` and `waiting`.
     */
    const kinds = async () => {
      const up = await e.upcomingReminders(ws);
      return Object.fromEntries(
        ['emi', 'day_before', 'waiting'].map(k => [
          k,
          up.filter(r => r.kind === k && r.sendAt > Date.now()).length,
        ])
      );
    };
    assert.deepEqual(
      await kinds(),
      {emi: 4, day_before: 8, waiting: 9},
      'two EMIs, twice each; weekly for 60 days'
    );
    const up = await e.upcomingReminders(ws);
    assert.equal(
      up.find(r => r.kind === 'emi')?.text,
      "Car loan's EMI of ₹12,455.01 is due in 5 days"
    );
    assert.equal(
      up.find(r => r.kind === 'day_before')?.text,
      'Pocket money ₹2,000.00 posts in 6 days'
    );
    assert.match(
      up.find(r => r.kind === 'waiting')?.text ?? '',
      /waits for your yes$/
    );

    // When you turn off a kind for all your devices, its reminders are
    // withdrawn. When a rule stops, its reminders are withdrawn.
    await e.setReminderPrefs({off: ['day_before'], at: '07:15'});
    assert.deepEqual(await e.reminderPrefs(), {
      at: '07:15',
      off: ['day_before'],
    });
    await e.syncAll();
    await e.stopRule(ws, pay);
    await e.syncAll();
    assert.deepEqual(await kinds(), {emi: 4, day_before: 0, waiting: 0});
    const later = (await e.upcomingReminders(ws)).filter(
      r => r.sendAt > Date.now() + 86_400_000
    );
    assert.ok(
      later.every(
        r =>
          new Date(r.sendAt).getHours() === 7 &&
          new Date(r.sendAt).getMinutes() === 15
      ),
      'at your time (10b)'
    );
  }
);

test(
  "cards' dates (step 4, part 5): the statement, what's paid and left, the minimum typed, its reminders until paid, the switch",
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    await e.setMainCurrency(ws, 'INR');
    const [stDay, dueDay] = [
      +daysFromToday(-2).slice(8, 10),
      +daysFromToday(10).slice(8, 10),
    ];
    const joint = await e.addAccount(ws, {
      name: 'Joint savings',
      type: 'savings',
      currency: 'INR',
      opening: 5000000,
      opened: daysFromToday(-40),
    });
    const card = await e.addAccount(ws, {
      name: 'Credit card',
      type: 'card',
      currency: 'INR',
      opening: -500000,
      opened: daysFromToday(-40),
      statement_day: stDay,
      due_day: dueDay,
    });
    await e.addEntry(ws, 'transfer', {
      from: card,
      to: joint,
      amount: 200000,
      date: daysFromToday(-5),
    }); // Cash from the card, before the statement.
    await e.addEntry(ws, 'transfer', {
      from: card,
      to: joint,
      amount: 100000,
      date: daysFromToday(-1),
    }); // After the statement: this is for the next statement.
    await e.setStatementMinimum(ws, card, daysFromToday(-2), 50000);
    /**
     * Get the card data of the credit card account.
     *
     * @returns The card data, as the account gives it.
     */
    const status = async () =>
      (await e.accounts(ws)).find(a => a.id === card)!.card;
    let c = await status();
    assert.deepEqual(
      [c!.statement, c!.owed, c!.paid, c!.left, c!.minimum, c!.due],
      [daysFromToday(-2), 700000, 0, 700000, 50000, daysFromToday(10)]
    );
    assert.equal(c!.earlier!.length, 1, 'the one before, since it was opened');
    await assert.rejects(
      e.setStatementMinimum(ws, card, daysFromToday(-3), 50000),
      /not_due/,
      'only on a statement day'
    );

    await e.syncAll();
    /**
     * List the card reminders that the server will send in the future.
     *
     * @returns The reminders.
     */
    const cards = async () =>
      (await e.upcomingReminders(ws)).filter(
        r => r.kind === 'card' && r.sendAt > Date.now()
      );
    assert.equal((await cards()).length, 2, '3 days before and on the day');
    assert.equal(
      (await cards())[0].text,
      'Credit card is due in 10 days: ₹7,000.00, minimum ₹500.00'
    );

    await e.setReminderPrefs({off: ['card']});
    await e.syncAll();
    assert.equal((await cards()).length, 0, 'turned off');
    await e.setReminderPrefs({off: []});
    await e.syncAll();
    assert.equal((await cards()).length, 2, 'back on');

    await e.addEntry(ws, 'transfer', {
      from: joint,
      to: card,
      amount: 300000,
      date: daysFromToday(0),
    }); // A part of the amount.
    c = await status();
    assert.deepEqual([c!.paid, c!.left], [300000, 400000]);
    await e.addEntry(ws, 'transfer', {
      from: joint,
      to: card,
      amount: 400000,
      date: daysFromToday(0),
    }); // The rest of the amount.
    assert.equal((await status())!.left, 0);
    await e.syncAll();
    assert.equal((await cards()).length, 0, 'withdrawn once paid');
  }
);

test(
  'drafts (step 5, part 1): two earners plan different heads, compare, make live from a month, a later draft falls behind',
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    const other = await join(earner.device, ws, 'earner');
    const o = other.device.engine;
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    await e.setRatio(ws, '2026-11-01', [
      {member: userHex(e.whoami()), part: 6000},
      {member: userHex(o.whoami()), part: 4000},
    ]);
    const food = await e.addGroup(ws, 'Food', 'red');
    const groceries = await e.addHead(ws, {
      name: 'Groceries',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 1200000,
      from: '2026-11-01',
    });
    const rent = await e.addHead(ws, {
      name: 'Rent',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 4200000,
      from: '2026-11-01',
    });
    // Now the head is used: its money changes only through a draft.
    await e.addMove(ws, {to: groceries, amount: 1000, date: '2026-11-02'});
    const dec = '2026-12-21';
    await assert.rejects(
      e.startDraft(ws, '2026-12-01', 'Too late', dec),
      /month started\./
    );
    const hike = await e.startDraft(ws, '2027-01-01', 'Salary hike', dec);
    await e.planHead(ws, hike, groceries, {
      amount: 1400000,
      note: 'Vegetables cost more',
    });
    await e.syncAll();
    await o.syncAll();
    await o.planHead(ws, hike, rent, {amount: 4500000});
    await o.syncAll();
    await e.syncAll();
    const v = await e.draft(ws, hike, null, dec);
    const rows = v.groups[0].heads.map(h => [
      h.name,
      h.live.amount,
      h.draft.amount,
      h.changed,
      h.note,
    ]);
    assert.deepEqual(
      rows,
      [
        ['Groceries', 1200000, 1400000, true, 'Vegetables cost more'],
        ['Rent', 4200000, 4500000, true, null],
      ],
      "both earners' changes, every head shown"
    );
    assert.deepEqual(
      [v.changes, v.check.heads],
      [2, {live: 5400000, draft: 5900000}]
    );

    const cheaper = await e.startDraft(
      ws,
      '2027-01-01',
      'Cheaper groceries',
      dec
    );
    await e.planHead(ws, cheaper, groceries, {amount: 1000000});
    const vs = await e.draft(ws, hike, cheaper, dec);
    assert.deepEqual(
      [
        vs.against!.reason,
        vs.groups[0].heads.map(h => [h.live.amount, h.draft.amount, h.changed]),
      ],
      [
        'Cheaper groceries',
        [
          [1000000, 1400000, true],
          [4200000, 4500000, true],
        ],
      ],
      'compared with another draft (12a)'
    );

    await e.makeLive(ws, hike, dec);
    await e.syncAll();
    const now = (await e.budget(ws, dec)).heads.find(h => h.id === groceries);
    assert.deepEqual(
      [
        now!.amount,
        now!.planned?.name,
        now!.planned?.reason,
        now!.planned?.note,
        now!.planned?.amount,
      ],
      [1200000, '2027-01', 'Salary hike', 'Vegetables cost more', 1400000],
      "December keeps its amount; January's is marked"
    );
    const jan = (await e.budget(ws, '2027-01-05')).heads.find(
      h => h.id === groceries
    );
    assert.deepEqual(
      jan!.months.map(m => [m.start, m.given]),
      [
        ['2026-11-01', 1200000],
        ['2026-12-01', 1200000],
        ['2027-01-01', 1400000],
      ]
    );
    await assert.rejects(
      e.deleteDraft(ws, hike),
      /stays/,
      'a draft made live stays (3a)'
    );

    const list = (await e.drafts(ws, dec)).drafts.map(d => [
      d.reason,
      !!d.live,
      d.behind,
    ]);
    assert.deepEqual(list, [
      ['Cheaper groceries', false, true],
      ['Salary hike', true, false],
    ]);
    await assert.rejects(
      e.makeLive(ws, cheaper, dec),
      /Make this draft current first/
    );
    await e.bringUpToDate(ws, cheaper);
    const up = await e.draft(ws, cheaper, null, dec);
    assert.deepEqual(
      [
        up.behind,
        up.groups[0].heads.map(h => [h.live.amount, h.draft.amount, h.changed]),
      ],
      [
        null,
        [
          [1400000, 1000000, true],
          [4500000, 4500000, false],
        ],
      ]
    );
    await assert.rejects(
      e.makeLive(ws, cheaper, '2027-01-02'),
      /month started\./,
      "a month that's started can't change (13a)"
    );

    await o.syncAll();
    const log = (await o.log(ws, dec)).rows;
    assert.deepEqual(
      log
        .filter(r => ['draft', 'draft_head', 'model'].includes(r.type))
        .map(r => [
          r.type,
          r.fields?.reason,
          r.fields?.changes,
          r.fields?.name,
        ]),
      [['model', 'Salary hike', 2, '2027-01']],
      "one Log row, drafts aren't in it (2a)"
    );
    assert.match(
      (await o.notifications()).find(n => n.kind === 'model')?.text ?? '',
      /made Salary hike live: 2 changes from January$/,
      'the other earner is told'
    );
    // The month's day changes (step 5, part 4, and 1a).
    // The other earner also gets a notification, and the Log shows the change.
    await e.setDay(ws, '2027-03', {rule: 'last_working'}, dec);
    await o.syncAll();
    assert.match(
      (await o.notifications()).find(
        n => n.kind === 'model' && n.entityType === 'workspace'
      )?.text ?? '',
      /changed the month's day to the last working day, from March$/
    );
    assert.deepEqual(
      (await o.log(ws, dec)).rows
        .filter(r => r.type === 'workspace' && r.changed?.includes('days'))
        .map(r => r.fields?.days),
      [[{from: '2027-03', rule: 'last_working'}]]
    );
    assert.deepEqual([e.attention(), o.attention()], [[], []]);
  }
);

test(
  'merging, splitting, closing and pausing in a draft (step 5, part 2): money left carries on, late spends count where they went',
  opts,
  async () => {
    const {device} = await signedUp('earner');
    const e = device.engine;
    const ws = (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id;
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const nov = '2026-11-01';
    const bank = await e.addAccount(ws, {
      name: 'Savings',
      type: 'savings',
      currency: 'INR',
      opening: 10000000,
      opened: nov,
    });
    const food = await e.addGroup(ws, 'Food', 'red');
    /**
     * Add a monthly head in rupees to Food, from November.
     *
     * @param name - The name of the head.
     * @param amount - The amount for each month.
     * @returns The ID of the head.
     */
    const head = (name: string, amount: number) =>
      e.addHead(ws, {
        name,
        group: food,
        currency: 'INR',
        kind: 'monthly',
        amount,
        from: nov,
      });
    const [groceries, vegetables, newspaper, householdHead, gym] = [
      await head('Groceries', 1200000),
      await head('Vegetables', 300000),
      await head('Newspaper', 50000),
      await head('Household', 500000),
      await head('Gym', 200000),
    ];
    /**
     * Add a spend from the bank account.
     *
     * @param h - The ID of the head.
     * @param amount - The amount of the spend.
     * @param date - The date, as YYYY-MM-DD.
     * @returns The ID of the spend.
     */
    const spend = (h: string, amount: number, date: string) =>
      e.addEntry(ws, 'spend', {account: bank, head: h, amount, date});
    await spend(vegetables, 475000, '2026-12-10'); // ₹1,250.00 left
    await spend(newspaper, 65000, '2026-12-10'); // ₹350.00 left
    const dec = '2026-12-21';
    const d = await e.startDraft(ws, '2027-01-01', 'Tidy up', dec);
    await e.planHead(ws, d, vegetables, {
      stop: {how: 'merge', into: [{head: groceries, part: 10000}]},
    });
    const [cleaning, repairs] = await e.splitHead(ws, d, householdHead, [
      {name: 'Cleaning', amount: 300000, part: 3000},
      {name: 'Repairs', amount: 200000, part: 7000},
    ]);
    await e.planHead(ws, d, newspaper, {stop: {how: 'close'}});
    await e.planHead(ws, d, gym, {paused: true});
    const v = await e.draft(ws, d, null, dec);
    assert.deepEqual(
      v.groups[0].heads.map(h => [
        h.name,
        h.stop?.how ?? null,
        h.draft.paused ?? false,
        h.perMonth.draft,
      ]),
      [
        ['Groceries', null, false, 1200000],
        ['Vegetables', 'merge', false, 0],
        ['Newspaper', 'close', false, 0],
        ['Household', 'split', false, 0],
        ['Gym', null, true, 0],
        ['Cleaning', null, false, 300000],
        ['Repairs', null, false, 200000],
      ]
    );
    assert.deepEqual(
      [(await e.drafts(ws, dec)).drafts[0].changes, v.changes],
      [4, 4],
      'the list counts stops as the page does (review A.2)'
    );
    await assert.rejects(
      e.makeLive(ws, d, dec),
      /Newspaper has ₹350.00 left/,
      'closing needs it at zero (8b)'
    );
    await spend(newspaper, 35000, '2026-12-11');
    await e.makeLive(ws, d, dec);
    await e.syncAll();

    const jan = '2027-01-05';
    // Typed late: it counts in Groceries.
    await spend(vegetables, 100000, '2027-01-03');
    // On a closed head: it must have a head.
    await spend(newspaper, 20000, '2027-01-03');
    const b = await e.budget(ws, jan);
    /**
     * Find a head in the budget for January.
     *
     * @param id - The ID of the head.
     * @returns The head, or undefined if the budget does not have it.
     */
    const h = (id: string) => b.heads.find(x => x.id === id);
    assert.deepEqual(
      [
        h(groceries)!.month.mergedIn,
        h(groceries)!.month.spent,
        h(groceries)!.came.map(x => [x.name, x.n]),
      ],
      [125000, 100000, [['Vegetables', 125000]]]
    );
    assert.deepEqual(
      [
        h(cleaning)!.month.carried,
        h(repairs)!.month.carried,
        h(cleaning)!.month.given,
      ],
      [300000, 700000, 300000],
      'split by parts of what Household had: ₹10,000.00'
    );
    assert.deepEqual(
      [
        h(vegetables)!.stopped,
        h(vegetables)!.months.at(-1)!.start,
        h(newspaper)!.stopped,
        h(householdHead)!.stopped,
      ],
      [true, '2026-12-01', true, true]
    );
    assert.deepEqual(
      [h(gym)!.month.given, h(gym)!.month.paused],
      [0, true],
      'paused: nothing new (7a)'
    );
    assert.equal(
      b.sums.INR.heads,
      [groceries, cleaning, repairs, gym].reduce(
        (t, x) => t + h(x)!.balance,
        0
      ),
      "stopped heads' money counted once"
    );
    assert.deepEqual(
      (await e.headEntries(ws, groceries, jan))
        .filter(r => r.wasHead)
        .map(r => [r.wasHead, r.amount]),
      [['Vegetables', 100000]]
    );
    assert.deepEqual(
      (await e.headless(ws, jan)).rows.map(r => r.amount),
      [20000]
    );

    // A spend with a date before the close, typed late, makes the head not zero
    // on the first day of January. The head stays open, and the Log shows this
    // (5).
    await spend(newspaper, 10000, '2026-12-30');
    const after = await e.budget(ws, jan);
    assert.deepEqual(
      [
        after.heads.find(x => x.id === newspaper)!.stopped,
        (await e.headless(ws, jan)).rows.length,
      ],
      [false, 0]
    );
    const row = (await e.log(ws, jan)).rows.find(r => r.type === 'model');
    assert.deepEqual(
      row!.open!.map(x => [x.name, x.left]),
      [['Newspaper', -10000]]
    );

    // A chain (review A.11): Vegetables merged into Groceries, and Groceries
    // merges into Cleaning from February.
    // A spend on Vegetables, typed late for February, counts in Cleaning.
    // It counts on the page of Cleaning and in that month.
    const d2 = await e.startDraft(ws, '2027-02-01', 'Fold food', jan);
    await e.planHead(ws, d2, groceries, {
      stop: {how: 'merge', into: [{head: cleaning, part: 10000}]},
    });
    await e.makeLive(ws, d2, jan);
    const feb = '2027-02-05';
    await spend(vegetables, 5000, '2027-02-03');
    const fb = await e.budget(ws, feb);
    assert.equal(fb.heads.find(x => x.id === cleaning)!.month.spent, 5000);
    assert.deepEqual(
      (await e.headEntries(ws, cleaning, feb))
        .filter(r => r.wasHead)
        .map(r => [r.wasHead, r.amount]),
      [['Vegetables', 5000]]
    );
    const pv = await e.pivot(
      ws,
      {rows: 'head', cols: 'none', fig: 'spent', range: '2027-02..2027-02'},
      feb
    );
    assert.deepEqual(
      pv.tables[0].rows.map(r => [r.key, r.total]),
      [[cleaning, 5000]],
      'the pivot agrees with Budget (review A.5)'
    );
    assert.deepEqual(e.attention(), []);
  }
);

test(
  'the projection and what-if (step 5, part 3): twelve months, live beside a draft; a scenario made into a draft',
  opts,
  async () => {
    const {device} = await signedUp('earner');
    const e = device.engine;
    const ws = (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id;
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const nov = '2026-11-01';
    await e.setExpected(ws, nov, 18000000);
    const bank = await e.addAccount(ws, {
      name: 'Savings',
      type: 'savings',
      currency: 'INR',
      opening: 10000000,
      opened: nov,
    });
    const [food, goals] = [
      await e.addGroup(ws, 'Food', 'red'),
      await e.addGroup(ws, 'Goals', 'blue'),
    ];
    const groceries = await e.addHead(ws, {
      name: 'Groceries',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 1200000,
      from: nov,
    });
    const vegetables = await e.addHead(ws, {
      name: 'Vegetables',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 300000,
      from: nov,
    });
    const car = await e.addHead(ws, {
      name: 'Car',
      group: goals,
      currency: 'INR',
      kind: 'target',
      target: 60000000,
      by: '2027-12-31',
      refill: false,
      from: nov,
    });
    const dec = '2026-12-21';

    // Only the live plan, from this month (1a).
    // Monthly heads spend what they get.
    // Thus Groceries keeps what it has now (14a).
    const alone = await e.projection(ws, null, dec);
    assert.deepEqual(
      [
        alone.months.length,
        alone.months[0].start,
        alone.months[0].draft,
        alone.draft,
      ],
      [12, '2026-12-01', null, null]
    );
    assert.equal(
      alone.months[1].live.left,
      18000000 - alone.months[1].live.given
    );
    const g0 = alone.heads.find(h => h.id === groceries);
    assert.deepEqual(
      [g0!.live![0], g0!.live![5]],
      [2400000, 2400000],
      "November's and December's, kept"
    );

    // A draft that moves the car to an earlier date, and merges Vegetables
    // into Groceries.
    const d = await e.startDraft(ws, '2027-01-01', 'Car sooner', dec);
    await e.planHead(ws, d, car, {by: '2027-06-30'});
    await e.planHead(ws, d, vegetables, {
      stop: {how: 'merge', into: [{head: groceries, part: 10000}]},
    });
    const p = await e.projection(ws, d, dec);
    assert.deepEqual(
      [p.from, p.months.length, p.draft!.reason],
      ['2027-01-01', 12, 'Car sooner']
    );
    assert.ok(
      p.months[0].draft!.given > p.months[0].live.given,
      'the car saves faster'
    );
    const g = p.heads.find(h => h.id === groceries);
    const v = p.heads.find(h => h.id === vegetables);
    assert.deepEqual(
      [g!.live![0], g!.draft![0], v!.live![0], v!.draft![0]],
      [2400000, 3000000, 600000, null],
      'what Vegetables had carries on'
    );
    const t = p.targets.find(x => x.id === car);
    assert.deepEqual(
      [t!.live!.reached, t!.draft!.reached],
      ['2027-12', '2027-06'],
      'reached in its month: December live, June with the draft'
    );

    // What-if (15a): a copy of the plan as it is now (5a).
    // Then an income is divided by an amount, by a percentage, and the rest
    // (6a).
    const s = await e.newScenario(ws, dec);
    let w = await e.scenarios(ws, dec);
    assert.deepEqual(
      [
        w.now.income,
        w.scenarios[0].name,
        w.scenarios[0].income,
        w.scenarios[0].places.map(x => [x.kind, x.name]),
      ],
      [
        18000000,
        'Scenario 1',
        18000000,
        [
          ['group', 'Food'],
          ['group', 'Goals'],
        ],
      ]
    );
    await e.saveScenario(ws, s, {
      name: 'Bigger savings',
      income: 20000000,
      places: [
        {kind: 'group', id: food, amount: 2000000},
        {kind: 'group', id: goals, part: 3000},
        {kind: 'account', id: bank, rest: true},
      ],
    });
    w = await e.scenarios(ws, dec);
    assert.deepEqual(
      [w.scenarios[0].places.map(x => x.n), w.scenarios[0].left],
      [[2000000, 6000000, 12000000], 0]
    );
    // Made into a draft (7a): Food divides as its heads get money now.
    // The draft does not include an account or the money saved for a target.
    const made = await e.draftFromScenario(ws, s, dec);
    assert.deepEqual(made.skipped, ['Savings', 'Car']);
    const dv = await e.draft(ws, made.draft, null, dec);
    /**
     * Get the amount for a head in the draft.
     *
     * @param id - The ID of the head.
     * @returns The amount, or undefined if the draft does not have the head.
     */
    const planned = (id: string) =>
      dv.groups.flatMap(x => x.heads).find(h => h.id === id)?.draft.amount;
    assert.deepEqual(
      [
        dv.reason,
        dv.month,
        planned(groceries),
        planned(vegetables),
        dv.check.expected!.draft,
      ],
      ['Bigger savings', '2027-01-01', 1600000, 400000, 20000000]
    );
    await e.newScenario(ws, dec);
    await e.newScenario(ws, dec);
    await assert.rejects(e.newScenario(ws, dec), /Three at most/);
    await e.deleteScenario(ws, s);
    assert.deepEqual(
      (await e.scenarios(ws, dec)).scenarios.map(x => x.name),
      ['Scenario 2', 'Scenario 3']
    );
    assert.deepEqual(e.attention(), []);
  }
);

test(
  "the month's day (step 5, part 4): the last working day from February, a draft moved, a month started early and undone",
  opts,
  async () => {
    const {device} = await signedUp('earner');
    const e = device.engine;
    const ws = (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id;
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const nov = '2026-11-01';
    const bank = await e.addAccount(ws, {
      name: 'Savings',
      type: 'savings',
      currency: 'INR',
      opening: 10000000,
      opened: nov,
    });
    const food = await e.addGroup(ws, 'Food', 'red');
    const groceries = await e.addHead(ws, {
      name: 'Groceries',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 1200000,
      from: nov,
    });
    const dec = '2026-12-21';
    const march = await e.startDraft(ws, '2027-03-01', 'Spring', dec);
    await e.planHead(ws, march, groceries, {amount: 1300000});

    await assert.rejects(
      e.setDay(ws, '2026-12', {day: 5}, dec),
      /month started\./
    );
    await e.setDay(ws, '2027-02', {rule: 'last_working'}, dec);
    const jan = await e.budget(ws, '2027-01-10');
    assert.deepEqual(
      [jan.month!.name, jan.month!.of, jan.month!.nextStart],
      ['2027-01', 28, '2027-01-29'],
      'January runs short, to 28 Jan'
    );
    const feb = await e.budget(ws, '2027-01-29');
    assert.deepEqual(
      [feb.month!.name, feb.month!.start, feb.heads[0].month.given],
      ['2027-02', '2027-01-29', 1200000],
      'February from Fri 29 Jan: its whole amount (2a)'
    );

    // A draft keeps its date (6b).
    // The draft must move before it becomes live.
    const d = await e.draft(ws, march, null, dec);
    assert.deepEqual(d.moved, {name: '2027-03', to: '2027-02-26'});
    await assert.rejects(e.makeLive(ws, march, dec), /Move it first/);
    await e.editDraft(ws, march, {month: '2027-02-26'}, dec);
    assert.equal((await e.draft(ws, march, null, dec)).moved, null);
    await e.makeLive(ws, march, dec);
    await assert.rejects(
      e.setDay(ws, '2027-03', {day: 5}, dec),
      /Spring is live from March 2027: its month would move/
    );

    // March starts early, 4 days before Fri 26 Feb.
    // This start is undone on the same day, and then it occurs again.
    // Then a spend makes it stay (4b).
    const day = '2027-02-22';
    assert.deepEqual((await e.budget(ws, day)).days!.early, {
      name: '2027-03',
      planned: '2027-02-26',
    });
    await e.startEarly(ws, day);
    let b = await e.budget(ws, day);
    assert.deepEqual(
      [b.month!.name, b.month!.start, b.days!.undo, b.heads[0].month.given],
      ['2027-03', day, {name: '2027-03', spent: false}, 1300000]
    );
    await assert.rejects(e.undoEarly(ws, '2027-02-23'), /Only on the day/);
    await e.undoEarly(ws, day);
    assert.equal((await e.budget(ws, day)).month!.name, '2027-02');
    await e.startEarly(ws, day);
    await e.addEntry(ws, 'spend', {
      account: bank,
      head: groceries,
      amount: 100000,
      date: day,
    });
    b = await e.budget(ws, day);
    assert.deepEqual(
      [b.days!.undo!.spent, b.heads[0].month.spent],
      [true, 100000],
      'the spend counts in March'
    );
    await assert.rejects(e.undoEarly(ws, day), /Someone spent money from it/);
    assert.deepEqual(e.attention(), []);
  }
);

test(
  "analytics (step 6, part 1): a range of months, moves in got, refunds in spent, a model's change, dollars added up in rupees",
  opts,
  async () => {
    const {device} = await signedUp('earner');
    const e = device.engine;
    const ws = (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id;
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const nov = '2026-11-01';
    const bank = await e.addAccount(ws, {
      name: 'Savings',
      type: 'savings',
      currency: 'INR',
      opening: 100000000,
      opened: nov,
    });
    const usd = await e.addAccount(ws, {
      name: 'Travel card',
      type: 'wallet',
      currency: 'USD',
      opening: 100000,
      opened: nov,
    });
    const food = await e.addGroup(ws, 'Food', 'red');
    const fun = await e.addGroup(ws, 'Fun', 'blue');
    const groceries = await e.addHead(ws, {
      name: 'Groceries',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 1200000,
      from: nov,
    });
    const holiday = await e.addHead(ws, {
      name: 'Holiday',
      group: food,
      currency: 'INR',
      kind: 'yearly',
      amount: 12000000,
      from: nov,
    });
    const travel = await e.addHead(ws, {
      name: 'Travel',
      group: fun,
      currency: 'USD',
      kind: 'monthly',
      amount: 10000,
      amount_main: 830000,
      from: nov,
    }); // $100.00 = ₹8,300.00
    await e.addEntry(ws, 'spend', {
      account: bank,
      head: groceries,
      amount: 1300000,
      date: '2026-11-10',
    });
    await e.addEntry(ws, 'refund', {
      account: bank,
      head: groceries,
      amount: 50000,
      date: '2026-11-12',
    });
    await e.addMove(ws, {
      from: holiday,
      to: groceries,
      amount: 200000,
      date: '2026-12-02',
    });
    await e.addEntry(ws, 'spend', {
      account: bank,
      head: travel,
      amount: 420000,
      amount_head: 5000,
      date: '2026-12-05',
    }); // Rupees for dollars: ₹4,200.00.
    await e.addEntry(ws, 'spend', {
      account: usd,
      head: travel,
      amount: 1000,
      amount_main: 83000,
      date: '2026-12-06',
    }); // Dollars, with rupees (version 24).
    const d = await e.startDraft(
      ws,
      '2027-01-01',
      'More for food',
      '2026-12-21'
    );
    await e.planHead(ws, d, groceries, {amount: 1400000});
    await e.makeLive(ws, d, '2026-12-21');
    await e.syncAll();

    const today = '2027-01-15';
    const a = await e.analytics(ws, '2026-11..2027-01', today);
    /**
     * Find a head in the analytics.
     *
     * @param id - The ID of the head.
     * @returns The head, or undefined if the analytics do not have it.
     */
    const h = (id: string) => a.heads.find(x => x.id === id);
    assert.deepEqual(
      [a.months, a.currencies, a.groups.map(g => g.name)],
      [
        ['2026-11', '2026-12', '2027-01'],
        ['INR', 'USD'],
        ['Food', 'Fun'],
      ]
    );
    assert.deepEqual(
      h(groceries)!.cells.map(c => [c?.got, c?.spent]),
      [
        [1200000, 1250000],
        [1400000, 0],
        [1400000, 0],
      ],
      "a move counts in got (1a); refunds come off spent (2a); January's model"
    );
    assert.deepEqual(
      h(holiday)!.cells.map(c => [c?.got, c?.planned]),
      [
        [1000000, 1000000],
        [800000, 1000000],
        [1000000, 1000000],
      ]
    );
    assert.deepEqual(
      h(travel)!.cells.map(c => c?.spent),
      [0, 6000, 0]
    );
    assert.deepEqual(
      h(travel)!.main,
      [
        {got: 830000, spent: 0, missing: 0},
        {got: 830000, spent: 503000, missing: 0},
        {got: 830000, spent: 0, missing: 0},
      ],
      "at the head's rate; spends at their own (5a)"
    );
    /**
     * Get the rows for `totals` from the heads in the analytics.
     *
     * @param cur - A currency, or null for all the heads.
     * @returns For each head: its kind, its cells and its `main` value.
     */
    const rows = (cur: string | null) =>
      a.heads
        .filter(x => !cur || x.currency === cur)
        .map(x => ({kind: x.kind, cells: x.cells, main: x.main}));
    assert.deepEqual(
      totals(rows('INR'), 3, false).map(t => t.under),
      [-50000, 1400000, 1400000],
      'monthly heads only (4a)'
    );
    assert.deepEqual(
      totals(rows(null), 3, true).map(t => [
        t.monthlyGot,
        t.monthlySpent,
        t.missing,
      ]),
      [
        [2030000, 1250000, 0],
        [2230000, 503000, 0],
        [2230000, 0, 0],
      ]
    );
    const last12 = await e.analytics(ws, null, today);
    assert.deepEqual(
      [last12.range, last12.from, last12.to, last12.months.length],
      ['12', '2026-11', '2027-01', 3],
      'from the first month anything had'
    );
    const m = await e.headMonth(ws, groceries, '2026-11', today);
    assert.deepEqual(
      [m.given, m.spent, m.refunded, m.got, m.left, m.entries.map(x => x.type)],
      [1200000, 1300000, 50000, 1200000, -50000, ['refund', 'spend']]
    );
    await assert.rejects(
      e.headMonth(ws, groceries, '2026-10', today),
      /is not there/
    );
  }
);

test(
  "tags, pivots and saved views (step 6, part 2): two tags counted once, a spend's rupees filled from its head, renaming a tag, a view",
  opts,
  async () => {
    const {device} = await signedUp('earner');
    const e = device.engine;
    const ws = (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id;
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const nov = '2026-11-01';
    const bank = await e.addAccount(ws, {
      name: 'Savings',
      type: 'savings',
      currency: 'INR',
      opening: 100000000,
      opened: nov,
    });
    const usd = await e.addAccount(ws, {
      name: 'Dollar wallet',
      type: 'wallet',
      currency: 'USD',
      opening: 100000,
      opened: nov,
    });
    const food = await e.addGroup(ws, 'Food', 'red');
    const groceries = await e.addHead(ws, {
      name: 'Groceries',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 1200000,
      from: nov,
    });
    const travel = await e.addHead(ws, {
      name: 'Travel',
      group: food,
      currency: 'USD',
      kind: 'monthly',
      amount: 10000,
      amount_main: 830000,
      from: nov,
    });
    const sweets = await e.addEntry(ws, 'spend', {
      account: bank,
      head: groceries,
      amount: 300000,
      date: '2026-12-10',
      tags: ['guests', 'diwali'],
    });
    await e.addEntry(ws, 'spend', {
      account: bank,
      head: groceries,
      amount: 100000,
      date: '2026-11-10',
      tags: ['guests'],
    });
    await e.addEntry(ws, 'spend', {
      account: bank,
      head: groceries,
      amount: 50000,
      date: '2026-11-12',
    });
    const duty = await e.addEntry(ws, 'spend', {
      account: usd,
      head: groceries,
      amount: 1000,
      amount_head: 83000,
      date: '2026-12-15',
    });
    await assert.rejects(
      e.addEntry(ws, 'spend', {
        account: usd,
        head: travel,
        amount: 2000,
        date: '2026-12-15',
      }),
      /missing_field|missing/,
      'dollars on a dollar head: rupees asked (15b)'
    );
    await e.addEntry(ws, 'spend', {
      account: usd,
      head: travel,
      amount: 2000,
      amount_main: 166000,
      date: '2026-12-15',
    });
    await e.addEntry(ws, 'income', {
      account: bank,
      amount: 5000000,
      kind: 'salary',
      whose: (await e.members(ws))[0].userId,
      date: '2026-12-01',
      tags: ['salary'],
    });
    await e.syncAll();
    const today = '2026-12-20';
    const range = '2026-11..2026-12';
    assert.deepEqual(
      (await e.tagEntries(ws, 'guests')).entries.map(x => x.amount),
      [300000, 100000]
    );
    assert.equal(
      (await e.headEntries(ws, groceries, today)).find(x => x.id === duty)
        ?.amount_main,
      83000,
      "filled from its head's amount (15b)"
    );

    const byTag = await e.pivot(
      ws,
      {rows: 'tag', cols: 'month', fig: 'spent', range},
      today
    );
    const [inr, dollars] = byTag.tables;
    const {cols_: tagCols} = byTag;
    /**
     * Find a row in the table for INR.
     *
     * @param k - The key of the row.
     * @returns The row, or undefined if the table does not have it.
     */
    const row = (k: string) => inr.rows.find(r => r.key === k);
    assert.deepEqual(
      [tagCols, inr.currency, dollars.currency],
      [['2026-11', '2026-12'], 'INR', 'USD']
    );
    assert.deepEqual(
      [
        row('guests')!.cells,
        row('diwali')!.cells,
        row('')!.cells,
        row('')!.label,
      ],
      [[100000, 300000], [null, 300000], [50000, 83000], 'No tag']
    );
    assert.deepEqual(
      [inr.foot.cells, inr.foot.total],
      [[150000, 383000], 533000],
      'the two-tag spend once in the totals'
    );
    assert.deepEqual(dollars.foot.cells, [null, 2000]);
    const added = await e.pivot(
      ws,
      {rows: 'tag', cols: 'none', fig: 'spent', range, in: 'main'},
      today
    );
    assert.deepEqual(
      [added.tables.length, added.tables[0].foot.total, added.missing],
      [1, 699000, 0],
      "rupees and the dollars' rupees"
    );
    const got = await e.pivot(
      ws,
      {rows: 'head', cols: 'none', fig: 'got', range, in: 'main'},
      today
    );
    assert.deepEqual(
      got.tables[0].rows.map(r => [r.label, r.total]),
      [
        ['Groceries', 2400000],
        ['Travel', 1660000],
      ]
    );
    assert.equal(
      (await e.pivot(ws, {rows: 'tag', fig: 'got', range}, today)).blank,
      true,
      "got is a head's (7b)"
    );
    const who = await e.pivot(
      ws,
      {rows: 'recorded', cols: 'none', fig: 'count', range},
      today
    );
    assert.deepEqual(
      who.tables[0].rows.map(r => [r.label, r.total]),
      [['You', 6]]
    );
    const filtered = await e.pivot(
      ws,
      {rows: 'head', cols: 'none', fig: 'spent', range, tag: 'guests'},
      today
    );
    assert.equal(filtered.tables[0].foot.total, 400000);

    assert.deepEqual(await e.retag(ws, 'guests', 'family'), {
      changed: 2,
      left: 0,
    });
    assert.deepEqual(
      await e.retag(ws, 'diwali', 'family'),
      {changed: 1, left: 0},
      'merged with one already there'
    );
    assert.deepEqual(
      (await e.tags(ws)).map(t => [t.tag, t.count]),
      [
        ['family', 2],
        ['salary', 1],
      ]
    );
    assert.deepEqual(
      (await e.tagEntries(ws, 'family')).entries.find(x => x.id === sweets)!
        .tags,
      ['family']
    );
    assert.deepEqual(await e.retag(ws, 'family', null), {changed: 2, left: 0});

    const v = await e.saveView(ws, null, {
      name: 'Food by tag',
      path: '/analytics/pivot',
      query: 'rows=tag&cols=quarter',
      who: 'all',
    });
    assert.deepEqual(
      (await e.views(ws)).map(x => [x.id, x.name, x.mine, x.may, x.copy]),
      [[v, 'Food by tag', true, true, false]]
    );
    await e.saveView(ws, v, {
      name: 'Food by tag',
      path: '/analytics/pivot',
      query: 'rows=head',
      who: 'me',
    });
    assert.equal((await e.views(ws))[0].query, 'rows=head');
    await e.deleteView(ws, v);
    assert.deepEqual(await e.views(ws), []);
  }
);

test(
  'exports and the monthly reminder (step 6, part 3): the files, recorded, the reminder snoozed, done and off, Backed up',
  opts,
  async () => {
    const {device} = await signedUp('earner');
    const e = device.engine;
    const ws = (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id;
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const today = localDay();
    await e.syncAll();
    assert.deepEqual(
      (await e.upcomingReminders(ws)).filter(r => r.kind === 'export'),
      [],
      'nothing to back up yet'
    );
    const bank = await e.addAccount(ws, {
      name: 'Savings',
      type: 'savings',
      currency: 'INR',
      opening: 100000000,
      opened: '2026-11-01',
    });
    const food = await e.addGroup(ws, 'Food', 'red');
    const groceries = await e.addHead(ws, {
      name: 'Groceries',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 1200000,
      from: '2026-11-01',
    });
    await e.addEntry(ws, 'spend', {
      account: bank,
      head: groceries,
      amount: 125050,
      date: '2026-11-10',
      note: '=SUM(A1)',
      tags: ['guests', 'diwali'],
    });
    await e.syncAll();
    /**
     * List the export reminders.
     *
     * @returns The reminders.
     */
    const exports = async () =>
      (await e.upcomingReminders(ws)).filter(r => r.kind === 'export');
    const first = await exports();
    assert.ok(
      first.length >= 1 &&
        first.every(r => r.due > today && r.due.endsWith('-01')),
      "each next month's first day (8a)"
    );
    assert.match(first[0].text, /^Export your data: \w+ started$/);

    const until = Date.now() + 3_600_000;
    await e.setExportRemind(ws, until);
    await e.syncAll();
    assert.equal(
      (await exports()).find(r => r.when.startsWith('snooze'))?.sendAt,
      until,
      'snoozed to its time (7a)'
    );
    assert.equal((await e.exportStatus(ws, today)).backedUp, false);

    const zipped = await e.exportData(ws, 'csv', today);
    assert.equal(zipped.name, `tallybound-Personal-${today}.zip`);
    const text = new TextDecoder().decode(zipped.bytes);
    assert.equal(text.slice(0, 2), 'PK');
    for (const file of [
      'entries.csv',
      'accounts.csv',
      'heads.csv',
      'months.csv',
      'import.csv',
    ])
      assert.ok(text.includes(file), file);
    assert.match(
      text,
      /spend,2026-11-10,Savings,1250\.50,INR,,,,Groceries,,INR,,,,'=SUM\(A1\),guests;diwali,/,
      'names and decimals; a formula kept from running'
    );
    assert.match(
      text,
      /2026-11-10,-1250\.50,'=SUM\(A1\),spend,Groceries,Savings,guests;diwali/,
      "Import's template (3b)"
    );
    await e.syncAll();
    const status = await e.exportStatus(ws, today);
    assert.deepEqual(
      [status.last!.kind, status.last!.byName, status.mine, status.backedUp],
      ['csv', 'you', today, true]
    );
    assert.equal(
      (await exports()).find(r => r.when.startsWith('snooze')),
      undefined,
      'done this month: the snooze withdrawn'
    );

    const json = JSON.parse(
      new TextDecoder().decode((await e.exportData(ws, 'json', today)).bytes)
    );
    assert.deepEqual(
      [json.rules, json.records.spend.length, json.records.spend[0].tags],
      [27, 1, ['guests', 'diwali']]
    );
    assert.ok(
      readers
        .listOf(json.history, readers.rec)
        .some(
          c =>
            c.type === 'spend' &&
            c.action === 'create' &&
            readers.rec(c.fields).account === bank
        ),
      'the history, IDs as hex (4b)'
    );
    const db = await e.exportData(ws, 'db', today);
    assert.equal(
      new TextDecoder().decode(db.bytes.slice(0, 15)),
      'SQLite format 3'
    );
    // Offline, the JSON has the data that the screens show.
    // A spend that waits for the device to send it is in it.
    // A spend that this device deleted and did not send is not in it
    // (review A.9).
    device.offline = true;
    const later = await e.addEntry(ws, 'spend', {
      account: bank,
      head: groceries,
      amount: 5000,
      date: '2026-11-12',
    });
    await e.deleteEntry(ws, 'spend', json.records.spend[0].id);
    const off = JSON.parse(
      new TextDecoder().decode((await e.exportData(ws, 'json', today)).bytes)
    );
    assert.deepEqual(
      readers.listOf(off.records.spend, readers.rec).map(x => x.id),
      [later]
    );
    device.offline = false;
    await e.syncAll();

    await e.setExportRemind(ws, 'off');
    await e.syncAll();
    assert.deepEqual(await exports(), [], "Don't remind me again (20a)");
    assert.equal((await e.exportStatus(ws, today)).off, true);
    await e.setExportRemind(ws, null);
    await e.setReminderPrefs({off: ['export']});
    await e.syncAll();
    assert.deepEqual(
      await exports(),
      [],
      "the switch in Settings' Reminders (8a)"
    );
    await e.setAutoExport(ws, {every: 'month', to: 'folder'}, true);
    assert.deepEqual((await e.exportStatus(ws, today)).myAuto, {
      every: 'month',
      to: 'folder',
    });
  }
);

test(
  'the SQL console (step 6, part 4): a read-only copy in minor units with currencies and changes, snippets, a saved query with its variables',
  opts,
  async () => {
    const {device} = await signedUp('earner');
    const e = device.engine;
    const ws = (await e.listWorkspaces()).find(w => w.kind === 'personal')!.id;
    await e.setMainCurrency(ws, 'INR');
    await e.setMonthDay(ws, 1);
    const bank = await e.addAccount(ws, {
      name: 'Savings',
      type: 'savings',
      currency: 'INR',
      opening: 100000000,
      opened: '2026-11-01',
    });
    await e.addAccount(ws, {
      name: 'Yen',
      type: 'cash',
      currency: 'JPY',
      opening: 5000,
      opened: '2026-11-01',
    });
    const food = await e.addGroup(ws, 'Food', 'red');
    const groceries = await e.addHead(ws, {
      name: 'Groceries',
      group: food,
      currency: 'INR',
      kind: 'monthly',
      amount: 1200000,
      from: '2026-11-01',
    });
    await e.addEntry(ws, 'spend', {
      account: bank,
      head: groceries,
      amount: 125050,
      date: '2026-11-10',
      tags: ['diwali'],
    });
    await e.syncAll();

    const c = await e.consoleCopy(ws);
    assert.equal(c.console, true, 'an earner has the console (2a)');
    assert.deepEqual(
      c.tables.map(t => t.name),
      [
        'entries',
        'accounts',
        'heads',
        'months',
        'groups',
        'entry_tags',
        'members',
        'currencies',
        'changes',
      ]
    );
    assert.deepEqual(
      c.tables
        .find(t => t.name === 'currencies')!
        .columns.map(x => [x.name, x.type]),
      [
        ['currency', 'text'],
        ['minor', 'integer'],
      ]
    );
    for (const t of c.tables) {
      assert.ok(t.about, `${t.name} says what it holds`);
      for (const col of t.columns)
        assert.ok(col.about, `${t.name}.${col.name} says what it holds`);
    }
    assert.deepEqual(
      c.tables
        .find(t => t.name === 'accounts')!
        .columns.find(x => x.name === 'name')!.samples,
      ['Savings', 'Yen'],
      'a few of its values'
    );
    const {default: init} = await import('@sqlite.org/sqlite-wasm');
    const {openCopy, runQuery} = await import('../src/sqlcopy.ts');
    const s = await init();
    const db = openCopy(s, c.bytes);
    /**
     * Run a query on the copy of the export.
     *
     * @param sql - The query.
     * @returns The rows of the result.
     */
    const q = (sql: string) => runQuery(s, db, sql, []).rows;
    assert.deepEqual(
      q('select kind, amount, currency, minor, main_currency from entries'),
      [['spend', 125050, 'INR', 2, null]],
      'minor units, exact (1a)'
    );
    assert.deepEqual(
      q('select currency, minor from currencies order by currency'),
      [
        ['INR', 2],
        ['JPY', 0],
      ]
    );
    assert.deepEqual(q('select name, opening from accounts order by name'), [
      ['Savings', 100000000],
      ['Yen', 5000],
    ]);
    assert.ok(
      readers.num(
        q(
          "select count(*) from changes where kind = 'spend' and action = 'create'"
        )[0][0]
      ) === 1,
      'the history of changes (9b)'
    );
    db.close();

    const snip = await e.saveSnippet(ws, null, 'spends', "kind = 'spend'");
    await assert.rejects(
      e.saveSnippet(ws, null, 'spends', '1'),
      /A snippet with that name exists/
    );
    await e.saveSnippet(ws, snip, 'spends', "kind = 'spend' and amount > 0");
    assert.deepEqual(
      (await e.consoleCopy(ws)).snippets.map(x => [x.name, x.sql]),
      [['spends', "kind = 'spend' and amount > 0"]]
    );
    const id = await e.saveView(ws, null, {
      name: 'Since',
      path: '/analytics/sql',
      query:
        'select * from entries where {{snippet: spends}} and date >= {{from}}',
      who: 'all',
      vars: [{name: 'from', type: 'date', default: '2026-11-01'}],
    });
    const v = (await e.views(ws)).find(x => x.id === id)!;
    assert.deepEqual(
      [v.path, v.vars, v.may],
      [
        '/analytics/sql',
        [{name: 'from', type: 'date', default: '2026-11-01'}],
        true,
      ]
    );
    await e.deleteSnippet(ws, snip);
    assert.deepEqual((await e.consoleCopy(ws)).snippets, []);
  }
);

// --- Snapshots (step 7) ------------------------------------------------------

// A household with more than 500 changes: two earners and a viewer.
// The laptop of the first earner made the first snapshot.
let big: Promise<{
  a: Awaited<ReturnType<typeof household>>['earner'];
  b: Awaited<ReturnType<typeof join>>;
  viewer: Awaited<ReturnType<typeof join>>;
  ws: string;
  account: string;
  head: string;
}> | null = null;
/**
 * Make the big household one time, and give the same household to each
 * test.
 *
 * @returns The household: the first earner, the second earner, the viewer,
 *   the workspace ID, the account and the head.
 */
function bigHousehold() {
  return (big ??= (async () => {
    const {earner: a, ws} = await household('Big');
    const b = await join(a.device, ws, 'earner');
    const viewer = await join(a.device, ws, 'viewer');
    const e = a.device.engine;
    const day = '2026-01-01';
    await e.setMainCurrency(ws, 'INR');
    const account = await e.addAccount(ws, {
      name: 'Joint',
      type: 'savings',
      currency: 'INR',
      opening: 100000000,
      opened: day,
    });
    await e.setMonthDay(ws, 1);
    await e.setRatio(ws, day, [
      {member: deviceUserHex(a), part: 5000},
      {member: deviceUserHex(b), part: 3000},
      {member: deviceUserHex(viewer), part: 2000},
    ]);
    const head = await e.addHead(ws, {
      name: 'Groceries',
      group: await e.addGroup(ws, 'Food', 'red'),
      currency: 'INR',
      kind: 'monthly',
      amount: 800000,
      from: day,
    });
    for (let i = 0; i < 520; i++) {
      await e['write'](
        ws,
        'spend',
        crypto.getRandomValues(new Uint8Array(16)),
        'create',
        {
          account: wire.fromHex(account),
          head: wire.fromHex(head),
          amount: 1000 + i,
          date: day,
          note: `Row ${i}`,
        },
        false
      );
    }
    await e.sync(ws);
    await e['snapshotting'];
    return {a, b, viewer, ws, account, head};
  })());
}
/**
 * Get the latest snapshot that the server lists for a workspace.
 *
 * @param d - The device that asks.
 * @param ws - The ID of the workspace.
 * @returns The snapshot as listed, with its seq, epoch and device checked.
 * @throws Malformed if a value from the server has an incorrect type.
 */
async function latestSnapshot(
  d: Device,
  ws: string
): Promise<
  Record<string, unknown> & {seq: number; epoch: number; device_id: string}
> {
  const r = await d.engine['get'](
    `workspaces/${f.uuidText(wire.fromHex(ws))}/snapshots`
  );
  const s = readers.rec(r.snapshot, 'snapshot');
  return {
    ...s,
    seq: readers.num(s.seq, 'seq'),
    epoch: readers.num(s.epoch, 'epoch'),
    device_id: readers.str(s.device_id, 'device_id'),
  };
}
/**
 * Get the seq of the snapshot that a device started a workspace from.
 *
 * @param d - The device.
 * @param ws - The ID of the workspace.
 * @returns The `started_from` value, or null if there is none.
 */
const startedFrom = (d: Device, ws: string) =>
  d.engine['db'].selectValue(
    'select started_from from workspaces where id = ?',
    [wire.fromHex(ws)]
  ) ?? null;
/**
 * Count the snapshot downloads of a device.
 *
 * @param d - The device.
 * @returns The number of requests for a snapshot.
 */
const downloads = (d: Device) =>
  d.requests.filter(r => /^GET workspaces\/…\/snapshots\/\d+$/.test(r)).length;

test(
  'a device past 500 changes uploads a snapshot; a new device starts from it and catches up from the log',
  opts,
  async () => {
    const {a, b, ws, account, head} = await bigHousehold();
    const made = await latestSnapshot(a.device, ws);
    assert.ok(
      made.seq >= 500 && made.device_id === a.device.engine.whoami()!.deviceId,
      "the laptop's, at its head"
    );
    await a.device.engine.addEntry(ws, 'spend', {
      account,
      head,
      amount: 5,
      date: '2026-01-02',
      note: 'After it',
    }); // The log moves forward.
    const phone = await Device.create();
    const seen: Array<{got: number; size: number}> = [];
    phone.engine.on(() => {
      const d = phone.engine['downloads'].get(ws);
      if (d) seen.push(d);
    });
    await phone.engine.signIn({
      username: b.username,
      password: PASSWORD,
      deviceName: 'Phone',
    });
    assert.equal(startedFrom(phone, ws), made.seq);
    assert.equal(downloads(phone), 1);
    assert.ok(
      seen.length && seen.at(-1)!.size === made.size,
      'the line says how much'
    );
    assert.deepEqual(
      (await phone.engine.accountEntries(ws, account)).length,
      (await a.device.engine.accountEntries(ws, account)).length
    );
    assert.equal(
      await latestSnapshot(phone, ws).then(s => s.seq),
      made.seq,
      'nor does it upload its own for a week'
    );
    phone.requests.length = 0;
    assert.equal(await phone.engine.reverify(ws), 'ok');
    assert.equal(
      downloads(phone),
      0,
      'checking the workspace replays the whole log'
    );
  }
);

test(
  "a viewer's device starts from it on every open, unless it's been away since before it",
  opts,
  async () => {
    const {viewer, ws} = await bigHousehold();
    const v = viewer.device;
    /**
     * Remove the copy of the viewer, and open the workspace again.
     *
     * @param notified - The `notified_seq` to set before the device opens it.
     * @returns The seq that the device started from, or null if it replayed the
     *   log.
     */
    const reopen = async (notified: number) => {
      v.engine['discardCopy'](ws);
      v.engine['db'].exec({
        sql: 'update workspaces set notified_seq = ?, started_from = null where id = ?',
        bind: [notified, wire.fromHex(ws)],
      });
      v.requests.length = 0;
      // As when the app opens: the list of the account comes first.
      await v.engine.syncAll();
      return startedFrom(v, ws);
    };
    const made = await latestSnapshot(v, ws);
    assert.equal(await reopen(made.seq + 1), made.seq);
    assert.equal(
      await reopen(made.seq - 1),
      null,
      'replayed, so it hears what happened meanwhile'
    );
    assert.equal(downloads(v), 0);
  }
);

/**
 * Make the laptop of the first earner upload a snapshot that it spoiled,
 * signed as its own.
 *
 * @param d - The device that uploads.
 * @param ws - The ID of the workspace.
 * @param spoil - The function that changes the snapshot file before the seal.
 * @param piece - True to change one byte of the sealed file.
 * @returns The seq of the snapshot.
 * @throws Malformed if the key is not bytes.
 */
async function uploadSpoiled(
  d: Device,
  ws: string,
  spoil: (file: Uint8Array, e: Engine) => Uint8Array,
  piece = false
) {
  await d.engine.sync(ws); // At the head. Thus the snapshot is the latest one.
  const e = d.engine;
  const w = await e['open'](ws);
  const me = e['me']();
  const epoch = w.state.epoch;
  const seq = w.appliedSeq;
  let sealed = snap.seal(
    spoil(e['storage'].bytesOf(w.db), e),
    readers.bytes(w.key(epoch, me)),
    w.id,
    seq,
    epoch
  );
  if (piece) (sealed = sealed.slice())[sealed.length - 30] ^= 1;
  const sig = snap.signature(sealed, me.deviceSignSk, w.id, seq, epoch);
  await e.api.upload(`workspaces/${f.uuidText(w.id)}/snapshots`, sealed, {
    'X-Tallybound-Seq': String(seq),
    'X-Tallybound-Epoch': String(epoch),
    'X-Tallybound-Device': f.uuidText(me.deviceId),
    'X-Tallybound-Signature': wire.b64e(sig),
  });
  return seq;
}

test(
  'a snapshot that fails its checks: the log is replayed, Status says why, and every other earner is told',
  opts,
  async () => {
    const {a, b, ws, account} = await bigHousehold();
    const cases: Array<
      [string, (file: Uint8Array, e: Engine) => Uint8Array, boolean, RegExp]
    > = [
      ['a changed piece', x => x, true, /piece of the file was changed/],
      [
        'changed control entries',
        (x, e) => {
          const db = e['storage'].openBytes(x);
          db.exec(
            'delete from control where seq = (select max(seq) from control)'
          );
          const out = e['storage'].bytesOf(db);
          db.close();
          return out;
        },
        false,
        /control entries are not the log's/,
      ],
    ];
    for (const [what, spoil, piece, why] of cases) {
      const seq = await uploadSpoiled(a.device, ws, spoil, piece);
      const phone = await Device.create();
      await phone.engine.signIn({
        username: b.username,
        password: PASSWORD,
        deviceName: 'Phone',
      });
      assert.equal(startedFrom(phone, ws), null, what);
      assert.deepEqual(
        (await phone.engine.accountEntries(ws, account)).length,
        (await a.device.engine.accountEntries(ws, account)).length,
        `${what}: replayed`
      );
      const notes = phone.engine.workspaceProblems(ws).snapshots;
      assert.equal(notes.length, 1);
      assert.match(notes[0].why ?? '', why, what);
      assert.equal(notes[0].seq, seq);
      /**
       * List the reminders that the phone sent to other users.
       *
       * @returns The reminders.
       */
      const told = () =>
        phone.posts
          .filter(p => p.path === 'reminders')
          .flatMap(p => readers.listOf(p.body.reminders, readers.rec))
          // Not the reminders for the user of the phone.
          .filter(r => r.recipient !== phone.engine.whoami()!.userId);
      assert.deepEqual(
        told().map(r => r.recipient),
        [a.device.engine.whoami()!.userId],
        `${what}: the other earner, not the viewer`
      );
      const shown = a.device.engine.openAlert(readers.str(told()[0].sealed));
      assert.match(
        shown!.body,
        /^“?Big”?'s saved copy did not pass the check\. Made by .+'s device on \d+ \w+\. Your devices use the log\.$/
      );
      const note = (await a.device.engine.notifications()).find(
        n => n.kind === 'snapshot-bad' && n.seq === seq
      );
      assert.ok(
        note && /^earner-.+'s Laptop$/.test(note.maker ?? ''),
        `${what}: in the earner's notifications, naming the device`
      );
      await phone.engine.syncAll();
      assert.equal(told().length, 1, 'told once');
      // The phone made its own snapshot after the replay.
      // That snapshot is done before the next upload.
      await phone.engine['snapshotting'];
    }
  }
);

test(
  'after a key rotation a device uploads one at once, under the new key, and a new device opens it',
  opts,
  async () => {
    const {a, b, viewer, ws} = await bigHousehold();
    await a.device.engine.removeMember(
      ws,
      viewer.device.engine.whoami()!.userId.replaceAll('-', '')
    );
    await a.device.engine.syncAll();
    await a.device.engine['snapshotting'];
    const made = await latestSnapshot(a.device, ws);
    assert.deepEqual(
      [made.epoch, made.device_id],
      [1, a.device.engine.whoami()!.deviceId]
    );
    const phone = await Device.create();
    await phone.engine.signIn({
      username: b.username,
      password: PASSWORD,
      deviceName: 'Tablet',
    });
    assert.equal(startedFrom(phone, ws), made.seq);
  }
);

test(
  'Check this workspace: a match; then a copy started from a wrong snapshot is rebuilt, the snapshot replaced, the difference shown until dismissed and told',
  opts,
  async () => {
    const {a, b, ws, account} = await bigHousehold();
    /**
     * Get the amounts of the entries in the account, in sequence, as one text.
     *
     * @param d - The device.
     * @returns The amounts, joined with commas.
     */
    const amounts = async (d: Device) =>
      (await d.engine.accountEntries(ws, account))
        .map(x => String(readers.num(x.amount)))
        .toSorted()
        .join();
    await a.device.engine.checkWorkspace(ws);
    assert.equal(
      (await a.device.engine.savedCopy(ws)).checked!.result,
      'matched'
    );
    // An incorrect snapshot that passes all checks before use: the amount of
    // one spend is changed in it.
    const seq = await uploadSpoiled(a.device, ws, (x, e) => {
      const db = e['storage'].openBytes(x);
      db.exec(
        "update fields set value = (select value from fields where field = 'amount' order by seq desc limit 1 offset 1) where rowid = (select rowid from fields where field = 'amount' order by seq desc limit 1)"
      );
      const out = e['storage'].bytesOf(db);
      db.close();
      return out;
    });
    const phone = await Device.create();
    await phone.engine.signIn({
      username: b.username,
      password: PASSWORD,
      deviceName: 'Phone',
    });
    assert.equal(
      startedFrom(phone, ws),
      seq,
      'it passed the checks before use'
    );
    assert.notEqual(await amounts(phone), await amounts(a.device));
    await phone.engine.checkWorkspace(ws);
    assert.equal(
      await amounts(phone),
      await amounts(a.device),
      'rebuilt from the log'
    );
    const shown = (await phone.engine.listWorkspaces()).find(
      w => w.id === ws
    )!.snapshotNotice;
    assert.deepEqual(
      [shown!.seq, shown!.mine, shown!.replaced],
      [seq, true, true]
    );
    assert.match(shown!.maker ?? '', /'s Laptop$/);
    const latest = await latestSnapshot(phone, ws);
    assert.ok(
      latest.seq >= seq && latest.device_id === phone.engine.whoami()!.deviceId,
      'a new one in its place'
    );
    const told = phone.posts
      .filter(p => p.path === 'reminders')
      .flatMap(p => readers.listOf(p.body.reminders, readers.rec))
      .filter(r => r.recipient === a.device.engine.whoami()!.userId);
    assert.equal(told.length, 1);
    assert.match(
      a.device.engine.openAlert(readers.str(told[0].sealed))!.body,
      /saved copy was different from its log\. Made by .+'s device/
    );
    assert.equal(
      (await phone.engine.savedCopy(ws)).checked!.result,
      'differed'
    );
    phone.engine.dismissSnapshotNotice(ws);
    assert.equal(
      (await phone.engine.listWorkspaces()).find(w => w.id === ws)!
        .snapshotNotice,
      null
    );
    assert.equal(
      phone.engine.workspaceProblems(ws).snapshots.at(-1)!.kind,
      'differed',
      'still in Status'
    );
  }
);

test(
  "an earner's device checks each workspace by itself once a month, the first a month after it got its copy",
  opts,
  async () => {
    const {a, ws} = await bigHousehold();
    const e = a.device.engine;
    /**
     * Get the time of the last check of the workspace.
     *
     * @returns The `checked_at` value.
     */
    const at = () =>
      e['db'].selectValue('select checked_at from workspaces where id = ?', [
        wire.fromHex(ws),
      ]);
    e['db'].exec({
      sql: 'update workspaces set checked_at = null, check_result = null where id = ?',
      bind: [wire.fromHex(ws)],
    });
    await a.device.engine.syncAll();
    await e['snapshotting'];
    const first = at();
    assert.ok(
      first && (await a.device.engine.savedCopy(ws)).checked === null,
      'not checked yet: counted from now'
    );
    e['db'].exec({
      sql: 'update workspaces set checked_at = ? where id = ?',
      bind: [Date.now() - 31 * 86_400_000, wire.fromHex(ws)],
    });
    await a.device.engine.syncAll();
    await e['snapshotting'];
    assert.equal(
      (await a.device.engine.savedCopy(ws)).checked!.result,
      'matched'
    );
    assert.ok(readers.num(at()) > readers.num(first));
  }
);
