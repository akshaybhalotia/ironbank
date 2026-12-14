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

// A household of one, made through the workspace list.
async function household(page: Page, name: string): Promise<void> {
  await page.locator(".side .wsbtn, .topbar .wsbtn").locator("visible=true").click();
  await page.getByRole("button", { name: "New household" }).click();
  await page.locator("dialog").getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Make household" }).click();
  await expect(page.locator(".wsbtn").locator("visible=true")).toContainText(name);
  await expect(page.locator("dialog").getByRole("heading", { name: `${name}'s main currency` })).toBeVisible(); // asked when it's made
  await page.locator("dialog").getByRole("button", { name: /^Use / }).click();
  await expect(page.locator("dialog")).toBeHidden();
}

const pin = async (page: Page, digits: string) => {
  for (const d of digits) await page.locator(".keys").getByRole("button", { name: d, exact: true }).click();
};

test("sign up through the screens, and stay signed in", async ({ profile, browserName }) => {
  const page = await (await profile()).newPage();
  const csp: string[] = [];
  page.on("console", (m) => /Content.Security.Policy|CSP/i.test(m.text()) && csp.push(m.text()));
  await page.goto("/");
  await page.getByRole("link", { name: "Create an account" }).click();
  await signUp(page, `owner-${browserName}-${Date.now() % 1e7}`);
  await expect(page.getByRole("heading", { name: "Nothing here yet" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Nothing here yet" })).toBeVisible();
  expect(csp).toEqual([]);
});

test("signing out with a change that couldn't be sent asks first, and erases nothing until told", async ({ profile, browserName }) => {
  const context = await profile();
  const page = await context.newPage();
  await page.goto("/signup");
  await signUp(page, `offline-${browserName}-${Date.now() % 1e7}`);
  await household(page, "Home");
  await context.setOffline(true);
  await page.locator(".side a, .tabs a").filter({ hasText: /^(Settings|More)$/ }).locator("visible=true").click();
  await page.locator(".kv").getByRole("button", { name: "Home" }).click();
  await page.locator("dialog").getByLabel("Name").fill("Renamed offline");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: /^Sign out of this/ }).click();
  await expect(page.getByRole("heading", { name: "1 change hasn't synced" })).toBeVisible();
  await page.getByRole("button", { name: "Stay signed in" }).click();
  await context.setOffline(false);
  await page.getByRole("button", { name: /^Sign out of this/ }).click();
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible(); // sent first, then signed out
});

test("an invite: the invitee signs up from the link, asks to join, and is let in", async ({ profile, browserName }) => {
  const earner = await (await profile()).newPage();
  await earner.goto("/signup");
  await signUp(earner, `earner-${browserName}-${Date.now() % 1e7}`);
  await earner.locator(".side .wsbtn, .topbar .wsbtn").locator("visible=true").click();
  await earner.getByRole("button", { name: "New household" }).click();
  await earner.locator("dialog").getByLabel("Name").fill("Home");
  await earner.getByRole("button", { name: "Make household" }).click();
  await expect(earner.locator(".wsbtn").locator("visible=true")).toContainText("Home");
  await earner.goto("/members");
  await earner.getByRole("button", { name: /Invite someone/ }).click();
  await earner.locator("dialog label.choice", { hasText: "Spender" }).click();
  await earner.getByRole("button", { name: "Make invite link" }).click();
  await expect(earner.getByRole("heading", { name: "Confirm it's you" })).toBeVisible(); // the reload ended the last check
  await earner.locator("dialog input[name=password]").fill(PASSWORD);
  await earner.getByRole("button", { name: "Confirm" }).click();
  const link = await earner.locator("dialog input[readonly]").inputValue();

  const invitee = await (await profile()).newPage();
  await invitee.goto(link);
  await expect(invitee.getByText("carry on with the link you opened")).toBeVisible();
  await invitee.getByRole("link", { name: "Create an account" }).click();
  await signUp(invitee, `invitee-${browserName}-${Date.now() % 1e7}`);
  await expect(invitee.getByText("Invite checked")).toBeVisible();
  await invitee.getByRole("button", { name: "Ask to join" }).click();
  await expect(invitee.getByRole("heading", { name: "Waiting to be let in" })).toBeVisible();

  await earner.reload(); // opening the app syncs, and an earner's device lets them in
  await expect(earner.locator(".item a.what")).toHaveCount(1, { timeout: 30_000 }); // the new member, in the members list
  await expect(earner.getByText("Open invites")).toHaveCount(0, { timeout: 30_000 });

  // Notifications: the earner's says who joined, unread, and opens their page; the invitee's says they were let in.
  const unread = earner.locator(".side .count, .topbar .bell i").locator("visible=true");
  await expect(unread).toHaveCount(1);
  await earner.locator(".side a[href='/notifications'], .topbar a.bell").locator("visible=true").click();
  await expect(earner.locator("button.note.unread")).toContainText("joined Home as Spender");
  await earner.locator("button.note.unread").click();
  await expect(earner).toHaveURL(/\/members\/[0-9a-f]{32}$/);
  await expect(unread).toHaveCount(0);
  await invitee.goto("/notifications");
  await expect(invitee.locator("button.note.unread")).toContainText("You were let in to Home", { timeout: 30_000 });
  await invitee.getByRole("button", { name: "Mark all as read" }).click();
  await expect(invitee.locator("button.note.unread")).toHaveCount(0);
  await expect(invitee.locator("button.note")).toHaveCount(1);
});

test("cancelling an invite: it leaves Members' open invites, and its link stops working", async ({ profile, browserName }) => {
  const page = await (await profile()).newPage();
  await page.goto("/signup");
  await signUp(page, `canceller-${browserName}-${Date.now() % 1e7}`);
  await household(page, "Home");
  await page.keyboard.press("4"); // Members
  await page.keyboard.press("i"); // Invite someone
  await page.getByRole("button", { name: "Make invite link" }).click();
  const link = await page.locator("dialog input[readonly]").inputValue();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText("Joins as Spender")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText("Open invites")).toHaveCount(0);
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "This invite doesn't work any more" })).toBeVisible();
});

