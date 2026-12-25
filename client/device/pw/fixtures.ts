// This module gives the fixtures of the browser tests on an iPhone on USB.
// The first profile of a test is Safari on the phone, emptied first. For some
// tests, the list below names a different profile for the phone. All other
// profiles are Playwright's WebKit on the Mac, on the same server, as the
// other person.
import {
  test as base,
  devices,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {BASE, PhoneContext, PhonePage, expect} from './phone.ts';

export {devices, expect};
export type {BrowserContext, Locator, Page} from '@playwright/test';

// These are the tests in which the phone is a subsequent profile. The index
// of the profile starts at 0.
const PHONE_PROFILE: Record<string, number> = {
  'snapshots: a new device says how much of the saved copy it has downloaded, then shows the books': 1,
};

/**
 * Tell if a value can replace Playwright's Page in the specs.
 *
 * The page of the phone has the parts of a Page that the specs use.
 *
 * @param x - The value.
 * @returns True if it is the page of the phone.
 */
function standsInForPage(x: unknown): x is Page {
  return x instanceof PhonePage;
}

// The context of the phone is not a BrowserContext. The specs use it without
// types, from device/pw/out/.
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
