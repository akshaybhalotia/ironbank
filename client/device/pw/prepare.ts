// Copies the browser tests into device/pw/out/ to run against the phone: only their imports change, plus the skips
// that are about Playwright's tools rather than the browser, which the phone can run for real (listed below).
import {mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';

const out = 'device/pw/out';
// Each by its message: the test.skip(...) that holds it is commented out on the phone.
const PLAYWRIGHT_ONLY = [
  "the service worker under Playwright's offline mode is checked in Chromium", // the proxy goes offline instead
  "holding back a worker's download is Chromium's", // the proxy holds it
];
// Tests a real phone can't run as written: skipped there, with why. The app's own behaviour in each is as designed.
const NOT_ON_A_PHONE: Array<[string, string]> = [
  [
    'a private window: the app works',
    "a private window needs its own browser profile; Web Inspector drives the phone's one Safari",
  ],
  [
    'the SQL console: a query on the copy',
    "the console is laptop-only (900 px and wider); this phone is 375 px and can't be resized",
  ],
  [
    'the command palette: ⌘K in a field',
    'it checks the phone-size sheet against an 844 px screen; on this phone the sheet fills its 628 px',
  ],
  [
    "snapshots: Backups' saved copy, and Check this workspace",
    'the screen names the device: on an iPhone it says "this phone", where the test expects a laptop\'s words',
  ],
];
await rm(out, {recursive: true, force: true});
await mkdir(out, {recursive: true});
const seen = new Set<string>();
for (const f of (await readdir('e2e')).filter(x => x.endsWith('.spec.ts'))) {
  let s = await readFile(`e2e/${f}`, 'utf8');
  // Either quote mark: the formatter picks the one with fewer escapes.
  s = s
    .replaceAll(/from (["'])@playwright\/test\1/g, "from '../fixtures.ts'")
    .replaceAll(/from (["'])\.\/profile\.ts\1/g, "from '../fixtures.ts'")
    .replaceAll(/from (["'])\.\.\/src\//g, 'from $1../../../src/');
  for (const skip of PLAYWRIGHT_ONLY) {
    const message = s.indexOf(skip);
    if (message < 0) continue;
    const start = s.lastIndexOf('test.skip(', message);
    const end = s.indexOf(');', message) + 2;
    const call = s.slice(start, end);
    s = `${s.slice(0, start)}${call.replaceAll(/^/gm, '// on the phone: ')}${s.slice(end)}`;
    seen.add(skip);
  }
  for (const [title, why] of NOT_ON_A_PHONE) {
    const at = s.search(
      new RegExp(
        `test\\(\\s*["']${title.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
      )
    );
    if (at < 0) continue;
    const body = s.indexOf('{\n', at) + 2;
    s = `${s.slice(0, body)}  test.skip(true, ${JSON.stringify(`on a phone: ${why}`)});\n${s.slice(body)}`;
    seen.add(title);
  }
  await writeFile(`${out}/${f}`, s);
}
for (const [title] of NOT_ON_A_PHONE)
  if (!seen.has(title))
    throw new Error(
      `device/pw/prepare.ts: no test named "${title}…" in e2e/, update the list`
    );
for (const skip of PLAYWRIGHT_ONLY)
  if (!seen.has(skip))
    throw new Error(
      `device/pw/prepare.ts: a skip changed in e2e/, update the list: ${skip}`
    );
await writeFile(
  `${out}/playwright.config.ts`,
  `import { defineConfig, devices } from "@playwright/test";
export default defineConfig({
  testDir: ".", outputDir: "/tmp/device-results", reporter: [["list"]], workers: 1, timeout: 300_000, expect: { timeout: 10_000 },
  use: { baseURL: process.env.IRONBANK_DEVICE_URL, ignoreHTTPSErrors: true },
  projects: [{ name: "iphone", use: { ...devices["Desktop Safari"] } }],
});
`
);
console.log('prepared');