test("a change that didn't count: made offline, refused once the role changed, reviewed and dismissed", async ({ profile, browserName }) => {
  const earner = await (await profile()).newPage();
  await earner.goto("/signup");
  await signUp(earner, `demoter-${browserName}-${Date.now() % 1e7}`);
  await household(earner, "Home");
  await earner.keyboard.press("4");
  await earner.keyboard.press("i");
  await earner.locator("dialog label.choice", { hasText: "Earner" }).click();
  await earner.getByRole("button", { name: "Make invite link" }).click();
  const link = await earner.locator("dialog input[readonly]").inputValue();
  await earner.getByRole("button", { name: "Done" }).click();

  const joinerContext = await profile();
  const joiner = await joinerContext.newPage();
  await joiner.goto(link);
  await joiner.getByRole("link", { name: "Create an account" }).click();
  await signUp(joiner, `demoted-${browserName}-${Date.now() % 1e7}`);
  await joiner.getByRole("button", { name: "Ask to join" }).click();
  await expect(joiner.getByRole("heading", { name: "Waiting to be let in" })).toBeVisible();
  await earner.reload(); // the earner's device lets them in
  await expect(earner.locator(".item a.what")).toHaveCount(1, { timeout: 30_000 }); // the new member, in the members list

  await joiner.goto("/");
  await joiner.locator(".wsbtn").locator("visible=true").click();
  await joiner.locator("dialog .ws", { hasText: "Home" }).click();
  await joinerContext.setOffline(true);
  await joiner.locator(".side a, .tabs a").filter({ hasText: /^(Settings|More)$/ }).locator("visible=true").click();
  await joiner.locator(".kv").getByRole("button", { name: "Home" }).click();
  await joiner.locator("dialog").getByLabel("Name").fill("Renamed offline");
  await joiner.getByRole("button", { name: "Save" }).click();

  await earner.locator(".item a.what").first().click(); // the joiner's page
  await earner.locator("label.choice", { hasText: "Viewer" }).click();
  const asked = earner.locator("dialog[open] input[name=password]"); // only if the last password check is too old
  if (await asked.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
    await asked.fill(PASSWORD);
    await earner.getByRole("button", { name: "Confirm" }).click();
  }
  await expect(earner.locator(".lede")).toContainText("Viewer");

  await joinerContext.setOffline(false);
  await joiner.reload();
  await expect(joiner.getByText("One of your changes wasn't allowed any more.")).toBeVisible({ timeout: 30_000 });
  await joiner.getByRole("link", { name: "Review" }).click();
  await expect(joiner.locator(".item")).toContainText("An edit to the household's name in Home");
  await expect(joiner.locator(".item")).toContainText("Your role no longer allows this");
  await joiner.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(joiner.getByRole("heading", { name: "Nothing to review" })).toBeVisible();
});

