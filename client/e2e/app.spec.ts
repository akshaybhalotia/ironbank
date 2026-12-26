// Tests of the engine in real browsers, under the real CSP of the app.
// The tests use the `tallybound` handle of the page (no screens yet).
// Most tests use a persistent profile, as people do. The default contexts of
// Playwright are temporary, like private windows. In a private window, WebKit
// refuses the private file system.
import {createHash} from 'node:crypto';
import {
  expect,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import {test} from './profile.ts';
import * as readers from '../src/check.ts';
import type {App} from '../src/ui/app.ts';

declare const tallybound: {
  call: (method: string, ...args: unknown[]) => Promise<unknown>;
};

/**
 * Read the names of the workspaces that the engine lists.
 *
 * @param list - The value that `listWorkspaces` gave.
 * @returns The names (undefined for a workspace that has no name yet).
 * @throws Malformed if the list or a name has an incorrect type.
 */
function workspaceNames(list: unknown): Array<string | undefined> {
  return readers.listOf(list, (w, what) =>
    readers.opt(readers.str)(readers.rec(w, what).name, `${what}.name`)
  );
}

/**
 * Find the row in Settings that tells which version this is.
 *
 * @param page - The page.
 * @returns The row.
 */
function versionRow(page: Page): Locator {
  return page.locator('.kv', {hasText: 'This version'});
}

/**
 * Count the Web Locks that the origin of this page holds, and the locks that
 * wait.
 *
 * @param page - The page.
 * @returns The number of locks that the origin holds, and the number that wait.
 */
function locks(page: Page): Promise<{held: number; waiting: number}> {
  return page.evaluate(async () => {
    const q = await navigator.locks.query();
    return {held: q.held?.length ?? 0, waiting: q.pending?.length ?? 0};
  });
}

const PASSWORD = 'a long enough test passphrase';

test.setTimeout(90_000);

/**
 * Open the app and wait for its `tallybound` handle.
 *
 * @param page - The page.
 */
async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => typeof tallybound !== 'undefined');
}

/**
 * Call a method of the engine through the `tallybound` handle of the page.
 *
 * @param page - The page.
 * @param method - The name of the method.
 * @param args - The arguments for the method.
 * @returns The value that the method gives.
 */
const call = (page: Page, method: string, ...args: unknown[]) =>
  page.evaluate(([m, a]) => tallybound.call(m, ...a), [method, args] as const);

/**
 * Sign up a new user with a recovery code, on this page.
 *
 * @param page - The page.
 * @param role - A word for the user, which starts the username.
 * @param browserName - The name of the browser, which is in the username.
 * @returns The username.
 */
async function signUp(
  page: Page,
  role: string,
  browserName: string
): Promise<string> {
  const username = `${role}-${browserName}-${Date.now() % 1e7}`;
  const code = await call(page, 'newRecoveryCode');
  await call(page, 'signUp', {
    username,
    password: PASSWORD,
    deviceName: 'Browser',
    recoveryCode: code,
  });
  return username;
}

test("the landing page: what it does, why it's safe, and the way in", async ({
  profile,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await expect(page.getByRole('heading', {level: 1})).toHaveText(
    'A money diary for your household'
  );
  await expect(
    page
      .getByRole('region', {name: 'What it does'})
      .getByRole('heading', {level: 3})
  ).toHaveCount(6);
  await expect(
    page
      .getByRole('region', {name: 'Yours, and only yours'})
      .getByRole('heading', {level: 3})
  ).toHaveCount(6);
  // The e2e server lets users sign up.
  await expect(page.getByRole('link', {name: 'Create an account'})).toHaveCount(
    1
  );
  await expect(
    page.getByRole('link', {name: 'Start your money diary'})
  ).toHaveAttribute('href', '/signup');
  await page.getByRole('link', {name: 'I already have an account'}).click();
  await expect(page).toHaveURL(/\/signin$/);
});

test('the app loads under the CSP', async ({profile}) => {
  const page = await (await profile()).newPage();
  const csp: string[] = [];
  page.on(
    'console',
    m => /Content.Security.Policy|CSP/i.test(m.text()) && csp.push(m.text())
  );
  const res = await page.goto('/');
  expect(res!.headers()['content-security-policy']).toContain(
    "'wasm-unsafe-eval'"
  );
  await page.waitForFunction(() => typeof tallybound !== 'undefined');
  expect(await call(page, 'status')).toBe('signed_out');
  expect(csp).toEqual([]);
});

test("what's running: refused signed out; signed in, the version, when this server started and the app's files' hash", async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await open(page);
  expect((await page.request.get('/api/v1/status')).status()).toBe(401);
  expect(await (await page.request.get('/api/v1/health')).json()).toEqual({
    ok: true,
  });
  await signUp(page, 'status', browserName);
  const s = await (await page.request.get('/api/v1/status')).json();
  expect(s).toMatchObject({ok: true, version: 'dev', image: null});
  // bin/e2e starts the server as the image does.
  expect(s.deployments[0]).toMatchObject({version: 'dev'});
  expect(s.uptime_s).toBeGreaterThanOrEqual(0);
  expect(s.client_sha256).toMatch(/^[0-9a-f]{64}$/);
});

