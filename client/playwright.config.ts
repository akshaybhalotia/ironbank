import {defineConfig, devices} from '@playwright/test';

// Playwright reads its config from the file's default export: the one default export in the code.
// oxlint-disable-next-line import/no-default-export
export default defineConfig({
  testDir: 'e2e',
  outputDir: '/tmp/playwright-results',
  reporter: [['list']],
  workers: 1,
  use: {baseURL: 'http://localhost:8000', trace: 'retain-on-failure'}, // bin/e2e keeps them in e2e-results/
  projects: [
    {name: 'chromium', use: {...devices['Desktop Chrome']}},
    {name: 'firefox', use: {...devices['Desktop Firefox']}},
    {name: 'webkit', use: {...devices['Desktop Safari']}},
  ],
});