test("passkeys: add one, sign in with it, and that device stays locked until another approves it by code", async ({ profile, browserName }) => {
  test.skip(browserName !== "chromium", "the virtual authenticator needs Chromium's DevTools protocol");
  const laptopContext = await profile();
  const laptop = await laptopContext.newPage();
  const cdp = await laptopContext.newCDPSession(laptop);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const username = `passkey-${Date.now() % 1e7}`;
  await laptop.goto("/signup");
  await signUp(laptop, username);
  await laptop.locator(".side a, .tabs a").filter({ hasText: /^(Settings|More)$/ }).locator("visible=true").click();
  await laptop.getByRole("button", { name: "Add a passkey" }).click();
  await expect(laptop.locator(".kv", { hasText: "Added" })).toBeVisible();

  const phone = await (await profile()).newPage(); // another device, signed in with the password
  await phone.goto("/signin");
  await phone.getByLabel("Username").fill(username);
  await phone.locator("input[name=password]").fill(PASSWORD);
  await phone.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(phone.locator(".shell")).toBeVisible();

  await laptop.getByRole("button", { name: /^Sign out of this/ }).click();
  await laptop.getByRole("link", { name: "Sign in" }).click();
  await laptop.getByRole("button", { name: "Sign in with a passkey" }).click();
  await expect(laptop.getByRole("heading", { name: /^Unlock this/ })).toBeVisible(); // a passkey signs in, but doesn't unlock
  await expect(laptop.locator(".qr svg")).toBeVisible();
  const code = (await laptop.locator(".pair .code b").allInnerTexts()).join(" ");

  await phone.locator(".side a, .tabs a").filter({ hasText: /^(Settings|More)$/ }).locator("visible=true").click();
  await phone.locator(".kv a[href='/settings/devices']").click();
  await expect(phone.getByText("Waiting for approval")).toBeVisible();
  await phone.getByRole("button", { name: "Approve a new device" }).click();
  await phone.locator("dialog .code-in").fill(code);
  await expect(phone.locator("dialog .matched")).toContainText("is waiting");
  await phone.locator("dialog").getByRole("button", { name: /^Approve/ }).click();
  await expect(phone.getByRole("heading", { name: /^Approved: / })).toBeVisible();
  await expect(laptop.locator(".shell")).toBeVisible({ timeout: 30_000 }); // it unlocks on its own
});

test("the app lock: a PIN chosen twice, asked for on opening, and a wrong one says how many tries are left", async ({ profile, browserName }) => {
  const page = await (await profile()).newPage();
  await page.goto("/signup");
  await signUp(page, `locked-${browserName}-${Date.now() % 1e7}`);
  await page.goto("/settings/lock");
  await page.getByRole("button", { name: "Turn on the app lock" }).click();
  await page.locator("dialog input[name=password]").fill(PASSWORD); // the reload ended the last check
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("heading", { name: "Choose a PIN" })).toBeVisible();
  await pin(page, "246810");
  await expect(page.getByRole("heading", { name: "Type it again" })).toBeVisible();
  await pin(page, "246810");
  await expect(page.getByText("Unlock with")).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Locked" })).toBeVisible();
  await expect(page.locator(".shell")).toHaveCount(0);
  await pin(page, "111111");
  await expect(page.getByRole("alert")).toHaveText("Wrong PIN. 4 tries left, then your password.");
  await pin(page, "246810");
  await expect(page.locator(".shell")).toBeVisible();
});

