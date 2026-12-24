// The browser tests' fixtures, on a USB iPhone: a test's first profile (or the one named below) is Safari on the
// phone, emptied first; any other is Playwright's WebKit on the Mac, at the same server, as the other person.
import {test as base, devices, type BrowserContext} from '@playwright/test';
import {BASE, PhoneContext, expect} from './phone.ts';

export {devices, expect};
export type {BrowserContext, Locator, Page} from '@playwright/test';

// Tests where the phone plays a later profile (counting from 0).
const PHONE_PROFILE: Record<string, number> = {
  'snapshots: a new device says how much of the saved copy it has downloaded, then shows the books': 1,
};

export const test = base.extend<{profile: () => Promise<BrowserContext>}>({
  profile: async ({playwright}, use, info) => {
    const opened: {close: () => Promise<void>}[] = [];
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
      return c as unknown as BrowserContext;
    });
    for (const c of opened) await c.close();
  },
  page: async ({}, use) => {
    const c = await PhoneContext.fresh();
    await use((await c.newPage()) as never);
    await c.close();
  },
});