/**
 * Answer the requests for the list of releases of the test build (build.ts).
 *
 * @param context - The browser context.
 * @param list - A function that gives the list, or null if the list is not
 *   available.
 */
async function releases(
  context: BrowserContext,
  list: () => object | null
): Promise<void> {
  await context.route('https://releases.example.test/**', r => {
    const body = list();
    return body
      ? r.fulfill({json: body, headers: {'access-control-allow-origin': '*'}})
      : r.abort();
  });
}

test('updates: this version, checked against the published releases as the device took it; the check can be turned off', async ({
  profile,
  browserName,
}) => {
  /**
   * Open the app on a new device, with a list of releases, and sign up.
   *
   * @param list - A function that gives the list for the hash of the service
   *   worker, or null if the list is not available.
   * @returns The Settings page, which the service worker controls.
   */
  const thisVersion = async (list: (hash: string) => object | null) => {
    const context = await profile();
    const page = await context.newPage();
    const res = await page.goto('/');
    expect(res!.headers()['content-security-policy']).toMatch(
      /connect-src 'self' https:\/\/releases\.example\.test/
    );
    const hash = createHash('sha256')
      .update(await (await page.request.get('/sw.js')).body())
      .digest('hex');
    await releases(context, () => list(hash));
    // Do a new check, because the route is in place now.
    await page.reload();
    await page.evaluate(async () => {
      for (const r of await navigator.serviceWorker.getRegistrations())
        await r.unregister();
      localStorage.clear();
    });
    await page.reload();
    await page.waitForFunction(() => typeof tallybound !== 'undefined');
    await signUp(page, 'updates', browserName);
    await page.waitForFunction(() =>
      localStorage.getItem('tallybound.appcheck.versions')
    );
    // After this step, the service worker controls this page, as it does each
    // time the app opens after this.
    await page.reload();
    await page.goto('/settings');
    return page;
  };

  const listed = await thisVersion(hash => ({
    releases: [{version: 'v9.9.9', sw_sha256: hash}],
  }));
  await expect(versionRow(listed)).toContainText(
    /Tallybound v9\.9\.9: a published release, checked \d/
  );
  const off = listed.getByRole('switch', {name: 'Check updates'});
  await expect(off).toBeChecked();
  await off.uncheck();
  expect(
    await listed.evaluate(() => localStorage.getItem('tallybound.appcheck.off'))
  ).toBe('1');

  await expect(
    versionRow(
      await thisVersion(() => ({
        releases: [{version: 'v9.9.8', sw_sha256: '0'.repeat(64)}],
      }))
    )
  ).toContainText('A build that is not a published release');
  await expect(versionRow(await thisVersion(() => null))).toContainText(
    'Not checked: Tallybound could not get the list of releases'
  );
});

// Chromium gets the script of a service worker itself, and Playwright cannot
// control that request. Thus this test puts a replacement for the update in
// the app: the waiting service worker and its check, as app.ts sets them.
// The unit tests examine the check. The test above examines the check of the
// first installation.
test("updates: the notice says what the check found; one that isn't a release is a warning, and Not now keeps this version", async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const page = await context.newPage();
  await open(page);
  await signUp(page, 'update', browserName);
  const notice = page.locator('.notice', {hasText: /is ready|update/});
  /**
   * Give the app a replacement for a waiting service worker and its check.
   *
   * @param check - The result of the check, or null if the check did not end.
   * @returns A promise for the end of the step in the page.
   */
  const waiting = (check: object | null) =>
    page.evaluate(c => {
      const app = document.querySelector<App>('ib-app');
      if (!app) throw new Error('no ib-app');
      const sent: string[] = [];
      Object.assign(window, {sent});
      // Object.assign accepts the replacement as it is. The replacement is not
      // a ServiceWorker.
      Object.assign(app, {
        updateReady: {postMessage: (m: string) => sent.push(m)},
        updateCheck: c,
        updateHidden: false,
      });
      app.requestUpdate();
    }, check);
  /**
   * Read the messages that the app sent to the replacement service worker.
   *
   * @returns The messages, or undefined if the page has no list.
   */
  const sent = () =>
    page.evaluate(() => ('sent' in window ? window.sent : undefined));

  await waiting(null);
  await expect(notice).toContainText(
    'A new version of Tallybound is ready. Checking it…'
  );
  await waiting({state: 'release', version: 'v9.9.9'});
  await expect(notice).toContainText(
    'Tallybound v9.9.9 is ready, a published release.'
  );
  await notice.getByRole('button', {name: 'Reload'}).click();
  expect(await sent()).toEqual(['update']);
  await waiting({state: 'unchecked'});
  await expect(notice).toContainText(
    'A new version of Tallybound is ready. Tallybound could not check it against the published releases.'
  );
  await waiting({state: 'off'});
  await expect(notice).toHaveText(
    /A new version of Tallybound is ready\.\s*Reload/
  );

  await waiting({state: 'not-release'});
  await expect(notice).toContainText(
    'This update is not a published Tallybound release. Possibly, a person changed it on the server.'
  );
  await expect(notice.getByRole('button', {name: 'Reload'})).toHaveCount(0);
  await notice.getByRole('button', {name: 'Use it anyway'}).click();
  expect(await sent()).toEqual(['update']);
  await waiting({state: 'not-release'});
  await notice.getByRole('button', {name: 'Not now'}).click();
  await expect(notice).toHaveCount(0);
  expect(await sent()).toEqual([]);
});

