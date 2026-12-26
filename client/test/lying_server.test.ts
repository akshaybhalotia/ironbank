// The tests of a server that lies (protocol.md, "Detecting tampering by the
// server"). The tests change the responses of the real server on the way to
// the device. Each test is one row of that table, or another lie that devices
// must find. The tests must have a server from bin/e2e.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {
  Device,
  PASSWORD,
  household as emptyHousehold,
  join,
  lockedDevice,
  opts,
  signedUp,
} from './helpers.ts';
import * as wire from '../src/wire.ts';
import * as f from '../src/formats.ts';
import {RULES_VERSION} from '../src/content.ts';
import * as readers from '../src/check.ts';

// The JSON of the server, as this test changes it. Its type is loose on
// purpose.
type Json = Record<string, unknown>;
/**
 * Read the entries of a response of the server.
 *
 * @param b - The JSON of the response.
 * @returns The entries.
 * @throws Malformed if `entries` is not a list of objects.
 */
const entriesOf = (b: Record<string, unknown>): Json[] =>
  readers.listOf(b.entries, readers.rec);

await wire.ready;
const {sodium} = wire;

/**
 * Find the list at a key of the JSON of the server.
 *
 * The function gives the list itself, not a copy. Thus a change to the list
 * changes the JSON.
 *
 * @param body - The JSON.
 * @param key - The key of the list.
 * @returns The list.
 * @throws Malformed if the value is not a list of objects.
 */
function listAt(body: Json, key: string): Json[] {
  const list = body[key];
  if (!Array.isArray(list) || !list.every(readers.isRec))
    throw new readers.Malformed(`${key} isn't a list of objects`);
  return list;
}

/**
 * Find if a path is a request for a page of the Log of a workspace.
 *
 * @param path - The path, with its query.
 * @returns True if it is.
 */
const isLog = (path: string) => /^workspaces\/[0-9a-f-]+\/log\?/.test(path);
/**
 * Find the changes in a page of the Log.
 *
 * @param body - The JSON of the page.
 * @returns The entries of the kind "change".
 * @throws Malformed if `entries` is not a list of objects.
 */
const changes = (body: Json) =>
  listAt(body, 'entries').filter(e => e.kind === 'change');

/**
 * Make a household with an earner and a spender, who both synced.
 *
 * The earner also has a second device ("reader") that read all the data from
 * an honest server. Then the laptop of the earner writes, and the server lies
 * one time, in the next read of the reader.
 *
 * @returns The earner, the spender (`joiner`), the ID of the workspace (`ws`)
 *   and the reader.
 */
async function household() {
  const {earner, ws} = await emptyHousehold();
  const joiner = await join(earner.device, ws, 'spender');
  await joiner.device.engine.syncAll();
  const reader = await Device.create();
  await reader.engine.signIn({
    username: earner.username,
    password: PASSWORD,
    deviceName: 'Second laptop',
  });
  await earner.device.engine.syncAll();
  return {earner, joiner, ws, reader};
}

/**
 * Make the server lie one time to a device, in the next page of the Log that
 * has entries.
 *
 * @param d - The device.
 * @param lie - The function that changes the JSON of the page.
 */
function lieOnce(d: Device, lie: (body: Json) => void) {
  d.rewrite = (path, body) => {
    if (!isLog(path) || !listAt(body, 'entries').length) return;
    d.rewrite = null;
    lie(body);
  };
}

/**
 * Find a workspace in the list of a device.
 *
 * @param d - The device.
 * @param ws - The ID of the workspace.
 * @returns The workspace.
 */
const workspace = async (d: Device, ws: string) =>
  (await d.engine.listWorkspaces()).find(w => w.id === ws)!;
/**
 * List the verdict of each problem with the server that a device recorded for
 * a workspace.
 *
 * @param d - The device.
 * @param ws - The ID of the workspace.
 * @returns The verdicts.
 */
const verdicts = (d: Device, ws: string) =>
  d.engine.workspaceProblems(ws).serverProblems.map(p => p.verdict);
/**
 * Decode the envelope of an entry.
 *
 * @param e - The entry, as the server lists it.
 * @returns The decoded envelope.
 * @throws Malformed if `envelope` is not text.
 * @throws WireError if the envelope is not base64url or not CBOR.
 */