test("offline: once the app has loaded, it opens with no connection", async ({ profile, browserName }) => {
  test.skip(browserName !== "chromium", "the service worker under Playwright's offline mode is checked in Chromium");
  const context = await profile();
  const page = await context.newPage();
  await page.goto("/signup");
  await signUp(page, `offline-open-${Date.now() % 1e7}`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); // from now on the service worker serves the app
  await expect(page.locator(".shell")).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".shell")).toBeVisible();
  await expect(page.getByText("Offline. Showing what's saved")).toBeVisible();
});

test("notifications: turned on in Settings, the device registers with the server, still on when reopened; turned off, it doesn't", async ({ profile, browserName }) => {
  test.skip(browserName !== "chromium", "standing in for the browser's push service is checked in Chromium");
  const context = await profile();
  await context.addInitScript(() => {
    // Headless browsers have no notification prompt or push service: stand in for both, kept across reloads as a
    // browser keeps them. The server still checks the subscription. Answers are slow, so opening the app on
    // Settings asks twice at once (registering again, and the switch).
    const kept = (k: string, v?: string | null) => (v === undefined ? localStorage.getItem(k) : v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v));
    Object.defineProperty(Notification, "permission", { get: () => kept("stub-permission") ?? "default" });
    Notification.requestPermission = async () => (kept("stub-permission", "granted"), "granted");
    const keys = { p256dh: "BPk", auth: "xyz" };
    const sub = { endpoint: "https://push.example.test/ironbank", toJSON: () => ({ endpoint: "https://push.example.test/ironbank", keys }), unsubscribe: async () => (kept("stub-sub", null), true) };
    PushManager.prototype.subscribe = async () => (kept("stub-sub", "1"), sub as unknown as PushSubscription);
    PushManager.prototype.getSubscription = () => new Promise((r) => setTimeout(() => r(kept("stub-sub") ? (sub as unknown as PushSubscription) : null), 300));
  });
  const page = await context.newPage();
  await page.goto("/signup");
  await signUp(page, `notified-${Date.now() % 1e7}`);
  await page.locator(".side a, .tabs a").filter({ hasText: /^(Settings|More)$/ }).locator("visible=true").click();
  const row = page.locator(".kv", { hasText: "Notifications" });
  await row.getByRole("button", { name: "Turn on" }).click();
  await expect(row).toContainText("On"); // shown once the server took the subscription
  await page.reload();
  await expect(row.getByRole("button", { name: "Turn off" })).toBeVisible();
  await row.getByRole("button", { name: "Turn off" }).click();
  await expect(row.getByRole("button", { name: "Turn on" })).toBeVisible();
});

