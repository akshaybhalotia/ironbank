// Test helpers that run engines in Node against a real server (bin/e2e starts
// one). Each engine has its own cookies and its own storage in memory.
import {strict as assert} from 'node:assert';
import {Api, type Fetch, type Json} from '../src/api.ts';
import {Engine} from '../src/engine.ts';
import {openStorage, type Storage} from '../src/storage.ts';

export const SERVER = process.env.TALLYBOUND_TEST_SERVER ?? '';

/**
 * Make a fetch that keeps cookies, as a browser keeps them for each site.
 *
 * @returns The fetch.
 */
export function jarFetch(): Fetch {
  const jar = new Map<string, string>();
  return async (url, init = {}) => {
    const headers = new Headers(init.headers);
    if (jar.size)
      headers.set('Cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    // Node's fetch can use again a kept-alive connection that the server
    // possibly closed a short time before. This occurs more on a CPU that is
    // too busy (as in the timing test). In that case, browsers try again. Thus
    // this fetch also tries again, but only one time. Tests that drop the
    // connection do it before this point.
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

// A function between an engine and the server. `rewrite` can change any JSON
// response (as a lying server does).
export type Rewrite = (path: string, body: Json) => Json | void;

/**
 * A test device: an engine with its own cookies and storage, and a network
 * that the test controls.
 */
export class Device {
  engine: Engine;
  rewrite: Rewrite | null = null;
  offline = false;
  // The next request to a path that matches fails, as if the network failed.
  failOnce: RegExp | null = null;
  // The next request to a path that matches is refused, as for a password
  // check that is too old.
  refuseOnce: RegExp | null = null;
  // The next POST that matches is refused with this reason, for entry 0.
  rejectOnce: {path: RegExp; reason: string} | null = null;
  // The POST requests that this device sent, to count the attempts.
  posts: Array<{path: string; body: Json}> = [];
  // Each request, as "GET workspaces/…/log" without IDs and queries, to count
  // the requests.
  requests: string[] = [];

  /**
   * Make a device whose engine sends its requests through `send`.
   *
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

  /**
   * Make a device with new cookies and new storage, and start its engine.
   *
   * @returns The device.
   */
  static async create(): Promise<Device> {
    const device = new Device(jarFetch(), await openStorage(false));
    await device.engine.start();
    return device;
  }

  /**
   * Send one request for the engine, and answer it as the network and the
   * server of this device would.
   *
   * @param real - The fetch that reaches the server.
   * @param url - The URL of the request.
   * @param init - The options of the request.
   * @returns The response of the server, or a false response that the device
   *   makes.
   * @throws TypeError if the device is offline or if the network fails.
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
        {error: 'reauth_required', message: 'Type your password again first.'},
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
/**
 * Make a unique username for a test user.
 *
 * @param role - A word that tells the function of the user in the test.
 * @returns The username: the word, the process ID, the time and a counter.
 */
export const username = (role: string): string =>
  `${role}-${process.pid}-${Date.now() % 100000}-${++n}`;
export const PASSWORD = 'a long enough test passphrase';

export const opts = {skip: !SERVER && 'needs a server: run bin/e2e'};

/** A new user: the device, the username and the recovery code. */
export type SignedUp = {device: Device; username: string; code: string};

/**
 * Sign up a new user on a new device.
 *
 * @param role - The word at the start of the username.
 * @returns The device, the username and the recovery code.
 */
export async function signedUp(role: string): Promise<SignedUp> {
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

/**
 * Sign up an earner and create a household.
 *
 * @param name - The name of the household.
 * @returns The earner (as `signedUp` gives it) and the ID of the household.
 */
export async function household(
  name = 'Home'
): Promise<{earner: SignedUp; ws: string}> {
  const earner = await signedUp('earner');
  const ws = await earner.device.engine.createHousehold(name);
  return {earner, ws};
}

/**
 * Sign up a new user who joins with an invite to `role`. Then the device of
 * the earner lets the new user in.
 *
 * @param earner - The device of the earner.
 * @param ws - The ID of the workspace.
 * @param role - The role of the invite.
 * @returns The new user, as `signedUp` gives it.
 * @throws AssertionError if the invite is not correct, or if the new user does
 *   not get in.
 */
export async function join(
  earner: Device,
  ws: string,
  role: string
): Promise<SignedUp> {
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
  // The device of the earner lets the new user in (D9).
  await earner.engine.syncAll();
  assert.deepEqual(await joiner.device.engine.waitingToJoin(), [], 'let in');
  return joiner;
}

/**
 * Make another device of the user that is signed in but locked.
 *
 * This is the state after a sign-in with a passkey. The data of the device
 * must be unlocked.
 *
 * @param user - The username.
 * @param deviceName - The name of the device.
 * @returns The device.
 */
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