test("the service worker refuses a file that isn't this version's", async ({
  profile,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    "Playwright answers a service worker's own requests in Chromium"
  );
  const context = await profile();
  const page = await context.newPage();
  await open(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const main = await page.evaluate(
    () =>
      // This runs in the page. The readers are not there, and the selector
      // finds a script.
      new URL(
        document.querySelector<HTMLScriptElement>("script[src*='/assets/main']")
          ?.src ?? ''
      ).pathname
  );
  /**
   * Remove the main script from the caches, then get it again.
   *
   * @returns The HTTP status of the response.
   */
  const fetched = () =>
    page.evaluate(async path => {
      for (const k of await caches.keys())
        // Do as if the page loads the script for the first time.
        await (await caches.open(k)).delete(path);
      return (await fetch(path)).status;
    }, main);
  expect(await fetched()).toBe(200);
  await context.route(`**${main}`, r =>
    r.fulfill({
      body: "alert('changed on the server')",
      contentType: 'text/javascript',
    })
  );
  expect(await fetched()).toBe(502);
});

test('signed up, the device stays signed in and unlocked across reloads', async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await open(page);
  const username = await signUp(page, 'owner', browserName);
  await page.reload();
  await page.waitForFunction(() => typeof tallybound !== 'undefined');
  expect(await call(page, 'status')).toBe('ready');
  expect(readers.rec(await call(page, 'whoami')).username).toBe(username);
  const [personal] = readers.listOf(
    await call(page, 'listWorkspaces'),
    readers.rec
  );
  expect([personal.kind, personal.pending]).toEqual(['personal', 0]);
});

test('a second tab works through the first, and takes over when it closes', async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const first = await context.newPage();
  await open(first);
  await signUp(first, 'tabs', browserName);
  const second = await context.newPage();
  await open(second);
  const household = await call(
    second,
    'createHousehold',
    'From the second tab'
  );
  expect(workspaceNames(await call(first, 'listWorkspaces'))).toContain(
    'From the second tab'
  );
  await first.close();
  await expect.poll(() => call(second, 'status')).toBe('ready');
  // The worker of a tab that closes can answer for a short time after the tab
  // closes. A write that goes to it then comes back as "try again" (it does
  // not run two times). Thus, try again, as a person does.
  await call(second, 'renameWorkspace', household, 'After the hand-over').catch(
    e => {
      if (!/try again/.test(String(e))) throw e;
      return call(second, 'renameWorkspace', household, 'After the hand-over');
    }
  );
  expect(workspaceNames(await call(second, 'listWorkspaces'))).toContain(
    'After the hand-over'
  );
});

// When you go away from a page, iPhone Safari keeps the page, frozen, in its
// back-forward cache. These are the events that Safari sends then.
test("a page the browser caches stops leading, so a new tab isn't left waiting on it; shown again, it works through the new one", async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const first = await context.newPage();
  await open(first);
  await signUp(first, 'cached', browserName);
  await first.evaluate(() =>
    dispatchEvent(new PageTransitionEvent('pagehide', {persisted: true}))
  );
  const second = await context.newPage();
  await open(second);
  await expect.poll(() => call(second, 'status')).toBe('ready');
  // The worker of the cached page released its lock.
  expect(await locks(second)).toEqual({held: 1, waiting: 0});
  await first.evaluate(() =>
    dispatchEvent(new PageTransitionEvent('pageshow', {persisted: true}))
  );
  await expect.poll(() => call(first, 'status')).toBe('ready');
  expect(await locks(second)).toEqual({held: 1, waiting: 1});
});

test('a private window: the app works, kept in memory where the private file system is refused', async ({
  page,
  browserName,
}) => {
  await open(page);
  await signUp(page, 'private', browserName);
  expect(await call(page, 'listWorkspaces')).toHaveLength(1);
  await page.reload();
  await page.waitForFunction(() => typeof tallybound !== 'undefined');
  expect(await call(page, 'status')).toBe(
    browserName === 'webkit' ? 'signed_out' : 'ready'
  );
});

test('live updates reach another signed-in device', async ({
  profile,
  browserName,
}) => {
  const laptop = await (await profile()).newPage();
  await open(laptop);
  const username = await signUp(laptop, 'live', browserName);
  const household = await call(laptop, 'createHousehold', 'Before');
  const phone = await (await profile()).newPage();
  await open(phone);
  expect(
    await call(phone, 'signIn', {
      username,
      password: PASSWORD,
      deviceName: 'Phone',
    })
  ).toBe('ready');
  await call(laptop, 'renameWorkspace', household, 'Changed on the laptop');
  await expect
    .poll(async () => workspaceNames(await call(phone, 'listWorkspaces')), {
      timeout: 15_000,
    })
    .toContain('Changed on the laptop');
});
