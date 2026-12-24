// The engine in real browsers, under the app's real CSP, through the page's `ironbank` handle (no screens yet).
// Most tests use a persistent profile, as people do: Playwright's default contexts are ephemeral, like private
// windows, where WebKit refuses the private file system.
import { expect, type Page } from "@playwright/test";
import { test } from "./profile.ts";

declare const ironbank: { call: (method: string, ...args: unknown[]) => Promise<any> };

const PASSWORD = "a long enough test passphrase";

test.setTimeout(90_000);

async function open(page: Page): Promise<void> {
  await page.goto("/");
  await page.waitForFunction(() => typeof ironbank !== "undefined");
}

const call = (page: Page, method: string, ...args: unknown[]) => page.evaluate(([m, a]) => ironbank.call(m as string, ...(a as unknown[])), [method, args] as const);

async function signUp(page: Page, role: string, browserName: string): Promise<string> {
  const username = `${role}-${browserName}-${Date.now() % 1e7}`;
  const code = await call(page, "newRecoveryCode");
  await call(page, "signUp", { username, password: PASSWORD, deviceName: "Browser", recoveryCode: code });
  return username;
}

test("the app loads under the CSP", async ({ profile }) => {
  const page = await (await profile()).newPage();
  const csp: string[] = [];
  page.on("console", (m) => /Content.Security.Policy|CSP/i.test(m.text()) && csp.push(m.text()));
  const res = await page.goto("/");
  expect(res!.headers()["content-security-policy"]).toContain("'wasm-unsafe-eval'");
  await page.waitForFunction(() => typeof ironbank !== "undefined");
  expect(await call(page, "status")).toBe("signed_out");
  expect(csp).toEqual([]);
});

test("what's running: refused signed out; signed in, the version, when this server started and the app's files' hash", async ({ profile, browserName }) => {
  const page = await (await profile()).newPage();
  await open(page);
  expect((await page.request.get("/api/v1/status")).status()).toBe(401);
  expect(await (await page.request.get("/api/v1/health")).json()).toEqual({ ok: true });
  await signUp(page, "status", browserName);
  const s = await (await page.request.get("/api/v1/status")).json();
  expect(s).toMatchObject({ ok: true, version: "dev", image: null });
  expect(s.deployments[0]).toMatchObject({ version: "dev" }); // bin/e2e starts the server as the image does
  expect(s.uptime_s).toBeGreaterThanOrEqual(0);
  expect(s.client_sha256).toMatch(/^[0-9a-f]{64}$/);
});

test("signed up, the device stays signed in and unlocked across reloads", async ({ profile, browserName }) => {
  const page = await (await profile()).newPage();
  await open(page);
  const username = await signUp(page, "owner", browserName);
  await page.reload();
  await page.waitForFunction(() => typeof ironbank !== "undefined");
  expect(await call(page, "status")).toBe("ready");
  expect((await call(page, "whoami")).username).toBe(username);
  const [personal] = await call(page, "listWorkspaces");
  expect([personal.kind, personal.pending]).toEqual(["personal", 0]);
});

test("a second tab works through the first, and takes over when it closes", async ({ profile, browserName }) => {
  const context = await profile();
  const first = await context.newPage();
  await open(first);
  await signUp(first, "tabs", browserName);
  const second = await context.newPage();
  await open(second);
  const household = await call(second, "createHousehold", "From the second tab");
  expect((await call(first, "listWorkspaces")).map((w: any) => w.name)).toContain("From the second tab");
  await first.close();
  await expect.poll(() => call(second, "status")).toBe("ready");
  // A closing tab's worker can answer for a moment after the tab goes; a write sent to it then comes back as "try
  // again" (never run twice), so try again, as a person would.
  await call(second, "renameWorkspace", household, "After the hand-over").catch((e) => {
    if (!/try again/.test(String(e))) throw e;
    return call(second, "renameWorkspace", household, "After the hand-over");
  });
  expect((await call(second, "listWorkspaces")).map((w: any) => w.name)).toContain("After the hand-over");
});

// iPhone Safari keeps a page you leave, frozen, in its back-forward cache: these are the events it sends then.
test("a page the browser caches stops leading, so a new tab isn't left waiting on it; shown again, it works through the new one", async ({ profile, browserName }) => {
  const context = await profile();
  const first = await context.newPage();
  await open(first);
  await signUp(first, "cached", browserName);
  const locks = (page: Page) => page.evaluate(async () => { const q = await navigator.locks.query(); return { held: q.held?.length ?? 0, waiting: q.pending?.length ?? 0 }; });
  await first.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  const second = await context.newPage();
  await open(second);
  await expect.poll(() => call(second, "status")).toBe("ready");
  expect(await locks(second)).toEqual({ held: 1, waiting: 0 }); // the cached page's worker let go
  await first.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect.poll(() => call(first, "status")).toBe("ready");
  expect(await locks(second)).toEqual({ held: 1, waiting: 1 });
});

test("a private window: the app works, kept in memory where the private file system is refused", async ({ page, browserName }) => {
  await open(page);
  await signUp(page, "private", browserName);
  expect((await call(page, "listWorkspaces")).length).toBe(1);
  await page.reload();
  await page.waitForFunction(() => typeof ironbank !== "undefined");
  expect(await call(page, "status")).toBe(browserName === "webkit" ? "signed_out" : "ready");
});

test("live updates reach another signed-in device", async ({ profile, browserName }) => {
  const laptop = await (await profile()).newPage();
  await open(laptop);
  const username = await signUp(laptop, "live", browserName);
  const household = await call(laptop, "createHousehold", "Before");
  const phone = await (await profile()).newPage();
  await open(phone);
  expect(await call(phone, "signIn", { username, password: PASSWORD, deviceName: "Phone" })).toBe("ready");
  await call(laptop, "renameWorkspace", household, "Changed on the laptop");
  await expect.poll(async () => (await call(phone, "listWorkspaces")).map((w: any) => w.name), { timeout: 15_000 }).toContain("Changed on the laptop");
});
