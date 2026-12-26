// A test of the user guide at /docs/, with the real headers of the server. The guide runs in a sandbox, with an
// origin of its own. Its scripts, its theme and its search work there. The service worker of the app does not
// send the page of the app in place of the guide. bin/e2e builds the guide into docs-site/dist/.
import {test, expect, type Page} from '@playwright/test';

/**
 * Keep the errors of a page: console errors, script errors, failed responses and blocks of the CSP.
 *
 * @param page - The page.
 * @returns The list, which fills while the page runs.
 */
async function watch(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on('console', m => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', e => problems.push(e.message));
  page.on(
    'response',
    r => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`)
  );
  await page.addInitScript(() =>
    document.addEventListener('securitypolicyviolation', e =>
      console.error(`CSP blocked ${e.blockedURI} (${e.violatedDirective})`)
    )
  );
  return problems;
}

test('the guide works in its sandbox, with its search', async ({page}) => {
  const problems = await watch(page);
  await page.goto('/docs/');
  await expect(page.locator('h1')).toHaveText('tallybound user guide');
  expect(await page.evaluate(() => origin), 'an origin of its own').toBe(
    'null'
  );
  expect(
    await page.evaluate(() => document.documentElement.dataset.theme)
  ).toMatch(/^(light|dark)$/);
  await expect(page.locator('.ib-version')).toContainText('This guide is for');

  await page.locator('[data-open-modal]').first().click();
  await page.locator('dialog[open] input').fill('recovery code');
  await expect(page.locator('.pagefind-ui__result').first()).toBeVisible();

  await page.goto('/docs/stuck/money-entries/');
  const question = page.locator('.sl-markdown-content details').first();
  await question.locator('summary').click();
  await expect(question).toHaveAttribute('open', '');
  await question.getByRole('link', {name: 'Offline and sync'}).click();
  await expect(page.locator('h1')).toHaveText('Offline and sync');
  expect(problems).toEqual([]);
});

test('a page that the guide does not have gets the not-found page of the guide', async ({
  page,
}) => {
  const r = await page.goto('/docs/no-such-page/');
  expect(r?.status()).toBe(404);
  expect(r?.headers()['content-security-policy']).toMatch(
    /^sandbox allow-scripts;/
  );
  await expect(page.locator('h1')).toContainText('404');
});

test('the service worker of the app lets the guide through', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    "Playwright answers a service worker's own requests in Chromium"
  );
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.goto('/docs/');
  await expect(page.locator('h1')).toHaveText('tallybound user guide');
});
