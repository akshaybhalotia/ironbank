// A server that lies (protocol.md, "Detecting tampering by the server"): the real server's answers, rewritten on the
// way to the device. Each test is one row of that table, or another lie devices must catch. Needs bin/e2e.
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

// The server's JSON as this test rewrites it: loose on purpose.
type Json = Record<string, any>;
const entriesOf = (b: Record<string, unknown>): Json[] =>
  readers.listOf(b.entries, readers.rec);

await wire.ready;
const {sodium} = wire;

const isLog = (path: string) => /^workspaces\/[0-9a-f-]+\/log\?/.test(path);
const changes = (body: Json) =>
  body.entries.filter((e: Json) => e.kind === 'change');

// A household with an earner and a spender, both synced, and a second device of the earner's ("reader") that has
// read everything honestly. Then the earner's laptop writes, and the server lies once, in the reader's next read.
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

function lieOnce(d: Device, lie: (body: Json) => void) {
  d.rewrite = (path, body: Json) => {
    if (!isLog(path) || !body.entries.length) return;
    d.rewrite = null;
    lie(body);
  };
}

const workspace = async (d: Device, ws: string) =>
  (await d.engine.listWorkspaces()).find(w => w.id === ws)!;
const verdicts = (d: Device, ws: string) =>
  d.engine.workspaceProblems(ws).serverProblems.map((p: Json) => p.verdict);
const env = (e: Json) => wire.decode(wire.b64d(e.envelope));
const append = (body: Json, entry: Json) =>
  body.entries.push({...entry, seq: body.entries.at(-1).seq + 1});