const env = (e: Json) => wire.decode(wire.b64d(readers.str(e.envelope)));
/**
 * Add an entry at the end of a page of the Log, with the next seq.
 *
 * @param body - The JSON of the page.
 * @param entry - The entry.
 * @throws Malformed if `entries` is not a list of objects, if the page has no
 *   entries, or if the seq of the last entry is not a number.
 */
const append = (body: Json, entry: Json) => {
  const entries = listAt(body, 'entries');
  entries.push({...entry, seq: readers.num(entries.at(-1)?.seq) + 1});
};

/**
 * Find the type of a control entry that the server lists.
 *
 * @param x - The entry, as the server lists it.
 * @returns The type, or null for a change.
 * @throws Malformed if the body is not text.
 */
function controlType(x: Json): wire.Value | null | undefined {
  return x.kind === 'control'
    ? wire.decode(wire.b64d(readers.str(x.body))).type
    : null;
}

/**
 * Make a join request as the server lists it.
 *
 * The function signs it with the key of the invite, as only the holder of the
 * link can.
 *
 * @param secret - The secret of the invite link.
 * @param ws - The ID of the workspace.
 * @param inviteId - The ID of the invite.
 * @param who - The device of the user who asks to join.
 * @returns The join request.
 * @throws AssertionError if the device is not signed in.
 * @throws Malformed if the account of the device has no identity seed.
 */
function listedRequest(
  secret: Uint8Array,
  ws: Uint8Array,
  inviteId: Uint8Array,
  who: Device
): Json {
  const a = who.engine['account'];
  assert.ok(a, 'signed in');
  const exchangePk = who.engine['me']().exchangePk;
  const identityPk = sodium.crypto_sign_seed_keypair(
    readers.bytes(a.identity_seed)
  ).publicKey;
  const signed = wire.joinSigningInput(
    ws,
    inviteId,
    a.user_id,
    identityPk,
    exchangePk
  );
  const proof = sodium.crypto_sign_detached(
    signed,
    sodium.crypto_sign_seed_keypair(wire.inviteSeed(secret)).privateKey
  );
  return {
    invite_id: f.uuidText(inviteId),
    user_id: f.uuidText(a.user_id),
    username: 'someone',
    identity_pk: wire.b64e(identityPk),
    exchange_pk: wire.b64e(exchangePk),
    proof: wire.b64e(proof),
  };
}

test(
  "an altered change: its signature fails, and it's ignored",
  opts,
  async () => {
    const {earner, ws, reader} = await household();
    await earner.device.engine.renameWorkspace(ws, 'Altered?');
    lieOnce(reader, body => {
      for (const e of changes(body)) {
        const ct = wire.b64d(readers.str(e.ciphertext));
        ct[0] ^= 1;
        e.ciphertext = wire.b64e(ct);
      }
    });
    await reader.engine.sync(ws);
    assert.equal((await workspace(reader, ws)).name, 'Home');
    assert.deepEqual(verdicts(reader, ws), ['bad_signature']);
  }
);

test('a change from a device the server made up is ignored', opts, async () => {
  const {earner, ws, reader} = await household();
  await earner.device.engine.renameWorkspace(ws, 'Real');
  lieOnce(reader, body => {
    const real = changes(body)[0];
    const fake = sodium.crypto_sign_keypair();
    const envelope = wire.encode({
      ...env(real),
      device_id: f.newId(),
      change_id: f.newId(),
    });
    const signature = sodium.crypto_sign_detached(
      wire.changeSigningInput(
        envelope,
        wire.b64d(readers.str(real.nonce)),
        wire.b64d(readers.str(real.ciphertext))
      ),
      fake.privateKey
    );
    append(body, {
      ...real,
      envelope: wire.b64e(envelope),
      signature: wire.b64e(signature),
    });
  });
  await reader.engine.sync(ws);
  assert.equal((await workspace(reader, ws)).name, 'Real');
  assert.deepEqual(verdicts(reader, ws), ['device_not_current']);
});

