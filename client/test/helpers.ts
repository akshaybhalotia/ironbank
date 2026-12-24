// Engines in Node against a real server (bin/e2e starts one): each with its own cookies and in-memory storage.
import {strict as assert} from 'node:assert';
import {Api, type Fetch, type Json} from '../src/api.ts';
import {Engine} from '../src/engine.ts';
import {openStorage, type Storage} from '../src/storage.ts';

export const SERVER = process.env.IRONBANK_TEST_SERVER ?? '';

// fetch with a cookie jar, as a browser keeps one per site.
export function jarFetch(): Fetch {
  const jar = new Map<string, string>();
  return async (url, init = {}) => {
    const headers = new Headers(init.headers);
    if (jar.size)
      headers.set('Cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    // Node's fetch reuses a kept-alive connection the server may have just closed, more so on a starved CPU (the timing
    // test's): browsers try again then, so this does too, once. Tests that drop the connection do it before this.
    const res = await fetch(url, {...init, headers}).catch(() =>
      fetch(url, {...init, headers})
    );
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const name = pair.slice(0, pair.indexOf('='));
      const value = pair.slice(pair.indexOf('=') + 1);
      if (/max-age=0/i.test(c) || value === '""') jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  };
}

// Stand between an engine and the server: `rewrite` may change any JSON answer (a lying server).
export type Rewrite = (path: string, body: Json) => Json | void;

export class Device {
  engine: Engine;
  rewrite: Rewrite | null = null;
  offline = false;
  failOnce: RegExp | null = null; // the next request to a matching path fails, as if the network dropped
  refuseOnce: RegExp | null = null; // the next request to a matching path is refused, as for a stale password check
  rejectOnce: {path: RegExp; reason: string} | null = null; // the next matching POST is refused with this reason, entry 0
  posts: Array<{path: string; body: Json}> = []; // what this device sent, to count attempts
  requests: string[] = []; // every request, as "GET workspaces/…/log" (IDs and queries left out), to count them

  /**
   * Makes a device whose engine goes through `send`.
   * @param real - The fetch that reaches the server.
   * @param storage - The engine's storage.
   */
  private constructor(real: Fetch, storage: Storage) {
    this.engine = new Engine(
      new Api((url, init) => this.send(real, url, init), SERVER),
      storage,
      'https://money.example'
    );
  }

  static async create(): Promise<Device> {
    const device = new Device(jarFetch(), await openStorage(false));
    await device.engine.start();
    return device;
  }

  /**
   * Sends one request for the engine, as this device's network and server would answer it.
   * @param real - The fetch that reaches the server.
   * @param url - Where the request goes.
   * @param init - The request's options.
   * @returns The server's answer, or a made-up one.
   * @throws TypeError when the device is offline or the network drops.
   */
  private async send(
    real: Fetch,
    url: string,
    init?: RequestInit
  ): Promise<Response> {
    if (this.offline) throw new TypeError('offline');
    if (this.failOnce?.test(new URL(url).pathname)) {
      this.failOnce = null;
      throw new TypeError('network dropped');
    }
    if (
      init?.method === 'POST' &&
      this.rejectOnce?.path.test(new URL(url).pathname)
    ) {
      const reason = this.rejectOnce.reason;
      this.rejectOnce = null;
      return Response.json(
        {error: 'entry_rejected', message: 'refused', index: 0, reason},
        {status: 409}
      );
    }
    if (this.refuseOnce?.test(new URL(url).pathname)) {
      this.refuseOnce = null;
      return Response.json(
        {error: 'reauth_required', message: 'Confirm your password first.'},
        {status: 403}
      );
    }
    const path =
      new URL(url).pathname.replace('/api/v1/', '') + new URL(url).search;
    if (init?.method === 'POST')
      this.posts.push({
        path,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
      });
    this.requests.push(
      `${init?.method ?? 'GET'} ${new URL(url).pathname.replace('/api/v1/', '').replace(/[0-9a-f-]{36}/g, '…')}`
    );
    const res = await real(url, init);
    const rewrite = this.rewrite;
    if (!rewrite || !res.headers.get('content-type')?.includes('json'))
      return res;
    const body = await res.json();
    const changed = rewrite(path, body) ?? body;
    return new Response(JSON.stringify(changed), {
      status: res.status,
      headers: res.headers,
    });
  }
}

let n = 0;
export const username = (role: string) =>
  `${role}-${process.pid}-${Date.now() % 100000}-${++n}`;
export const PASSWORD = 'a long enough test passphrase';

export const opts = {skip: !SERVER && 'needs a server: run bin/e2e'};

export async function signedUp(
  role: string
): Promise<{device: Device; username: string; code: string}> {
  const device = await Device.create();
  const name = username(role);
  const code = device.engine.newRecoveryCode();
  await device.engine.signUp({
    username: name,
    password: PASSWORD,
    deviceName: 'Laptop',
    recoveryCode: code,
  });
  return {device, username: name, code};
}

export async function household(name = 'Home') {
  const earner = await signedUp('earner');
  const ws = await earner.device.engine.createHousehold(name);
  return {earner, ws};
}

// Someone new joins with an invite to `role`, and the earner's device lets them in.
export async function join(earner: Device, ws: string, role: string) {
  const joiner = await signedUp('joiner');
  const link = await earner.engine.invite(ws, role);
  const checked = await joiner.device.engine.checkInvite(link);
  assert.deepEqual([checked.workspaceId, checked.role], [ws, role]);
  await joiner.device.engine.requestJoin(link);
  assert.equal(
    (await joiner.device.engine.waitingToJoin()).length,
    1,
    'waiting to be let in'
  );
  await earner.engine.syncAll(); // the earner's device admits them (D9)
  assert.deepEqual(await joiner.device.engine.waitingToJoin(), [], 'let in');
  return joiner;
}

// Another device of the user's, signed in but locked, as after signing in with a passkey: its data needs unlocking.
export async function lockedDevice(
  user: string,
  deviceName = 'Phone'
): Promise<Device> {
  const device = await Device.create();
  await device.engine.signIn({username: user, password: PASSWORD, deviceName});
  device.engine['db'].exec(
    'update account set umk = null, identity_seed = null, exchange_sk = null, notify_sk = null, recovery_code = null'
  );
  await device.engine.start();
  return device;
}
