// The browser tests' fixtures, on a USB iPhone: a test's first profile (or the one named below) is Safari on the
// phone, emptied first; any other is Playwright's WebKit on the Mac, at the same server, as the other person.
import {
  test as base,
  devices,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {BASE, PhoneContext, PhonePage, expect} from './phone.ts';

export {devices, expect};
export type {BrowserContext, Locator, Page} from '@playwright/test';

// Tests where the phone plays a later profile (counting from 0).
const PHONE_PROFILE: Record<string, number> = {
  'snapshots: a new device says how much of the saved copy it has downloaded, then shows the books': 1,
};

/**
 * Tell if a value stands in for Playwright's Page in the specs: the phone's
 * page has what they use of one.
 *
 * @param x - The value.
 * @returns True if it is the phone's page.
 */
function standsInForPage(x: unknown): x is Page {
  return x instanceof PhonePage;
}

// The phone's context is not a BrowserContext: the specs run on it untyped, from device/pw/out/.
export const test = base.extend<{
  profile: () => Promise<BrowserContext | PhoneContext>;
}>({
  profile: async ({playwright}, use, info) => {
    const opened: Array<{close: () => Promise<void>}> = [];
    const phoneAt = PHONE_PROFILE[info.title] ?? 0;
    let n = 0;
    await use(async () => {
      const i = n++;
      const c =
        i === phoneAt
          ? await PhoneContext.fresh()
          : await playwright.webkit.launchPersistentContext(
              info.outputPath(`profile-${i}`),
              {baseURL: BASE, ignoreHTTPSErrors: true}
            );
      opened.push(c);
      return c;
    });
    for (const c of opened) await c.close();
  },
  page: async ({browserName}, use) => {
    const c = await PhoneContext.fresh();
    const p = await c.newPage();
    if (!standsInForPage(p))
      throw new Error(`no phone page to stand in for ${browserName}'s`);
    await use(p);
    await c.close();
  },
});