test(
  "a member the server inserted: the workspace can't be verified",
  opts,
  async () => {
    const {earner, ws, reader} = await household();
    await earner.device.engine.renameWorkspace(ws, 'Anything');
    lieOnce(reader, body => {
      const intruder = sodium.crypto_sign_keypair();
      const signer = readers.bytes(env(changes(body)[0]).author);
      const joinBody = wire.encode({
        v: 1,
        type: 'join',
        workspace_id: wire.fromHex(ws),
        signer,
        time: Date.now(),
        prev: new Uint8Array(32),
        invite_id: f.newId(),
        member: f.newId(),
        identity_pk: intruder.publicKey,
        exchange_pk: f.random(32),
        proof: f.random(64),
      });
      append(body, {
        kind: 'control',
        body: wire.b64e(joinBody),
        signature: wire.b64e(
          sodium.crypto_sign_detached(
            wire.controlSigningInput(joinBody),
            intruder.privateKey
          )
        ),
      });
    });
    await reader.engine.sync(ws);
    assert.equal((await workspace(reader, ws)).status, 'unverifiable');
  }
);

test(
  "a join without the invite link's key (an earner's device that skipped the check): refused, and can't be verified",
  opts,
  async () => {
    const {earner, joiner, ws} = await household();
    const outsider = await signedUp('outsider');
    // The earner's device signs an invite. Then it signs a join for a user
    // whose proof does not come from the link.
    const e = earner.device.engine;
    const w = await e['open'](ws);
    const inviteId = f.newId();
    await e['postControl'](w, () => ({
      type: 'invite',
      fields: {
        invite_id: inviteId,
        role: 'viewer',
        expires: Date.now() + 86400000,
        invite_pk: sodium.crypto_sign_keypair().publicKey,
      },
    }));
    const o = outsider.device.engine;
    const outsiderAccount = o['account'];
    assert.ok(outsiderAccount, 'signed in');
    const joinEntry = w.control(e['me'](), 'join', {
      invite_id: inviteId,
      member: outsiderAccount.user_id,
      identity_pk: sodium.crypto_sign_seed_keypair(
        readers.bytes(outsiderAccount.identity_seed)
      ).publicKey,
      exchange_pk: o['me']().exchangePk,
      proof: f.random(64),
    });
    await assert.rejects(
      e['post'](`workspaces/${f.uuidText(w.id)}/log`, {entries: [joinEntry]}),
      /key of the invite link did not sign/,
      'the server refuses it'
    );
    // A server that lets the join in after it refused it.
    lieOnce(joiner.device, body => append(body, joinEntry));
    await joiner.device.engine.sync(ws);
    const got = await workspace(joiner.device, ws);
    assert.equal(got.status, 'unverifiable');
    assert.match(got.reason ?? '', /bad_proof/);
  }
);

test(
  "a malformed entry: the workspace can't be verified, rather than stuck",
  opts,
  async () => {
    const {earner, ws, reader} = await household();
    await earner.device.engine.renameWorkspace(ws, 'Next');
    lieOnce(reader, body => {
      changes(body)[0].envelope = 'not base64!';
    });
    await reader.engine.sync(ws);
    assert.equal((await workspace(reader, ws)).status, 'unverifiable');
    await assert.rejects(
      reader.engine.renameWorkspace(ws, 'Queued forever?'),
      /cannot change this workspace/,
      'no edits that could never be sent'
    );
  }
);

test(
  "an entry missing a field, or with one that isn't text: handled as the server's fault, never stuck",
  opts,
  async () => {
    // The change has no signature. The device checks the change, finds it
    // malformed, and records it against the server.
    {
      const {earner, ws, reader} = await household();
      await earner.device.engine.renameWorkspace(ws, 'Next');
      lieOnce(reader, body => {
        delete changes(body)[0].signature;
      });
      await reader.engine.sync(ws);
      assert.deepEqual(verdicts(reader, ws), ['malformed']);
    }
    // The device cannot read a nonce that is not text. Thus the device cannot
    // verify the workspace.
    {
      const {earner, ws, reader} = await household();
      await earner.device.engine.renameWorkspace(ws, 'Next');
      lieOnce(reader, body => {
        changes(body)[0].nonce = 5;
      });
      await reader.engine.sync(ws);
      assert.equal((await workspace(reader, ws)).status, 'unverifiable');
    }
  }
);

