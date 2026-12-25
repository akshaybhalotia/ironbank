// A Playwright test that has persistent browser profiles, as people use.
// The default contexts of Playwright are temporary, like private windows.
// In a private window, WebKit refuses the private file system.
// Each profile closes after its test.
import {test as base, type BrowserContext} from '@playwright/test';

export const test = base.extend<{profile: () => Promise<BrowserContext>}>({
  profile: async ({playwright, browserName}, use, info) => {
    const opened: BrowserContext[] = [];
    await use(async () => {
      const c = await playwright[browserName].launchPersistentContext(
        info.outputPath(`profile-${opened.length}`),
        {baseURL: 'http://localhost:8000'}
      );
      opened.push(c);
      return c;
    });
    for (const c of opened) await c.close();
  },
});