test("accounts: the first asks for the main currency; Books groups and totals them; closing only at zero; deleting", async ({ profile, browserName }) => {
  const page = await (await profile()).newPage();
  await page.goto("/");
  await page.getByRole("link", { name: "Create an account" }).click();
  await signUp(page, `books-${browserName}-${Date.now() % 1e7}`);
  await page.goto("/books");
  const dialog = page.locator("dialog");
  await page.getByRole("button", { name: "Add an account" }).click();

  await expect(dialog.getByRole("heading", { name: /main currency$/ })).toBeVisible();
  await expect(dialog).toContainText("Picked from this browser's region.");
  await dialog.getByRole("button", { name: "Change" }).click();
  await dialog.getByLabel("Find a currency").fill("rup");
  await dialog.getByRole("button", { name: /^Indian rupee/ }).click();
  await dialog.getByRole("button", { name: "Use Indian rupee" }).click();

  await expect(dialog.getByRole("heading", { name: "Add an account" })).toBeVisible();
  await dialog.getByLabel("Name").fill("Joint savings");
  await dialog.getByLabel("Balance on the day you start").fill("1,20,000");
  await dialog.getByRole("button", { name: "Add account" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Indian rupees" })).toBeVisible();
  await expect(page.locator(".totals")).toContainText("₹1,20,000.00");

  await page.getByRole("button", { name: /^Add/ }).locator("visible=true").click();
  await dialog.getByRole("button", { name: /^Account/ }).click();
  await dialog.getByText("Credit card").click();
  await dialog.getByLabel("Name").fill("Home card");
  await dialog.getByLabel("Owed on that day").fill("12,400");
  await dialog.getByRole("button", { name: "Add account" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Owed" })).toBeVisible();
  await expect(page.locator(".totals")).toContainText("₹12,400.00");

  await page.getByRole("link", { name: /Joint savings/ }).click();
  await expect(page.locator(".big-amt")).toHaveText("₹1,20,000.00");
  await page.getByRole("button", { name: "Close account" }).click();
  await expect(dialog).toContainText("Only an account at ₹0.00 can be closed");
  await expect(dialog.getByRole("button", { name: "Close account" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Keep it open" }).click();

  await page.getByRole("button", { name: "Edit account" }).click();
  await dialog.getByLabel("Balance on the day you start").fill("0");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator(".big-amt")).toHaveText("₹0.00");
  await page.getByRole("button", { name: "Close account" }).click();
  await dialog.getByRole("button", { name: "Close account" }).click();
  await expect(page.locator(".lede")).toContainText("Closed");
  await page.getByRole("button", { name: "Reopen account" }).click();
  await expect(page.locator(".lede")).not.toContainText("Closed");

  await page.getByRole("button", { name: "Delete account" }).click();
  await dialog.getByRole("button", { name: "Delete account" }).click();
  await expect(page).toHaveURL(/\/books$/);
  await expect(page.getByRole("link", { name: /Joint savings/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Home card/ })).toBeVisible();
});

test("entries: a transfer and income from Add; the Log finds them by search and filter; an account's page lists them", async ({ profile, browserName }) => {
  const page = await (await profile()).newPage();
  await page.goto("/");
  await page.getByRole("link", { name: "Create an account" }).click();
  await signUp(page, `entries-${browserName}-${Date.now() % 1e7}`);
  await page.goto("/books");
  const dialog = page.locator("dialog");
  await page.getByRole("button", { name: "Add an account" }).click();
  await dialog.getByRole("button", { name: "Change" }).click();
  await dialog.getByLabel("Find a currency").fill("rup");
  await dialog.getByRole("button", { name: /^Indian rupee/ }).click();
  await dialog.getByRole("button", { name: "Use Indian rupee" }).click();
  for (const [name, balance] of [["Joint savings", "1,20,000"], ["Cash in hand", "0"]]) {
    if (name !== "Joint savings") {
      await page.getByRole("button", { name: /^Add/ }).locator("visible=true").click();
      await dialog.getByRole("button", { name: /^Account/ }).click();
    }
    await dialog.getByText(name === "Cash in hand" ? "Cash" : "Savings", { exact: true }).click();
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByLabel("Balance on the day you start").fill(balance);
    await dialog.getByRole("button", { name: "Add account" }).click();
    await expect(dialog).toBeHidden();
  }

  await page.getByRole("button", { name: /^Add/ }).locator("visible=true").click();
  await dialog.getByRole("button", { name: /^Transfer/ }).click();
  await dialog.getByLabel("Amount").fill("1,500");
  await dialog.getByLabel("From").selectOption({ label: "Joint savings" });
  await dialog.getByLabel("To").selectOption({ label: "Cash in hand" });
  await dialog.getByLabel("Note").fill("For the week");
  await dialog.getByRole("button", { name: "Save transfer" }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: /^Add/ }).locator("visible=true").click();
  await dialog.getByRole("button", { name: /^Income/ }).click();
  await dialog.getByLabel("Amount").fill("312");
  await dialog.getByText("Interest", { exact: true }).click();
  await dialog.getByRole("button", { name: "Save income" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".totals")).toContainText("₹1,20,312.00");

  await page.goto("/");
  await expect(page.locator(".log-row").first()).toContainText("Interest");
  await expect(page.locator(".log-row", { hasText: "To Cash in hand" })).toContainText("₹1,500.00");
  await page.getByLabel("Search the Log").fill("week");
  await expect(page.getByRole("status")).toHaveText("1 found");
  await expect(page.locator(".log-row")).toHaveCount(1);
  await page.getByLabel("Search the Log").fill("");
  await page.getByLabel("Kind").selectOption({ label: "Income" });
  await expect(page.locator(".log-row")).toHaveCount(1);
  await expect(page.locator(".log-row")).toContainText("+₹312.00");

  await page.goto("/books");
  await page.getByRole("link", { name: /Cash in hand/ }).click();
  await expect(page.locator(".big-amt")).toHaveText("₹1,500.00");
  await expect(page.locator(".entry", { hasText: "From Joint savings" })).toContainText("+₹1,500.00");
  await page.locator(".entry", { hasText: "From Joint savings" }).click();
  await expect(dialog.getByRole("heading", { name: "Edit transfer" })).toBeVisible();
  await dialog.getByRole("button", { name: "Delete transfer" }).click();
  await dialog.getByRole("button", { name: "Delete transfer" }).click();
  await expect(page.locator(".big-amt")).toHaveText("₹0.00");
});


test("reconciling: tick to balanced and save it; a difference nobody finds becomes a correction, which can be deleted", async ({ profile, browserName }) => {
  const page = await (await profile()).newPage();
  await page.goto("/");
  await page.getByRole("link", { name: "Create an account" }).click();
  await signUp(page, `reconcile-${browserName}-${Date.now() % 1e7}`);
  await page.goto("/books");
  const dialog = page.locator("dialog");
  await page.getByRole("button", { name: "Add an account" }).click();
  await dialog.getByRole("button", { name: "Change" }).click();
  await dialog.getByLabel("Find a currency").fill("rup");
  await dialog.getByRole("button", { name: /^Indian rupee/ }).click();
  await dialog.getByRole("button", { name: "Use Indian rupee" }).click();
  await dialog.getByLabel("Name").fill("Joint savings");
  await dialog.getByLabel("Balance on the day you start").fill("1,20,000");
  await dialog.getByRole("button", { name: "Add account" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".entry", { hasText: "Joint savings" })).toContainText("Not reconciled yet");
  await page.getByRole("button", { name: /^Add/ }).locator("visible=true").click();
  await dialog.getByRole("button", { name: /^Income/ }).click();
  await dialog.getByLabel("Amount").fill("312");
  await dialog.getByText("Interest", { exact: true }).click();
  await dialog.getByRole("button", { name: "Save income" }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole("link", { name: /Joint savings/ }).click();
  await page.getByRole("link", { name: "Reconcile" }).click();
  await page.getByLabel("What the bank says").fill("1,20,312");
  await expect(page.getByRole("status")).toContainText("₹312.00 apart");
  await page.locator(".tickrow", { hasText: "Interest" }).click();
  await expect(page.getByRole("status")).toHaveText("1 ticked. It balances.");
  await page.getByRole("button", { name: "Save as balanced" }).click();
  await expect(page.getByRole("heading", { name: "Joint savings balances" })).toBeVisible();
  await page.getByRole("link", { name: "Back to Joint savings" }).click();
  await expect(page.locator(".lede")).toContainText("Last balanced");

  await page.getByRole("link", { name: "Reconcile" }).click();
  await page.getByLabel("What the bank says").fill("1,20,352");
  await expect(page.getByRole("status")).toContainText("No entries since it balanced");
  await page.getByRole("button", { name: "Can't find it? Record a correction" }).click();
  await expect(dialog).toContainText("Joint savings has ₹40.00 more than ironbank counts");
  await dialog.getByRole("button", { name: "Record correction" }).click();
  await expect(page.getByRole("heading", { name: "Joint savings balances" })).toBeVisible(); // recorded and saved together
  await page.getByRole("link", { name: "Back to Joint savings" }).click();
  await expect(page.locator(".cause")).toContainText("Includes a correction");
  await page.locator(".entry", { hasText: "Correction" }).click();
  await dialog.getByRole("button", { name: "Delete correction" }).click();
  await expect(page.locator(".lede")).toContainText("Changed since it balanced");
});