test('a replayed change is ignored', opts, async () => {
  const {earner, ws, reader} = await household();
  await earner.device.engine.renameWorkspace(ws, 'First');
  await earner.device.engine.renameWorkspace(ws, 'Second');
  lieOnce(reader, body => append(body, changes(body)[0]));
  await reader.engine.sync(ws);
  assert.equal(
    (await workspace(reader, ws)).name,
    'Second',
    "the old name didn't come back"
  );
  assert.equal(verdicts(reader, ws).length, 1);
  assert.deepEqual(
    reader.engine.attention(),
    [],
    "the user's own change, but not theirs to redo: it's only a server problem"
  );
  const noted = (await reader.engine.notifications()).filter(
    n => n.kind === 'server-problem'
  );
  assert.deepEqual(
    noted.map(n => [n.workspaceId, n.count]),
    [[ws, 1]],
    'one notification for what the sync found'
  );
  // As if the device pruned the notifications.
  reader.engine['db'].exec('delete from notifications');
  reader.engine['discardCopy'](ws);
  // The same lie, which the device reads again from seq 0.
  lieOnce(reader, body => append(body, changes(body)[0]));
  await reader.engine.sync(ws);
  assert.equal(verdicts(reader, ws).length, 1);
  assert.deepEqual(
    await reader.engine.notifications(),
    [],
    'a copy read again records nothing it had passed'
  );
});

// This is not a lie. A spender writes a change under newer rules (which gave
// spenders more). The change comes to a device that did not update.
test(
  "a change under newer rules that this app's roles don't allow: it asks to update, and doesn't blame the server",
  opts,
  async () => {
    const {earner, joiner, ws, reader} = await household();
    // A page that the lie can go into.
    await earner.device.engine.renameWorkspace(ws, 'Before the newer change');
    const j = joiner.device.engine;
    const me = j['me']();
    const w = await j['open'](ws);
    lieOnce(reader, body => {
      const envelope = wire.encode({
        v: 1,
        rules: RULES_VERSION + 1,
        change_id: f.newChangeId(),
        workspace_id: w.id,
        entity_type: 'transfer',
        entity_id: f.newId(),
        action: 'create',
        author: me.userId,
        device_id: me.deviceId,
        device_seq: w.lastDeviceSeq(me.deviceId) + 1,
        epoch: w.state.epoch,
        seen_seq: readers.num(listAt(body, 'entries').at(-1)?.seq),
        client_time: Date.now(),
      });
      const box = f.aeadBox(
        readers.bytes(w.key(w.state.epoch, me)),
        wire.encode({}),
        envelope
      );
      const [nonce, ciphertext] = [box.subarray(0, 24), box.subarray(24)];
      const signature = sodium.crypto_sign_detached(
        wire.changeSigningInput(envelope, nonce, ciphertext),
        me.deviceSignSk
      );
      append(body, {
        kind: 'change',
        envelope: wire.b64e(envelope),
        nonce: wire.b64e(nonce),
        ciphertext: wire.b64e(ciphertext),
        signature: wire.b64e(signature),
      });
    });
    await reader.engine.sync(ws);
    assert.equal((await workspace(reader, ws)).status, 'update_app');
    assert.deepEqual(
      verdicts(reader, ws),
      [],
      "a role this app doesn't know yet isn't the server misbehaving"
    );
  }
);

test(
  "a dropped change, with the numbers closed up: the device's next change shows the gap",
  opts,
  async () => {
    const {earner, ws, reader} = await household();
    // The device writes the two changes offline. Thus the second change did not
    // see the first. Only device_seq shows the drop. (If the second change saw
    // the first, seen_seq would show the drop: it would point at or after its
    // own new position.)
    earner.device.offline = true;
    await earner.device.engine.renameWorkspace(ws, 'Dropped');
    await earner.device.engine.renameWorkspace(ws, 'After the drop');
    earner.device.offline = false;
    await earner.device.engine.sync(ws);
    lieOnce(reader, body => {
      const entries = listAt(body, 'entries');
      const first = readers.num(entries[0].seq);
      body.entries = entries.slice(1).map((e, i) => ({...e, seq: first + i}));
    });
    await reader.engine.sync(ws);
    assert.equal(
      (await workspace(reader, ws)).name,
      'Home',
      "the later change isn't applied either"
    );
    assert.deepEqual(verdicts(reader, ws), ['device_seq_gap']);
  }
);

