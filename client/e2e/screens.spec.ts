// The app through its screens, in real browsers under the real CSP: signing up and out, joining a household by
// invite, cancelling an invite, a change that didn't count, passkeys and approving a device, the app lock, and
// opening offline.
// Persistent profiles, as people use (see app.spec.ts).
import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";

const PASSWORD = "a long enough test passphrase, with more words";

const test = base.extend<{ profile: () => Promise<BrowserContext> }>({
  profile: async ({ playwright, browserName }, use, info) => {
    const opened: BrowserContext[] = [];
    await use(async () => {
      const c = await playwright[browserName].launchPersistentContext(info.outputPath(`profile-${opened.length}`), { baseURL: "http://localhost:8000" });
      opened.push(c);
      return c;
    });
    for (const c of opened) await c.close();
  },
});
test.setTimeout(120_000);

// Sign-up's three steps, from its first page: the account, the recovery code, then two groups of it.
async function signUp(page: Page, username: string): Promise<void> {
  await page.getByLabel("Username").fill(username);
  await page.locator("input[name=password]").fill(PASSWORD);
  await expect(page.locator(".strength")).toContainText("Strong");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.locator(".code b")).toHaveCount(8);
  const code = (await page.locator(".code b").allInnerTexts()).map((t) => t.split("\n")[0]);
  await page.getByText("I've saved it").click();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.locator(".code-in")).toHaveCount(2);
  for (const input of await page.locator(".code-in").all()) await input.fill(code[Number((await input.getAttribute("name"))!.slice(1))]);
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.locator(".shell")).toBeVisible({ timeout: 60_000 });
}

test("sign up through the screens, and stay signed in", async ({ profile, browserName }) => {
  const page = await (await profile()).newPage();
  const csp: string[] = [];
  page.on("console", (m) => /Content.Security.Policy|CSP/i.test(m.text()) && csp.push(m.text()));
  await page.goto("/");
  await page.getByRole("link", { name: "Create an account" }).click();
  await signUp(page, `owner-${browserName}-${Date.now() % 1e7}`);
  await expect(page.getByRole("heading", { name: "Nothing logged yet" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Nothing logged yet" })).toBeVisible();
  expect(csp).toEqual([]);
});