// A join request as the server would list it, signed with the invite's key, as only the link's holder can.
function listedRequest(
  secret: Uint8Array,
  ws: Uint8Array,
  inviteId: Uint8Array,
  who: Device
): Json {
  const a = (who.engine as any).account;
  const exchangePk = (who.engine as any).me().exchangePk;
  const identityPk = sodium.crypto_sign_seed_keypair(a.identity_seed).publicKey;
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
        const ct = wire.b64d(e.ciphertext);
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
        wire.b64d(real.nonce),
        wire.b64d(real.ciphertext)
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
      const join = wire.encode({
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
        body: wire.b64e(join),
        signature: wire.b64e(
          sodium.crypto_sign_detached(
            wire.controlSigningInput(join),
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
    // The earner's device signs an invite, then a join for someone whose proof isn't from the link.
    const e = earner.device.engine as any;
    const w = await e.open(ws);
    const inviteId = f.newId();
    await e.postControl(w, () => ({
      type: 'invite',
      fields: {
        invite_id: inviteId,
        role: 'viewer',
        expires: Date.now() + 86400000,
        invite_pk: sodium.crypto_sign_keypair().publicKey,
      },
    }));
    const o = outsider.device.engine as any;
    const join = w.control(e.me(), 'join', {
      invite_id: inviteId,
      member: o.account.user_id,
      identity_pk: sodium.crypto_sign_seed_keypair(o.account.identity_seed)
        .publicKey,
      exchange_pk: o.me().exchangePk,
      proof: f.random(64),
    });
    await assert.rejects(
      e.post(`workspaces/${f.uuidText(w.id)}/log`, {entries: [join]}),
      /invite link's key/,
      'the server refuses it'
    );
    lieOnce(joiner.device, body => append(body, join)); // a server that lets it in anyway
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
      /can't be changed/,
      'no edits that could never be sent'
    );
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
    (n: Json) => n.kind === 'server-problem'
  );
  assert.deepEqual(
    noted.map((n: Json) => [n.workspaceId, n.count]),
    [[ws, 1]],
    'one notification for what the sync found'
  );
  (reader.engine as any).db.exec('delete from notifications'); // as if pruned
  (reader.engine as any).discardCopy(ws);
  lieOnce(reader, body => append(body, changes(body)[0])); // the same lie, read again from seq 0
  await reader.engine.sync(ws);
  assert.equal(verdicts(reader, ws).length, 1);
  assert.deepEqual(
    await reader.engine.notifications(),
    [],
    'a copy read again records nothing it had passed'
  );
});

// Not a lie: a spender's change under newer rules (which gave spenders more), reaching a device that hasn't updated.
test(
  "a change under newer rules that this app's roles don't allow: it asks to update, and doesn't blame the server",
  opts,
  async () => {
    const {earner, joiner, ws, reader} = await household();
    await earner.device.engine.renameWorkspace(ws, 'Before the newer change'); // a page for the lie to ride on
    const j = joiner.device.engine as any;
    const me = j.me();
    const w = await j.open(ws);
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
        seen_seq: body.entries.at(-1).seq,
        client_time: Date.now(),
      });
      const box = f.aeadBox(
        w.key(w.state.epoch, me),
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
    // Written offline, so the second hasn't seen the first: only device_seq gives the drop away. (Had it seen it,
    // seen_seq would: it would point at or past its own new position.)
    earner.device.offline = true;
    await earner.device.engine.renameWorkspace(ws, 'Dropped');
    await earner.device.engine.renameWorkspace(ws, 'After the drop');
    earner.device.offline = false;
    await earner.device.engine.sync(ws);
    lieOnce(reader, body => {
      const first = body.entries[0].seq;
      body.entries = body.entries
        .slice(1)
        .map((e: Json, i: number) => ({...e, seq: first + i}));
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
    lieOnce(reader, body => body.entries.splice(0, 1));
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
    // Keys come with each log page, read after its entries, so a missing one can't be late: it's withheld.
    lieOnce(reader, body => {
      body.keys = body.keys.filter((k: Json) => k.epoch === 0);
    });
    await reader.engine.sync(ws);
    const w = await workspace(reader, ws);
    assert.equal(w.status, 'unverifiable');
    assert.match(w.reason ?? '', /withholding/);
  }
);

test(
  'after a lie, verifying again rebuilds the workspace from the honest log',
  opts,
  async () => {
    const {earner, ws, reader} = await household();
    await earner.device.engine.renameWorkspace(ws, 'Dropped');
    await earner.device.engine.renameWorkspace(ws, 'Honest');
    lieOnce(reader, body => body.entries.splice(0, 1));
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
    reader.rewrite = (path, body: Json) => {
      if (!isLog(path)) return; // the keys come with the log
      const pk = (reader.engine as any).me().exchangePk;
      for (const k of body.keys)
        k.sealed = wire.b64e(sodium.crypto_box_seal(f.random(32), pk));
    };
    await reader.engine.signIn({
      username: earner.username,
      password: PASSWORD,
      deviceName: 'New phone',
    });
    const got = await workspace(reader, ws);
    assert.equal(got.status, 'unverifiable');
    assert.match(got.reason ?? '', /doesn't match/);
  }
);

test('an invite link to a workspace the server made up', opts, async () => {
  const {earner, ws} = await household();
  const other = await earner.device.engine.createHousehold('Somewhere else');
  const link = await earner.device.engine.invite(ws, 'viewer');
  const otherChain = (
    await (earner.device.engine as any).get(
      `workspaces/${f.uuidText(wire.fromHex(other))}/invites/${f.uuidText(f.parseInviteLink(await earner.device.engine.invite(other, 'viewer')).inviteId)}/chain`
    )
  ).entries;
  const invitee = await signedUp('invitee');
  invitee.device.rewrite = (path, body: Json) => {
    if (path.endsWith('/chain')) body.entries = otherChain;
  };
  await assert.rejects(
    invitee.device.engine.checkInvite(link),
    /isn't the workspace the invite link was for/
  );
  await assert.rejects(
    invitee.device.engine.requestJoin(link),
    /isn't the workspace/
  );
});

test('a join request the server made up is never admitted', opts, async () => {
  const {earner, ws} = await household();
  const link = await earner.device.engine.invite(ws, 'viewer');
  const outsider = await signedUp('outsider');
  const o = outsider.device.engine as any;
  earner.device.rewrite = (path, body: Json) => {
    if (!path.endsWith('/join-requests')) return;
    body.requests.push({
      invite_id: f.uuidText(f.parseInviteLink(link).inviteId),
      user_id: f.uuidText(o.account.user_id),
      username: 'outsider',
      identity_pk: wire.b64e(
        sodium.crypto_sign_seed_keypair(o.account.identity_seed).publicKey
      ),
      exchange_pk: wire.b64e(o.me().exchangePk),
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
    const e = earner.device.engine as any;
    const w = await e.open(ws);
    const secret = f.random(16);
    const inviteId = f.newId();
    const invitePk = sodium.crypto_sign_seed_keypair(
      wire.inviteSeed(secret)
    ).publicKey;
    const expires = Date.now() - 8 * 86400000; // past its 7 days of grace for requests
    await e.postControl(w, () => ({
      type: 'invite',
      fields: {
        invite_id: inviteId,
        role: 'viewer',
        expires,
        invite_pk: invitePk,
      },
    }));
    const outsider = await signedUp('outsider');
    earner.device.rewrite = (path, body: Json) => {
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
    const comeback = await signedUp('comeback'); // say, the member about to be removed, with a second account
    await comeback.device.engine.requestJoin(link);
    const e = earner.device.engine as any;
    const listed = (
      await e.get(`workspaces/${f.uuidText(wire.fromHex(ws))}/join-requests`)
    ).requests;
    assert.equal(listed.length, 1, 'waiting while the invite is open');
    const spender = (await earner.device.engine.members(ws)).find(
      m => m.role === 'spender'
    )!;
    await earner.device.engine.removeMember(ws, spender.userId);
    earner.device.rewrite = (path, body: Json) => {
      if (path.endsWith('/join-requests')) body.requests = listed; // the server still says they're waiting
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
    const e = earner.device.engine as any;
    const listed = (
      await e.get(`workspaces/${f.uuidText(wire.fromHex(ws))}/join-requests`)
    ).requests;
    const spender = (await earner.device.engine.members(ws)).find(
      m => m.role === 'spender'
    )!;
    await earner.device.engine.removeMember(ws, spender.userId); // cancels the invite, then rotates
    const type = (x: Json) =>
      x.kind === 'control' ? wire.decode(wire.b64d(x.body)).type : null;
    let withheld = false;
    reader.rewrite = (path, body: Json) => {
      if (path.endsWith('/join-requests')) body.requests = listed; // the server still says they're waiting
      if (!withheld && isLog(path) && body.entries.length) {
        withheld = true; // the reader's first read shows the invite, but not yet the removal
        body.entries.splice(
          body.entries.findIndex((x: Json) => type(x) === 'invite') + 1
        );
      }
    };
    await reader.engine.syncAll();
    const joins = reader.posts.filter(
      p =>
        p.path.endsWith('/log') &&
        entriesOf(p.body).some((x: Json) => type(x) === 'join')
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
    const {earner, joiner, ws} = await household(); // joiner: a spender, already in
    const third = await signedUp('third');
    await third.device.engine.requestJoin(
      await earner.device.engine.invite(ws, 'viewer')
    );
    await earner.device.engine.syncAll();
    await third.device.engine.syncAll();
    await third.device.engine.leave(ws); // a rotation is now due (and open invites are cancelled)
    const link = await earner.device.engine.invite(ws, 'viewer'); // open, so the earner's device asks who's waiting
    await assert.rejects(
      joiner.device.engine.requestJoin(link),
      /already a member/
    );
    const l = f.parseInviteLink(link);
    const before = earner.device.posts.length; // the third's honest admission was posted already
    earner.device.rewrite = (path, body: Json) => {
      if (path.endsWith('/join-requests'))
        body.requests = [
          listedRequest(l.secret, l.workspaceId, l.inviteId, joiner.device),
        ];
    };
    await earner.device.engine.syncAll();
    assert.equal(
      (earner.device.engine as any).workspaces.get(ws).state.epoch,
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
              (x: Json) =>
                x.kind === 'control' &&
                wire.decode(wire.b64d(x.body)).type === 'join'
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
      {salt: wire.b64e(new Uint8Array(8))},
      {opslimit: 11},
      {memlimit: 2 * 1024 ** 3},
    ];
    for (const weaker of settings) {
      const d = await Device.create();
      d.rewrite = (path, body: Json) =>
        path === 'salt' ? {...body, ...weaker} : body;
      await assert.rejects(
        d.engine.signIn({username, password: PASSWORD, deviceName: 'Phone'}),
        /password settings ironbank doesn't allow/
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
    laptop.rewrite = (path, body: Json) => {
      if (path === 'pairing/waiting')
        for (const p of body.pairings) p.exchange_pk = wire.b64e(f.random(32));
    };
    await assert.rejects(laptop.engine.approveDevice(code), /no new device/);
  }
);