test(
  'a dropped change, numbers not closed up: the device stops at the gap',
  opts,
  async () => {
    const {earner, ws, reader} = await household();
    await earner.device.engine.renameWorkspace(ws, 'Dropped');
    await earner.device.engine.renameWorkspace(ws, 'After the drop');
    lieOnce(reader, body => listAt(body, 'entries').splice(0, 1));
    await reader.engine.sync(ws);
    assert.equal((await workspace(reader, ws)).status, 'unverifiable');
  }
);

test(
  "a key the server withholds: the workspace can't be verified",
  opts,
  async () => {
    const {earner, ws, reader} = await household();
    await earner.device.engine.reauth(PASSWORD);
    await earner.device.engine.rotate(ws);
    await earner.device.engine.renameWorkspace(ws, 'After the rotation');
    // The keys come with each page of the Log, and the device reads them after
    // the entries. Thus a missing key cannot be late: the server does not send
    // it.
    lieOnce(reader, body => {
      body.keys = listAt(body, 'keys').filter(k => k.epoch === 0);
    });
    await reader.engine.sync(ws);
    const w = await workspace(reader, ws);
    assert.equal(w.status, 'unverifiable');
    assert.match(w.reason ?? '', /does not send it/);
  }
);

test(
  'after a lie, verifying again rebuilds the workspace from the honest log',
  opts,
  async () => {
    const {earner, ws, reader} = await household();
    await earner.device.engine.renameWorkspace(ws, 'Dropped');
    await earner.device.engine.renameWorkspace(ws, 'Honest');
    lieOnce(reader, body => listAt(body, 'entries').splice(0, 1));
    await reader.engine.sync(ws);
    assert.equal((await workspace(reader, ws)).status, 'unverifiable');
    assert.equal(await reader.engine.reverify(ws), 'ok');
    assert.equal((await workspace(reader, ws)).name, 'Honest');
  }
);

test(
  "a planted workspace key: it doesn't match the signed commitment",
  opts,
  async () => {
    const {earner, ws} = await household();
    const reader = await Device.create();
    reader.rewrite = (path, body) => {
      if (!isLog(path)) return; // The keys come with the Log.
      const pk = reader.engine['me']().exchangePk;
      for (const k of listAt(body, 'keys'))
        k.sealed = wire.b64e(sodium.crypto_box_seal(f.random(32), pk));
    };
    await reader.engine.signIn({
      username: earner.username,
      password: PASSWORD,
      deviceName: 'New phone',
    });
    const got = await workspace(reader, ws);
    assert.equal(got.status, 'unverifiable');
    assert.match(got.reason ?? '', /does not match/);
  }
);

test('an invite link to a workspace the server made up', opts, async () => {
  const {earner, ws} = await household();
  const other = await earner.device.engine.createHousehold('Somewhere else');
  const link = await earner.device.engine.invite(ws, 'viewer');
  const otherChain = (
    await earner.device.engine['get'](
      `workspaces/${f.uuidText(wire.fromHex(other))}/invites/${f.uuidText(f.parseInviteLink(await earner.device.engine.invite(other, 'viewer')).inviteId)}/chain`
    )
  ).entries;
  const invitee = await signedUp('invitee');
  invitee.device.rewrite = (path, body) => {
    if (path.endsWith('/chain')) body.entries = otherChain;
  };
  await assert.rejects(
    invitee.device.engine.checkInvite(link),
    /is not the workspace that the invite link was for/
  );
  await assert.rejects(
    invitee.device.engine.requestJoin(link),
    /is not the workspace/
  );
});

