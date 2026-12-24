// A test with persistent browser profiles, as people use: Playwright's default contexts are ephemeral, like private
// windows, where WebKit refuses the private file system. Each profile closes after its test.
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
