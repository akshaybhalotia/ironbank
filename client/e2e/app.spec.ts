// The engine in real browsers, under the app's real CSP, through the page's `ironbank` handle (no screens yet).
// Most tests use a persistent profile, as people do: Playwright's default contexts are ephemeral, like private
// windows, where WebKit refuses the private file system.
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

declare const ironbank: {
  call: (method: string, ...args: unknown[]) => Promise<unknown>;
};

/**
 * Read the names of the workspaces the engine lists.
 *
 * @param list - What listWorkspaces gave.
 * @returns The names (undefined for a workspace with no name yet).
 */
function workspaceNames(list: unknown): Array<string | undefined> {
  return readers.listOf(list, (w, what) =>
    readers.opt(readers.str)(readers.rec(w, what).name, `${what}.name`)
  );
}

/**
 * Find the row that says which version this is, in Settings.
 *
 * @param page - The page.
 * @returns The row.
 */
function versionRow(page: Page): Locator {
  return page.locator('.kv', {hasText: 'This version'});
}

/**
 * Count the Web Locks this page's origin holds, and the ones waiting.
 *
 * @param page - The page.
 * @returns How many are held, and how many wait.
 */
function locks(page: Page): Promise<{held: number; waiting: number}> {
  return page.evaluate(async () => {
    const q = await navigator.locks.query();
    return {held: q.held?.length ?? 0, waiting: q.pending?.length ?? 0};
  });
}

const PASSWORD = 'a long enough test passphrase';

test.setTimeout(90_000);

async function open(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => typeof ironbank !== 'undefined');
}

const call = (page: Page, method: string, ...args: unknown[]) =>
  page.evaluate(([m, a]) => ironbank.call(m, ...a), [method, args] as const);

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
  await expect(page.getByRole('link', {name: 'Create an account'})).toHaveCount(
    1
  ); // the e2e server allows sign-ups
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
  await page.waitForFunction(() => typeof ironbank !== 'undefined');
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
  expect(s.deployments[0]).toMatchObject({version: 'dev'}); // bin/e2e starts the server as the image does
  expect(s.uptime_s).toBeGreaterThanOrEqual(0);
  expect(s.client_sha256).toMatch(/^[0-9a-f]{64}$/);
});

// The test build's list of releases, answered here (build.ts); null: unreachable.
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
    await page.reload(); // a fresh check: the route is in place now
    await page.evaluate(async () => {
      for (const r of await navigator.serviceWorker.getRegistrations())
        await r.unregister();
      localStorage.clear();
    });
    await page.reload();
    await page.waitForFunction(() => typeof ironbank !== 'undefined');
    await signUp(page, 'updates', browserName);
    await page.waitForFunction(() =>
      localStorage.getItem('ironbank.appcheck.versions')
    );
    await page.reload(); // now the worker runs this page, as on every later open
    await page.goto('/settings');
    return page;
  };

  const listed = await thisVersion(hash => ({
    releases: [{version: 'v9.9.9', sw_sha256: hash}],
  }));
  await expect(versionRow(listed)).toContainText(
    /ironbank v9\.9\.9: a published release, checked \d/
  );
  const off = listed.getByRole('switch', {name: 'Check updates'});
  await expect(off).toBeChecked();
  await off.uncheck();
  expect(
    await listed.evaluate(() => localStorage.getItem('ironbank.appcheck.off'))
  ).toBe('1');

  await expect(
    versionRow(
      await thisVersion(() => ({
        releases: [{version: 'v9.9.8', sw_sha256: '0'.repeat(64)}],
      }))
    )
  ).toContainText("A build that isn't a published release");
  await expect(versionRow(await thisVersion(() => null))).toContainText(
    "Not checked: ironbank couldn't get the list of releases"
  );
});

// Chromium fetches a service worker's own script itself, beyond Playwright's reach, so the update is stood in for here:
// the waiting worker and its check, as app.ts sets them (unit tests cover the check; the test above, the first install's).
test("updates: the notice says what the check found; one that isn't a release is a warning, and Not now keeps this version", async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const page = await context.newPage();
  await open(page);
  await signUp(page, 'update', browserName);
  const notice = page.locator('.notice', {hasText: /is ready|update/});
  const waiting = (check: object | null) =>
    page.evaluate(c => {
      const app = document.querySelector<App>('ib-app');
      if (!app) throw new Error('no ib-app');
      const sent: string[] = [];
      Object.assign(window, {sent});
      // Object.assign takes the stand-in worker as it is: it isn't a ServiceWorker.
      Object.assign(app, {
        updateReady: {postMessage: (m: string) => sent.push(m)},
        updateCheck: c,
        updateHidden: false,
      });
      app.requestUpdate();
    }, check);
  const sent = () =>
    page.evaluate(() => ('sent' in window ? window.sent : undefined));

  await waiting(null);
  await expect(notice).toContainText(
    'A new version of ironbank is ready. Checking it…'
  );
  await waiting({state: 'release', version: 'v9.9.9'});
  await expect(notice).toContainText(
    'ironbank v9.9.9 is ready, a published release.'
  );
  await notice.getByRole('button', {name: 'Reload'}).click();
  expect(await sent()).toEqual(['update']);
  await waiting({state: 'unchecked'});
  await expect(notice).toContainText(
    'A new version of ironbank is ready. ironbank could not check it against the published releases.'
  );
  await waiting({state: 'off'});
  await expect(notice).toHaveText(
    /A new version of ironbank is ready\.\s*Reload/
  );

  await waiting({state: 'not-release'});
  await expect(notice).toContainText(
    'This update is not a published ironbank release. Possibly, a person changed it on the server.'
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
      // In the page: the readers aren't there, and the selector names a script.
      new URL(
        document.querySelector<HTMLScriptElement>("script[src*='/assets/main']")
          ?.src ?? ''
      ).pathname
  );
  const fetched = () =>
    page.evaluate(async path => {
      for (const k of await caches.keys())
        await (await caches.open(k)).delete(path); // as if loaded for the first time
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
  await page.waitForFunction(() => typeof ironbank !== 'undefined');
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
  // A closing tab's worker can answer for a moment after the tab goes; a write sent to it then comes back as "try
  // again" (never run twice), so try again, as a person would.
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

// iPhone Safari keeps a page you leave, frozen, in its back-forward cache: these are the events it sends then.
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
  expect(await locks(second)).toEqual({held: 1, waiting: 0}); // the cached page's worker let go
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
  await page.waitForFunction(() => typeof ironbank !== 'undefined');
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