test('a join request the server made up is never admitted', opts, async () => {
  const {earner, ws} = await household();
  const link = await earner.device.engine.invite(ws, 'viewer');
  const outsider = await signedUp('outsider');
  const o = outsider.device.engine;
  const outsiderAccount = o['account'];
  assert.ok(outsiderAccount, 'signed in');
  earner.device.rewrite = (path, body) => {
    if (!path.endsWith('/join-requests')) return;
    listAt(body, 'requests').push({
      invite_id: f.uuidText(f.parseInviteLink(link).inviteId),
      user_id: f.uuidText(outsiderAccount.user_id),
      username: 'outsider',
      identity_pk: wire.b64e(
        sodium.crypto_sign_seed_keypair(
          readers.bytes(outsiderAccount.identity_seed)
        ).publicKey
      ),
      exchange_pk: wire.b64e(o['me']().exchangePk),
      proof: wire.b64e(f.random(64)),
    });
  };
  await earner.device.engine.syncAll();
  assert.equal(
    (await earner.device.engine.members(ws)).length,
    2,
    'nobody new'
  );
});

test(
  'a request for an expired invite that the server lists anyway is never admitted',
  opts,
  async () => {
    const {earner, ws} = await household();
    const e = earner.device.engine;
    const w = await e['open'](ws);
    const secret = f.random(16);
    const inviteId = f.newId();
    const invitePk = sodium.crypto_sign_seed_keypair(
      wire.inviteSeed(secret)
    ).publicKey;
    // Now is after the 7 days of grace for requests, after the invite expired.
    const expires = Date.now() - 8 * 86400000;
    await e['postControl'](w, () => ({
      type: 'invite',
      fields: {
        invite_id: inviteId,
        role: 'viewer',
        expires,
        invite_pk: invitePk,
      },
    }));
    const outsider = await signedUp('outsider');
    earner.device.rewrite = (path, body) => {
      if (path.endsWith('/join-requests'))
        body.requests = [
          listedRequest(secret, w.id, inviteId, outsider.device),
        ];
    };
    await earner.device.engine.syncAll();
    assert.equal(
      (await earner.device.engine.members(ws)).length,
      2,
      'nobody new'
    );
  }
);

test(
  'an invite a removal cancelled: a request the server keeps listing is never admitted',
  opts,
  async () => {
    const {earner, ws} = await household();
    const link = await earner.device.engine.invite(ws, 'earner');
    // For example, the member that the earner removes next, with a second
    // account.
    const comeback = await signedUp('comeback');
    await comeback.device.engine.requestJoin(link);
    const e = earner.device.engine;
    const listed = listAt(
      await e['get'](
        `workspaces/${f.uuidText(wire.fromHex(ws))}/join-requests`
      ),
      'requests'
    );
    assert.equal(listed.length, 1, 'waiting while the invite is open');
    const spender = (await earner.device.engine.members(ws)).find(
      m => m.role === 'spender'
    )!;
    await earner.device.engine.removeMember(ws, spender.userId);
    earner.device.rewrite = (path, body) => {
      // The server still says that they are waiting.
      if (path.endsWith('/join-requests')) body.requests = listed;
    };
    await earner.device.engine.syncAll();
    const comebackId = wire.hex(
      f.uuidBytes(comeback.device.engine.whoami()!.userId)
    );
    assert.ok(
      !(await earner.device.engine.members(ws)).some(
        m => m.userId === comebackId
      ),
      'not let in, and no keys sealed to them'
    );
  }
);

test(
  "an invite cancelled while another earner's device was admitting: its retry checks again and admits nobody",
  opts,
  async () => {
    const {earner, ws, reader} = await household();
    const link = await earner.device.engine.invite(ws, 'viewer');
    const outsider = await signedUp('outsider');
    await outsider.device.engine.requestJoin(link);
    const e = earner.device.engine;
    const listed = listAt(
      await e['get'](
        `workspaces/${f.uuidText(wire.fromHex(ws))}/join-requests`
      ),
      'requests'
    );
    const spender = (await earner.device.engine.members(ws)).find(
      m => m.role === 'spender'
    )!;
    // This cancels the invite, then rotates the workspace key.
    await earner.device.engine.removeMember(ws, spender.userId);
    let withheld = false;
    reader.rewrite = (path, body) => {
      // The server still says that they are waiting.
      if (path.endsWith('/join-requests')) body.requests = listed;
      if (!withheld && isLog(path) && listAt(body, 'entries').length) {
        // The first read of the reader shows the invite, but not the removal
        // yet.
        withheld = true;
        const entries = listAt(body, 'entries');
        entries.splice(entries.findIndex(x => controlType(x) === 'invite') + 1);
      }
    };
    await reader.engine.syncAll();
    const joins = reader.posts.filter(
      p =>
        p.path.endsWith('/log') &&
        entriesOf(p.body).some(x => controlType(x) === 'join')
    );
    assert.equal(
      joins.length,
      1,
      'one attempt, refused as out of date; the retry saw the removal and stopped'
    );
    const outsiderId = wire.hex(
      f.uuidBytes(outsider.device.engine.whoami()!.userId)
    );
    assert.ok(
      !(await reader.engine.members(ws)).some(m => m.userId === outsiderId),
      'not let in'
    );
  }
);

test(
  "a join request from someone already in: refused, and listing it anyway doesn't hold up a due rotation",
  opts,
  async () => {
    // The joiner is a spender, who is already in the workspace.
    const {earner, joiner, ws} = await household();
    const third = await signedUp('third');
    await third.device.engine.requestJoin(
      await earner.device.engine.invite(ws, 'viewer')
    );
    await earner.device.engine.syncAll();
    await third.device.engine.syncAll();
    // Now a rotation is due (and the open invites are canceled).
    await third.device.engine.leave(ws);
    // The invite is open. Thus the earner's device asks who is waiting.
    const link = await earner.device.engine.invite(ws, 'viewer');
    await assert.rejects(
      joiner.device.engine.requestJoin(link),
      /You are a member of this workspace/
    );
    const l = f.parseInviteLink(link);
    // The earner's device already posted the honest admission of the third
    // user.
    const before = earner.device.posts.length;
    earner.device.rewrite = (path, body) => {
      if (path.endsWith('/join-requests'))
        body.requests = [
          listedRequest(l.secret, l.workspaceId, l.inviteId, joiner.device),
        ];
    };
    await earner.device.engine.syncAll();
    assert.equal(
      earner.device.engine['workspaces'].get(ws)?.state.epoch,
      1,
      "rotated, despite a request it can't admit"
    );
    assert.ok(
      !earner.device.posts
        .slice(before)
        .some(
          p =>
            p.path.endsWith('/log') &&
            entriesOf(p.body).some(
              x =>
                x.kind === 'control' &&
                wire.decode(wire.b64d(readers.str(x.body))).type === 'join'
            )
        ),
      'never posted'
    );
  }
);

test(
  'password settings from the server that are too weak, or too heavy, are refused before the password is used',
  opts,
  async () => {
    const {username} = await signedUp('owner');
    const settings = [
      {opslimit: 1},
      {memlimit: 8 * 1024 * 1024},
      {memlimit: 64 * 1024 * 1024}, // the minimum before 256 MiB
      {salt: wire.b64e(new Uint8Array(8))},
      {opslimit: 11},
      {memlimit: 2 * 1024 ** 3},
    ];
    for (const weaker of settings) {
      const d = await Device.create();
      d.rewrite = (path, body) =>
        path === 'salt' ? {...body, ...weaker} : body;
      await assert.rejects(
        d.engine.signIn({username, password: PASSWORD, deviceName: 'Phone'}),
        /password settings that tallybound does not allow/
      );
      assert.ok(!d.posts.some(p => p.path === 'signin'), 'no auth_key sent');
    }
  }
);

test(
  "pairing: a key the server swapped in doesn't get the master key",
  opts,
  async () => {
    const {device: laptop, username} = await signedUp('owner');
    const phone = await lockedDevice(username);
    const {code} = await phone.engine.startPairing();
    laptop.rewrite = (path, body) => {
      if (path === 'pairing/waiting')
        for (const p of listAt(body, 'pairings'))
          p.exchange_pk = wire.b64e(f.random(32));
    };
    await assert.rejects(laptop.engine.approveDevice(code), /no new device/);
  }
);
