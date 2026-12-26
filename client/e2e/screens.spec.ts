// Tests of the app through its screens, in real browsers, under the real CSP.
// The tests include these steps:
// - sign up and sign out.
// - join a household with an invite.
// - cancel an invite.
// - a change that did not count.
// - passkeys, and the approval of a device.
// - the app lock.
// - open the app offline.
// - budget heads.
// The tests use persistent profiles, as people use (see profile.ts).
import {readFile} from 'node:fs/promises';
import {expect, type Page} from '@playwright/test';
import {test} from './profile.ts';
import * as readers from '../src/check.ts';

const PASSWORD = 'a long enough test passphrase, with more words';

test.setTimeout(120_000);

/**
 * Do the three steps of sign-up, from its first page.
 *
 * The steps are the account, the recovery code, and then two groups of the
 * recovery code.
 *
 * @param page - The page, on the first page of sign-up.
 * @param username - The username.
 */
async function signUp(page: Page, username: string): Promise<void> {
  await page.getByLabel('Username').fill(username);
  await page.locator('input[name=password]').fill(PASSWORD);
  await expect(page.locator('.strength')).toContainText('Strong');
  await page.getByRole('button', {name: 'Next'}).click();
  await expect(page.locator('.code b')).toHaveCount(8);
  const code = (await page.locator('.code b').allInnerTexts()).map(
    t => t.split('\n')[0]
  );
  await page.getByText('I saved it in a safe place').click();
  await page.getByRole('button', {name: 'Next'}).click();
  await expect(page.locator('.code-in')).toHaveCount(2);
  for (const input of await page.locator('.code-in').all())
    await input.fill(
      code[Number((await input.getAttribute('name'))!.slice(1))]
    );
  await page.getByRole('button', {name: 'Finish'}).click();
  await expect(page.locator('.shell')).toBeVisible({timeout: 60_000});
}

/**
 * Make a household of one member through the list of workspaces.
 *
 * @param page - The page.
 * @param name - The name of the household.
 */
async function household(page: Page, name: string): Promise<void> {
  await page
    .locator('.side .wsbtn, .topbar .wsbtn')
    .locator('visible=true')
    .click();
  await page.getByRole('button', {name: 'New household'}).click();
  await page.locator('dialog').getByLabel('Name').fill(name);
  await page.getByRole('button', {name: 'Make household'}).click();
  await expect(page.locator('.wsbtn').locator('visible=true')).toContainText(
    name
  );
  // The app asks for the main currency when it makes the household.
  await expect(
    page
      .locator('dialog')
      .getByRole('heading', {name: `${name}'s main currency`})
  ).toBeVisible();
  await page.locator('dialog').getByRole('button', {name: /^Use /}).click();
  await expect(page.locator('dialog')).toBeHidden();
}

/**
 * Get the time some days from now.
 *
 * @param n - The number of days after now. A negative number is a number of
 *   days before now.
 * @returns The time.
 */
function daysAhead(n: number): Date {
  return new Date(Date.now() + n * 86_400_000);
}

/**
 * Get the day of the month some days from now.
 *
 * @param n - The number of days after now. A negative number is a number of
 *   days before now.
 * @returns The day of the month.
 */
function inDays(n: number): number {
  return daysAhead(n).getDate();
}

/**
 * Type a PIN on the keys of the app lock.
 *
 * @param page - The page.
 * @param digits - The digits of the PIN.
 */
const pin = async (page: Page, digits: string) => {
  for (const d of digits)
    await page
      .locator('.keys')
      .getByRole('button', {name: d, exact: true})
      .click();
};

test('sign up through the screens, and stay signed in', async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  const csp: string[] = [];
  page.on(
    'console',
    m => /Content.Security.Policy|CSP/i.test(m.text()) && csp.push(m.text())
  );
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `owner-${browserName}-${Date.now() % 1e7}`);
  await expect(
    page.getByRole('heading', {name: 'Nothing here yet'})
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole('heading', {name: 'Nothing here yet'})
  ).toBeVisible();
  expect(csp).toEqual([]);
});

test("signing out with a change that couldn't be sent asks first, and erases nothing until told", async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const page = await context.newPage();
  await page.goto('/signup');
  await signUp(page, `offline-${browserName}-${Date.now() % 1e7}`);
  await household(page, 'Home');
  await context.setOffline(true);
  await page
    .locator('.side a, .tabs a')
    .filter({hasText: /^(Settings|More)$/})
    .locator('visible=true')
    .click();
  await page.locator('.kv').getByRole('button', {name: 'Home'}).click();
  await page.locator('dialog').getByLabel('Name').fill('Renamed offline');
  await page.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('button', {name: /^Sign out of this/}).click();
  await expect(
    page.getByRole('heading', {name: '1 change is not synced yet'})
  ).toBeVisible();
  await page.getByRole('button', {name: 'Stay signed in'}).click();
  await context.setOffline(false);
  await page.getByRole('button', {name: /^Sign out of this/}).click();
  // The app sends the change first, and then it signs out.
  await expect(page.getByRole('link', {name: 'Sign in'})).toBeVisible();
});

test('an invite: the invitee signs up from the link, asks to join, and is let in', async ({
  profile,
  browserName,
}) => {
  const earner = await (await profile()).newPage();
  await earner.goto('/signup');
  await signUp(earner, `earner-${browserName}-${Date.now() % 1e7}`);
  await earner
    .locator('.side .wsbtn, .topbar .wsbtn')
    .locator('visible=true')
    .click();
  await earner.getByRole('button', {name: 'New household'}).click();
  await earner.locator('dialog').getByLabel('Name').fill('Home');
  await earner.getByRole('button', {name: 'Make household'}).click();
  await expect(earner.locator('.wsbtn').locator('visible=true')).toContainText(
    'Home'
  );
  await earner.goto('/members');
  await earner.getByRole('button', {name: /Invite someone/}).click();
  await earner.locator('dialog label.choice', {hasText: 'Spender'}).click();
  await earner.getByRole('button', {name: 'Make invite link'}).click();
  await expect(
    earner.getByRole('heading', {name: 'Confirm that it is you'})
  ).toBeVisible(); // The reload ended the last password check.
  await earner.locator('dialog input[name=password]').fill(PASSWORD);
  await earner.getByRole('button', {name: 'Confirm'}).click();
  const link = await earner.locator('dialog input[readonly]').inputValue();

  const invitee = await (await profile()).newPage();
  await invitee.goto(link);
  await expect(
    invitee.getByText('continue with the link that you opened')
  ).toBeVisible();
  await invitee.getByRole('link', {name: 'Create an account'}).click();
  await signUp(invitee, `invitee-${browserName}-${Date.now() % 1e7}`);
  await expect(invitee.getByText('Invite checked')).toBeVisible();
  await invitee.getByRole('button', {name: 'Ask to join'}).click();
  await expect(
    invitee.getByRole('heading', {name: 'Waiting for approval'})
  ).toBeVisible();

  // When the app opens, it syncs. Then the device of an earner lets the invitee
  // in.
  await earner.reload();
  await expect(earner.locator('.item a.what')).toHaveCount(1, {
    timeout: 30_000,
  }); // The new member shows in the list of members.
  await expect(earner.getByText('Open invites')).toHaveCount(0, {
    timeout: 30_000,
  });

  // Notifications. The notification of the earner tells who joined. It is
  // unread, and it opens the page of that member. The notification of the
  // invitee tells that the invitee was let in.
  const unread = earner
    .locator('.side .count, .topbar .bell i')
    .locator('visible=true');
  await expect(unread).toHaveCount(1);
  await earner
    .locator(".side a[href='/notifications'], .topbar a.bell")
    .locator('visible=true')
    .click();
  await expect(earner.locator('button.note.unread')).toContainText(
    'joined Home as Spender'
  );
  await earner.locator('button.note.unread').click();
  await expect(earner).toHaveURL(/\/members\/[0-9a-f]{32}$/);
  await expect(unread).toHaveCount(0);
  await invitee.goto('/notifications');
  await expect(invitee.locator('button.note.unread')).toContainText(
    'You are now a member of Home',
    {timeout: 30_000}
  );
  await invitee.getByRole('button', {name: 'Mark all as read'}).click();
  await expect(invitee.locator('button.note.unread')).toHaveCount(0);
  await expect(invitee.locator('button.note')).toHaveCount(1);
});

test("debts between members: Paid for someone, the debt on Home's Books, settled outside Tallybound, then All square", async ({
  profile,
  browserName,
}) => {
  const earner = await (await profile()).newPage();
  await earner.goto('/signup');
  await signUp(earner, `debts-${browserName}-${Date.now() % 1e7}`);
  await household(earner, 'Home');
  await earner.goto('/members');
  await earner.getByRole('button', {name: /Invite someone/}).click();
  await earner.locator('dialog label.choice', {hasText: 'Spender'}).click();
  await earner.getByRole('button', {name: 'Make invite link'}).click();
  await expect(
    earner.getByRole('heading', {name: 'Confirm that it is you'})
  ).toBeVisible();
  await earner.locator('dialog input[name=password]').fill(PASSWORD);
  await earner.getByRole('button', {name: 'Confirm'}).click();
  const link = await earner.locator('dialog input[readonly]').inputValue();
  const invitee = await (await profile()).newPage();
  const them = `owes-${browserName}-${Date.now() % 1e7}`;
  await invitee.goto(link);
  await invitee.getByRole('link', {name: 'Create an account'}).click();
  await signUp(invitee, them);
  await invitee.getByRole('button', {name: 'Ask to join'}).click();
  await expect(
    invitee.getByRole('heading', {name: 'Waiting for approval'})
  ).toBeVisible();
  await earner.reload();
  await expect(earner.locator('.item a.what')).toHaveCount(1, {
    timeout: 30_000,
  });

  // You paid 1,500.00 for the other member. The test uses "Paid for someone"
  // from Add, in Home.
  const dialog = earner.locator('dialog');
  await earner.goto('/');
  await earner
    .getByRole('button', {name: /^Add spend/})
    .locator('visible=true')
    .first()
    .click();
  await dialog.getByRole('button', {name: /^Paid for someone/}).click();
  await dialog.getByLabel('Amount', {exact: true}).fill('1,500');
  await expect(dialog.locator('.split')).toContainText(
    new RegExp(`${them} owes you\\D*1,500\\.00`)
  ); // The amount is in the main currency of Home.
  await dialog.getByLabel('Note').fill('Concert tickets');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await expect(dialog).toBeHidden();
  // There are no accounts yet, but Between members shows the debt.
  await earner.goto('/books');
  await expect(earner.locator('.owe')).toContainText(
    new RegExp(`${them} owes you \\D*1,500\\.00`)
  );
  await expect(
    earner.locator('.log-row', {hasText: 'Concert tickets'})
  ).toBeVisible();

  // Settle "outside Tallybound", because Home does not have two accounts that
  // fit. Then the members are square, the debt has a stamp, and the "All
  // square" sticker shows.
  await earner.getByRole('button', {name: 'Settle the debt'}).click();
  await expect(dialog.getByText('settled outside Tallybound')).toBeVisible();
  await dialog.getByRole('button', {name: 'Settle'}).click();
  await expect(dialog).toBeHidden();
  await expect(earner.locator('.owe.square')).toBeVisible();
  await expect(
    earner.locator('.log-row', {hasText: 'Concert tickets'}).locator('.stamp')
  ).toHaveText('Settled');
  await expect(
    earner.locator('.sticker', {hasText: 'All square'})
  ).toBeVisible();
  await earner.goto('/');
  await expect(
    earner.locator('.log-row', {hasText: 'Concert tickets'})
  ).toContainText('You paid for');
});

test('repeating: a transfer that repeats every month, its next date in Repeating, its page, then stopped', async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `repeat-${browserName}-${Date.now() % 1e7}`);
  await page.goto('/books');
  const dialog = page.locator('dialog');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  for (const [name, balance] of [
    ['Joint savings', '1,20,000'],
    ['Cash in hand', '0'],
  ]) {
    if (name !== 'Joint savings') {
      await page
        .getByRole('button', {name: /^Add/})
        .locator('visible=true')
        .click();
      await dialog.getByRole('button', {name: /^Account/}).click();
    }
    await dialog
      .getByText(name === 'Cash in hand' ? 'Cash' : 'Savings', {exact: true})
      .click();
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByLabel('Balance on the day you start').fill(balance);
    await dialog.getByRole('button', {name: 'Add account'}).click();
    await expect(dialog).toBeHidden();
  }

  await page
    .getByRole('button', {name: /^Add/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Transfer/}).click();
  await dialog.getByLabel('Amount', {exact: true}).fill('2,000');
  await dialog.getByLabel('From').selectOption({label: 'Joint savings'});
  await dialog.getByLabel('To').selectOption({label: 'Cash in hand'});
  await dialog.getByLabel('Note').fill('Pocket money');
  await dialog.getByRole('switch', {name: 'Repeats'}).check();
  await expect(
    dialog.getByText(/^Every month on the \d+(st|nd|rd|th)/)
  ).toBeVisible();
  await dialog.getByRole('button', {name: 'Save transfer'}).click();
  await expect(dialog).toBeHidden();

  await page.goto('/');
  await expect(
    page.locator('.log-row', {hasText: 'Pocket money'}).first()
  ).toContainText('repeating');
  await page.goto('/settings');
  await page.locator('.kv', {hasText: 'Repeating'}).getByRole('link').click();
  const row = page.locator('a.item', {hasText: 'Pocket money'});
  await expect(row).toContainText('Every month');
  await expect(row).toContainText('Next ');
  await row.click();
  await expect(page.getByRole('heading', {name: 'Pocket money'})).toBeVisible();
  await expect(page.getByText('Coming up')).toBeVisible();
  await page.getByRole('button', {name: 'Stop'}).click();
  await dialog.getByRole('button', {name: 'Stop'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/^Stopped from/)).toBeVisible();
  await page.goto('/repeating');
  await expect(page.locator('a.item', {hasText: 'Pocket money'})).toContainText(
    'Stopped'
  );
});

test('reminders: the time and a kind turned off in Settings, kept after a reload', async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `remind-${browserName}-${Date.now() % 1e7}`);
  await page.goto('/settings');
  const time = page.getByLabel('Reminder time');
  await expect(time).toHaveValue('09:00');
  await time.fill('07:30');
  await time.dispatchEvent('change');
  const before = page.getByRole('switch', {name: 'The day before'});
  await expect(before).toBeChecked();
  // At this step, the app can be busy with the save of the time. This change
  // waits until that save is done.
  await before.uncheck();
  await expect(before).not.toBeChecked();
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false', {
    timeout: 30_000,
  }); // The app saved the two changes.
  await page.reload();
  await expect(page.getByLabel('Reminder time')).toHaveValue('07:30', {
    timeout: 30_000,
  });
  await expect(
    page.getByRole('switch', {name: 'The day before'})
  ).not.toBeChecked();
  await expect(
    page.getByRole('switch', {name: 'Waiting for you'})
  ).toBeChecked();
});

test("a card's dates: set on the card, its statement and due date on its page and in Books, the minimum typed, then paid", async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `card-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByLabel('Name').fill('Joint savings');
  await dialog.getByLabel('Balance on the day you start').fill('1,20,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();

  // The card opened 5 days before today. Its statement was yesterday, and it is
  // due in 10 days (1a). Thus, the payment of today comes after the statement.
  await page
    .getByRole('button', {name: /^Add/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Account/}).click();
  await dialog.getByText('Credit card').click();
  await dialog.getByLabel('Name').fill('Credit card');
  await dialog.getByLabel('Owed on that day').fill('12,400');
  await dialog
    .getByLabel('That day', {exact: true})
    .fill(daysAhead(-5).toISOString().slice(0, 10));
  await dialog.getByLabel('Statement day').selectOption(String(inDays(-1)));
  await dialog.getByLabel('Due day').selectOption(String(inDays(10)));
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  const row = page.locator('.entry', {hasText: 'Credit card'});
  await expect(row).toContainText('Due ');

  await row.click();
  const due = page.locator('.card-due');
  await expect(due).toContainText('₹12,400.00');
  await expect(due).toContainText('in 10 days');
  await page.getByRole('button', {name: 'Add the minimum due'}).click();
  await dialog.getByLabel('Minimum due').fill('1,200');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await expect(dialog).toBeHidden();
  await expect(due).toContainText('₹1,200.00');

  // Pay it. The amount shows the amount that is left (6a).
  await page.getByRole('button', {name: 'Pay it'}).click();
  await expect(dialog.getByLabel('Amount', {exact: true})).toHaveValue(
    /12,400/
  );
  await dialog.getByRole('button', {name: 'Save transfer'}).click();
  await expect(dialog).toBeHidden();
  await expect(due).toContainText('Paid');
  await expect(page.getByRole('button', {name: 'Pay it'})).toHaveCount(0);
  await page.goto('/books');
  await expect(
    page.locator('.entry', {hasText: 'Credit card'})
  ).not.toContainText('Due ');
});

test("cancelling an invite: it leaves Members' open invites, and its link stops working", async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/signup');
  await signUp(page, `canceller-${browserName}-${Date.now() % 1e7}`);
  await household(page, 'Home');
  await page.keyboard.press('5'); // Members
  await page.keyboard.press('i'); // Invite someone
  await page.getByRole('button', {name: 'Make invite link'}).click();
  const link = await page.locator('dialog input[readonly]').inputValue();
  await page.getByRole('button', {name: 'Done'}).click();
  await expect(page.getByText('Joins as Spender')).toBeVisible();
  await page.getByRole('button', {name: 'Cancel', exact: true}).click();
  await expect(page.getByText('Open invites')).toHaveCount(0);
  await page.goto(link);
  await expect(
    page.getByRole('heading', {name: 'You cannot use this invite any more'})
  ).toBeVisible();
});

test("a change that didn't count: made offline, refused once the role changed, reviewed and dismissed; the reconcile page then says the role can't", async ({
  profile,
  browserName,
}) => {
  const earner = await (await profile()).newPage();
  await earner.goto('/signup');
  await signUp(earner, `demoter-${browserName}-${Date.now() % 1e7}`);
  await household(earner, 'Home');
  await earner.keyboard.press('5');
  await earner.keyboard.press('i');
  await earner.locator('dialog label.choice', {hasText: 'Earner'}).click();
  await earner.getByRole('button', {name: 'Make invite link'}).click();
  const link = await earner.locator('dialog input[readonly]').inputValue();
  await earner.getByRole('button', {name: 'Done'}).click();

  const joinerContext = await profile();
  const joiner = await joinerContext.newPage();
  await joiner.goto(link);
  await joiner.getByRole('link', {name: 'Create an account'}).click();
  await signUp(joiner, `demoted-${browserName}-${Date.now() % 1e7}`);
  await joiner.getByRole('button', {name: 'Ask to join'}).click();
  await expect(
    joiner.getByRole('heading', {name: 'Waiting for approval'})
  ).toBeVisible();
  await earner.reload(); // The device of the earner lets the joiner in.
  await expect(earner.locator('.item a.what')).toHaveCount(1, {
    timeout: 30_000,
  }); // The new member shows in the list of members.

  await joiner.goto('/');
  await joiner.locator('.wsbtn').locator('visible=true').click();
  await joiner.locator('dialog .ws', {hasText: 'Home'}).click();
  await joinerContext.setOffline(true);
  await joiner
    .locator('.side a, .tabs a')
    .filter({hasText: /^(Settings|More)$/})
    .locator('visible=true')
    .click();
  await joiner.locator('.kv').getByRole('button', {name: 'Home'}).click();
  await joiner.locator('dialog').getByLabel('Name').fill('Renamed offline');
  await joiner.getByRole('button', {name: 'Save'}).click();

  // Open the page of the joiner.
  await earner.locator('.item a.what').first().click();
  await earner.locator('label.choice', {hasText: 'Viewer'}).click();
  // The app asks for the password only if the last password check is too old.
  const asked = earner.locator('dialog[open] input[name=password]');
  if (
    await asked.waitFor({timeout: 3000}).then(
      () => true,
      () => false
    )
  ) {
    await asked.fill(PASSWORD);
    await earner.getByRole('button', {name: 'Confirm'}).click();
  }
  await expect(earner.locator('.lede')).toContainText('Viewer');

  await joinerContext.setOffline(false);
  await joiner.reload();
  await expect(
    joiner.getByText('One of your changes was not allowed any more.')
  ).toBeVisible({timeout: 30_000});
  await joiner.getByRole('link', {name: 'Review'}).click();
  await expect(joiner.locator('.item')).toContainText(
    'An edit to the name in Home'
  );
  await expect(joiner.locator('.item')).toContainText(
    'Your role no longer allows this'
  );
  await joiner.getByRole('button', {name: 'Dismiss', exact: true}).click();
  await expect(
    joiner.getByRole('heading', {name: 'Nothing to review'})
  ).toBeVisible();

  // Open the page by its URL. The app tells a viewer about the role, for all
  // accounts.
  await joiner.goto(`/books/${'0'.repeat(32)}/reconcile`);
  await expect(
    joiner.getByText('Your role cannot reconcile accounts.')
  ).toBeVisible({timeout: 30_000});
});

test('passkeys: add one, sign in with it, and that device stays locked until another approves it by code', async ({
  profile,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    "the virtual authenticator needs Chromium's DevTools protocol"
  );
  const laptopContext = await profile();
  const laptop = await laptopContext.newPage();
  const cdp = await laptopContext.newCDPSession(laptop);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const username = `passkey-${Date.now() % 1e7}`;
  await laptop.goto('/signup');
  await signUp(laptop, username);
  await laptop
    .locator('.side a, .tabs a')
    .filter({hasText: /^(Settings|More)$/})
    .locator('visible=true')
    .click();
  await laptop.getByRole('button', {name: 'Add a passkey'}).click();
  await expect(laptop.locator('.kv', {hasText: 'Added'})).toBeVisible();

  // Another device signs in with the password.
  const phone = await (await profile()).newPage();
  await phone.goto('/signin');
  await phone.getByLabel('Username').fill(username);
  await phone.locator('input[name=password]').fill(PASSWORD);
  await phone.getByRole('button', {name: 'Sign in', exact: true}).click();
  await expect(phone.locator('.shell')).toBeVisible();

  await laptop.getByRole('button', {name: /^Sign out of this/}).click();
  await laptop.getByRole('link', {name: 'Sign in'}).click();
  await laptop.getByRole('button', {name: 'Sign in with a passkey'}).click();
  await expect(
    laptop.getByRole('heading', {name: /^Unlock this/})
  ).toBeVisible(); // A passkey signs in, but it does not unlock this device.
  await expect(laptop.locator('.qr svg')).toBeVisible();
  const code = (await laptop.locator('.pair .code b').allInnerTexts()).join(
    ' '
  );

  await phone
    .locator('.side a, .tabs a')
    .filter({hasText: /^(Settings|More)$/})
    .locator('visible=true')
    .click();
  await phone.locator(".kv a[href='/settings/devices']").click();
  await expect(phone.getByText('Waiting for approval')).toBeVisible();
  await phone.getByRole('button', {name: 'Approve a new device'}).click();
  await phone.locator('dialog .code-in').fill(code);
  await expect(phone.locator('dialog .matched')).toContainText('is waiting');
  await phone
    .locator('dialog')
    .getByRole('button', {name: /^Approve/})
    .click();
  await expect(phone.getByRole('heading', {name: /^Approved: /})).toBeVisible();
  // The laptop unlocks without help.
  await expect(laptop.locator('.shell')).toBeVisible({timeout: 30_000});
});

test('the app lock: a PIN chosen twice, asked for on opening, a wrong one says how many tries are left, changing it asks for the password, and locking closes an open sheet', async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/signup');
  await signUp(page, `locked-${browserName}-${Date.now() % 1e7}`);
  await page.goto('/settings/lock');
  await page.getByRole('button', {name: 'Set an app lock'}).click();
  // The reload ended the last password check.
  await page.locator('dialog input[name=password]').fill(PASSWORD);
  await page.getByRole('button', {name: 'Confirm'}).click();
  await expect(page.getByRole('heading', {name: 'Choose a PIN'})).toBeVisible();
  await pin(page, '246810');
  await expect(
    page.getByRole('heading', {name: 'Type it again'})
  ).toBeVisible();
  await pin(page, '246810');
  await expect(page.getByText('Unlock with')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', {name: 'Locked'})).toBeVisible();
  await expect(page.locator('.shell')).toHaveCount(0);
  await pin(page, '111111');
  await expect(page.getByRole('alert')).toHaveText(
    'Wrong PIN. 4 tries left, then your password.'
  );
  await pin(page, '246810');
  await expect(page.locator('.shell')).toBeVisible();

  await page.getByRole('button', {name: 'Change'}).click();
  // A change of the PIN also asks for the password.
  await expect(page.locator('dialog input[name=password]')).toBeVisible();
  await page.evaluate(() => {
    // Go away for more time than the lock waits, while that sheet is open.
    for (const away of [true, false]) {
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => away,
      });
      document.dispatchEvent(new Event('visibilitychange'));
      if (away) {
        const now = Date.now();
        Date.now = () => now + 60 * 60000;
      }
    }
  });
  await expect(page.getByRole('heading', {name: 'Locked'})).toBeVisible();
  // Nothing stays open on top of the lock.
  await expect(page.locator('dialog')).toBeHidden();
  await pin(page, '246810');
  await expect(page.locator('.shell')).toBeVisible();
});

test('offline: once the app has loaded, it opens with no connection', async ({
  profile,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    "the service worker under Playwright's offline mode is checked in Chromium"
  );
  const context = await profile();
  const page = await context.newPage();
  await page.goto('/signup');
  await signUp(page, `offline-open-${Date.now() % 1e7}`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); // After this, the service worker supplies the app.
  await expect(page.locator('.shell')).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.shell')).toBeVisible();
  await expect(page.getByText('Offline. What you see is saved')).toBeVisible();
});

test("notifications: turned on in Settings, the device registers with the server, still on when reopened; turned off, it doesn't", async ({
  profile,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    "standing in for the browser's push service is checked in Chromium"
  );
  const context = await profile();
  await context.addInitScript(() => {
    // Headless browsers have no notification prompt and no push service.
    // Thus, put a replacement for each in the page. Keep the replacements
    // across reloads, as a browser keeps them. The server still checks the
    // subscription. Answers are slow. Thus, when the app opens on Settings, it
    // asks two times at the same time (it registers again, and the switch
    // asks).
    Object.defineProperty(Notification, 'permission', {
      get: () => localStorage.getItem('stub-permission') ?? 'default',
    });
    Notification.requestPermission = async () => (
      localStorage.setItem('stub-permission', 'granted'),
      'granted'
    );
    const keys = {p256dh: 'BPk', auth: 'xyz'};
    const sub = {
      endpoint: 'https://push.example.test/tallybound',
      /**
       * Give the subscription as JSON.
       *
       * @returns The endpoint and the keys.
       */
      toJSON: () => ({endpoint: 'https://push.example.test/tallybound', keys}),
      /**
       * Remove the subscription from this browser.
       *
       * @returns True.
       */
      unsubscribe: async () => (localStorage.removeItem('stub-sub'), true),
    };
    // defineProperty accepts the replacement as it is. The replacement is not a
    // `PushSubscription`.
    Object.defineProperty(PushManager.prototype, 'subscribe', {
      value: async () => (localStorage.setItem('stub-sub', '1'), sub),
    });
    Object.defineProperty(PushManager.prototype, 'getSubscription', {
      value: () =>
        new Promise(r =>
          setTimeout(
            () => r(localStorage.getItem('stub-sub') ? sub : null),
            300
          )
        ),
    });
  });
  const page = await context.newPage();
  await page.goto('/signup');
  await signUp(page, `notified-${Date.now() % 1e7}`);
  await page
    .locator('.side a, .tabs a')
    .filter({hasText: /^(Settings|More)$/})
    .locator('visible=true')
    .click();
  const row = page.locator('.kv', {hasText: 'Notifications'});
  await row.getByRole('button', {name: 'Start'}).click();
  // The app shows this only after the server accepted the subscription.
  await expect(row).toContainText('On');
  await page.reload();
  await expect(row.getByRole('button', {name: 'Stop'})).toBeVisible();
  await row.getByRole('button', {name: 'Stop'}).click();
  await expect(row.getByRole('button', {name: 'Start'})).toBeVisible();
});

test('accounts: the first asks for the main currency; Books groups and totals them; closing only at zero; deleting', async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `books-${browserName}-${Date.now() % 1e7}`);
  await page.goto('/books');
  const dialog = page.locator('dialog');
  await page.getByRole('button', {name: 'Add an account'}).click();

  await expect(
    dialog.getByRole('heading', {name: /main currency$/})
  ).toBeVisible();
  await expect(dialog).toContainText("Picked from this browser's region.");
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();

  await expect(
    dialog.getByRole('heading', {name: 'Add an account'})
  ).toBeVisible();
  await dialog.getByLabel('Name').fill('Joint savings');
  await dialog.getByLabel('Balance on the day you start').fill('1,20,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole('heading', {name: 'Indian rupees'})
  ).toBeVisible();
  await expect(page.locator('.totals')).toContainText('₹1,20,000.00');

  await page
    .getByRole('button', {name: /^Add/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Account/}).click();
  await dialog.getByText('Credit card').click();
  await dialog.getByLabel('Name').fill('Home card');
  await dialog.getByLabel('Owed on that day').fill('12,400');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', {name: 'Owed'})).toBeVisible();
  await expect(page.locator('.totals')).toContainText('₹12,400.00');

  await page.getByRole('link', {name: /Joint savings/}).click();
  await expect(page.locator('.big-amt')).toHaveText('₹1,20,000.00');
  await page.getByRole('button', {name: 'Close account'}).click();
  await expect(dialog).toContainText('You can close only an account at ₹0.00');
  await expect(
    dialog.getByRole('button', {name: 'Close account'})
  ).toBeDisabled();
  await dialog.getByRole('button', {name: 'Keep it open'}).click();

  await page.getByRole('button', {name: 'Edit account'}).click();
  await dialog.getByLabel('Balance on the day you start').fill('0');
  await dialog.getByRole('button', {name: 'Save changes'}).click();
  await expect(page.locator('.big-amt')).toHaveText('₹0.00');
  await page.getByRole('button', {name: 'Close account'}).click();
  await dialog.getByRole('button', {name: 'Close account'}).click();
  await expect(page.locator('.lede')).toContainText('Closed');
  await page.getByRole('button', {name: 'Reopen account'}).click();
  await expect(page.locator('.lede')).not.toContainText('Closed');

  await page.getByRole('button', {name: 'Delete account'}).click();
  await dialog.getByRole('button', {name: 'Delete account'}).click();
  await expect(page).toHaveURL(/\/books$/);
  await expect(page.getByRole('link', {name: /Joint savings/})).toHaveCount(0);
  await expect(page.getByRole('link', {name: /Home card/})).toBeVisible();
});

test("entries: a transfer and income from Add; the Log finds them by search and filter; an account's page lists them", async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `entries-${browserName}-${Date.now() % 1e7}`);
  await page.goto('/books');
  const dialog = page.locator('dialog');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  for (const [name, balance] of [
    ['Joint savings', '1,20,000'],
    ['Cash in hand', '0'],
  ]) {
    if (name !== 'Joint savings') {
      await page
        .getByRole('button', {name: /^Add/})
        .locator('visible=true')
        .click();
      await dialog.getByRole('button', {name: /^Account/}).click();
    }
    await dialog
      .getByText(name === 'Cash in hand' ? 'Cash' : 'Savings', {exact: true})
      .click();
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByLabel('Balance on the day you start').fill(balance);
    await dialog.getByRole('button', {name: 'Add account'}).click();
    await expect(dialog).toBeHidden();
  }

  await page
    .getByRole('button', {name: /^Add/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Transfer/}).click();
  await dialog.getByLabel('Amount').fill('1,500');
  await dialog.getByLabel('From').selectOption({label: 'Joint savings'});
  await dialog.getByLabel('To').selectOption({label: 'Cash in hand'});
  await dialog.getByLabel('Note').fill('For the week');
  await dialog.getByRole('button', {name: 'Save transfer'}).click();
  await expect(dialog).toBeHidden();

  await page
    .getByRole('button', {name: /^Add/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Income/}).click();
  await dialog.getByLabel('Amount').fill('312');
  await dialog.getByText('Interest', {exact: true}).click();
  await dialog.getByRole('button', {name: 'Save income'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.totals')).toContainText('₹1,20,312.00');

  await page.goto('/');
  await expect(page.locator('.log-row').first()).toContainText('Interest');
  await expect(
    page.locator('.log-row', {hasText: 'To Cash in hand'})
  ).toContainText('₹1,500.00');
  await page.getByLabel('Search the Log').fill('week');
  await expect(page.getByRole('status')).toHaveText('1 found');
  await expect(page.locator('.log-row')).toHaveCount(1);
  await page.getByLabel('Search the Log').fill('');
  await page.getByLabel('Kind').selectOption({label: 'Income'});
  await expect(page.locator('.log-row')).toHaveCount(1);
  await expect(page.locator('.log-row')).toContainText('+₹312.00');

  await page.goto('/books');
  await page.getByRole('link', {name: /Cash in hand/}).click();
  await expect(page.locator('.big-amt')).toHaveText('₹1,500.00');
  await expect(
    page.locator('.entry', {hasText: 'From Joint savings'})
  ).toContainText('+₹1,500.00');
  await page.locator('.entry', {hasText: 'From Joint savings'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'Edit transfer'})
  ).toBeVisible();
  await dialog.getByRole('button', {name: 'Delete transfer'}).click();
  await dialog.getByRole('button', {name: 'Delete transfer'}).click();
  await expect(page.locator('.big-amt')).toHaveText('₹0.00');
});

test("budget heads: the month's day, then a head in a new group with its month's money; a move in, a spend and a refund; Books' sum; the Log's filter; a target's question holds an earner until answered, offline", async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `budget-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByText('Savings', {exact: true}).click();
  await dialog.getByLabel('Name').fill('Salary account');
  await dialog.getByLabel('Balance on the day you start').fill('50,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();

  await page.goto('/budget');
  await expect(
    page.getByRole('heading', {name: 'No budget heads yet'})
  ).toBeVisible();
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'When does your month start?'})
  ).toBeVisible();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'Start your month on the 1st?'})
  ).toBeVisible();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'Add a budget head'})
  ).toBeVisible();
  await dialog.getByLabel('Name').fill('Groceries');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Food');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await expect(dialog.getByRole('button', {name: /^Group/})).toContainText(
    'Food'
  );
  await dialog.getByLabel('A month').fill('8,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Groceries'})).toBeVisible();
  await expect(
    page.getByText('It has no entries, so you can change or delete it.')
  ).toBeVisible();
  await expect(page.locator('.kv', {hasText: /^Given for /})).toContainText(
    '₹8,000.00'
  ); // The budget head gets the money for its month immediately.

  /**
   * Open Add in Budget, and choose a kind of entry.
   *
   * @param kind - The name of the kind, as a pattern.
   */
  const add = async (kind: RegExp) => {
    await page.goto('/budget');
    await page
      .getByRole('button', {name: /^Add spend/})
      .locator('visible=true')
      .click();
    await dialog.getByRole('button', {name: kind}).click();
  };
  await add(/^Move between budget heads/);
  await expect(dialog.getByLabel('From')).toHaveValue('');
  await dialog.getByLabel('Amount').fill('8,000');
  await dialog.getByRole('button', {name: 'Move money'}).click();
  await expect(dialog).toBeHidden();
  await add(/^Spend/);
  await dialog.getByLabel('Amount').fill('1,200');
  await dialog.getByText('Groceries', {exact: true}).click();
  await dialog.getByLabel('Note').fill('Vegetables');
  await dialog.getByRole('button', {name: 'Save spend'}).click();
  await expect(dialog).toBeHidden();
  await add(/^Refund/);
  await dialog.getByLabel('Amount').fill('200');
  await dialog.getByRole('button', {name: 'Save refund'}).click();
  await expect(dialog).toBeHidden();

  await page.goto('/budget');
  await expect(page.locator('.bhead', {hasText: 'Groceries'})).toContainText(
    '₹15,000.00'
  );
  await page.locator('.bhead', {hasText: 'Groceries'}).click();
  // These are the entries under this month.
  await expect(page.locator('.entry')).toHaveCount(3);
  await expect(page.getByRole('button', {name: 'Change group'})).toBeVisible();

  await page.goto('/books');
  await expect(page.locator('.notice')).toContainText(
    '1 account to reconcile.'
  );
  const sum = page.locator('.sum .eq');
  await expect(sum).toContainText('Budget heads₹15,000.00');
  await expect(sum).toContainText('Not yet given to a budget head₹34,000.00');
  await expect(sum).toContainText('In your accounts₹49,000.00');

  await page.goto('/');
  await page.getByLabel('Budget head').selectOption({label: 'Groceries'});
  // The rows are the budget head, the move, the spend and the refund.
  await expect(page.locator('.log-row')).toHaveCount(4);
  await page.getByLabel('Kind').selectOption({label: 'Spends'});
  await expect(page.locator('.log-row')).toHaveCount(1);
  await expect(page.locator('.log-row')).toContainText('Vegetables');

  // History and restore (step 4, part 1). The sheet of a spend has a link to
  // its history. After you delete the spend, its row in the Log opens the
  // history with Restore.
  await page.locator('.log-row', {hasText: 'Vegetables'}).click();
  await dialog.getByRole('button', {name: 'History'}).click();
  await expect(page.getByRole('heading', {name: 'History'})).toBeVisible();
  await expect(page.locator('.log-row', {hasText: 'Added'})).toContainText(
    '₹1,200.00 from Salary account, for Groceries'
  );
  await page.goto('/');
  await page.locator('.log-row', {hasText: 'Vegetables'}).click();
  await dialog.getByRole('button', {name: 'Delete spend'}).click();
  await dialog.getByRole('button', {name: 'Delete spend'}).click();
  await expect(dialog).toBeHidden();
  await page.locator('.log-row', {hasText: 'Spend, deleted by you'}).click();
  await expect(page.getByText('This spend is deleted.')).toBeVisible();
  await expect(
    page.getByText(
      /^A restore adds ₹1,200.00 from Salary account, for Groceries, dated /
    )
  ).toBeVisible();
  await page.getByRole('button', {name: 'Restore'}).click();
  await expect(page.locator('.log-row', {hasText: 'Restored'})).toHaveCount(1);
  await expect(page.getByRole('button', {name: 'Restore'})).toHaveCount(0);
  await page.goto('/');
  await expect(
    page.locator('.log-row', {hasText: 'Spend, restored by you'})
  ).toHaveCount(1);
  await page.goto('/budget');
  await expect(page.locator('.bhead', {hasText: 'Groceries'})).toContainText(
    '₹15,000.00'
  ); // The spend counts again.

  // Offline, a spend shows immediately on all screens, with a mark. After the
  // app sends the spend, Groceries goes over its budget.
  /**
   * Click a tab of the app, on the side or at the bottom.
   *
   * @param name - The first word or words of the name of the tab.
   * @returns A promise for the click.
   */
  const tab = (name: string) =>
    page
      .locator('.side a, .tabs a')
      .filter({hasText: new RegExp(`^${name}\\b`)})
      .locator('visible=true')
      .click();
  await context.setOffline(true);
  await tab('Budget');
  await page
    .getByRole('button', {name: /^Add spend/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Spend/}).click();
  await dialog.getByLabel('Amount').fill('16,000');
  await dialog.getByRole('button', {name: 'Save spend'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.bhead', {hasText: 'Groceries'})).toContainText(
    '−₹1,000.00'
  );
  await tab('Log');
  await expect(
    page.locator('.log-row', {hasText: 'Not sent yet'})
  ).toContainText('₹16,000.00');
  await context.setOffline(false);
  await page.reload();
  await expect(
    page.locator('.log-row', {hasText: 'Went over by ₹1,000.00'})
  ).toHaveCount(1, {timeout: 30_000});
  await expect(page.locator('.log-row', {hasText: 'Not sent yet'})).toHaveCount(
    0
  );

  // When a budget head reaches its target by its month, the app asks an earner
  // first, on all screens. Only the switcher stays. The answer works offline.
  const d = new Date();
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByLabel('Name').fill('Holiday');
  await dialog.getByText('Target', {exact: true}).click();
  await dialog.getByLabel('Save', {exact: true}).fill('1,000');
  await dialog
    .getByLabel('By', {exact: true})
    .fill(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  await dialog.getByText('What it holds', {exact: true}).click();
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Holiday'})).toBeVisible();
  const next = new Date(d.getFullYear(), d.getMonth() + 1, 10, 12);
  // Set the clock of the page to the 10th of the next month.
  await page.clock.setFixedTime(next);
  await page.goto('/books');
  await expect(
    page.getByRole('heading', {name: 'Holiday got to ₹1,000.00'})
  ).toBeVisible();
  await expect(page.locator('.tabs')).toHaveCount(0);
  await expect(page.locator('.wsbtn').locator('visible=true')).toHaveCount(1);
  await context.setOffline(true);
  await page.getByRole('button', {name: /^Stop for good/}).click();
  await expect(
    page.getByRole('heading', {name: /^Holiday got to/})
  ).toHaveCount(0);
  // The tabs come back, but a laptop hides them.
  await expect(page.locator('.tabs')).toHaveCount(1);
  await context.setOffline(false);
  // The answer goes into the draft of the next month (18b). It counts when the
  // draft becomes live (1b, round 2). The app does not ask again.
  await page.goto('/budget/drafts');
  await expect(
    page.locator('.item', {hasText: 'Holiday reached its target'})
  ).toContainText('1 change');
  await expect(
    page.getByRole('heading', {name: /^Holiday got to/})
  ).toHaveCount(0);

  // The next month: its name and its day. The new money of Groceries first
  // pays back the ₹1,000.00 of the last month.
  await page.goto('/budget');
  await expect(page.locator('h1.title')).toContainText(
    next.toLocaleDateString('en-GB', {month: 'long'})
  );
  await expect(page.locator('.sum-line').first()).toContainText(
    `Day 10 of ${new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()}`
  );
  await expect(page.locator('.bhead', {hasText: 'Groceries'})).toContainText(
    '₹7,000.00'
  );
  await page.locator('.bhead', {hasText: 'Groceries'}).click();
  await expect(
    page.locator('.kv', {hasText: /^Carried over from /})
  ).toContainText('−₹1,000.00');
});

test("drafts: Plan next month, change a budget head with a note, compare, make it live; the Budget and the head's page say from when", async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `drafts-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByText('Savings', {exact: true}).click();
  await dialog.getByLabel('Name').fill('Salary account');
  await dialog.getByLabel('Balance on the day you start').fill('50,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByLabel('Name').fill('Groceries');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Food');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('12,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Groceries'})).toBeVisible();

  const next = new Date();
  next.setDate(1);
  next.setMonth(next.getMonth() + 1);
  const month = next.toLocaleDateString('en-GB', {month: 'long'});
  await page.goto('/budget');
  await page.getByRole('button', {name: /^Plan /}).click();
  await expect(
    dialog.getByRole('heading', {name: `Plan ${month}`})
  ).toBeVisible();
  await dialog.getByLabel('Reason').fill('Salary hike');
  await dialog.getByRole('button', {name: 'Start the draft'}).click();
  await expect(page.getByRole('heading', {name: 'Salary hike'})).toBeVisible();
  await expect(
    page.locator('.draft-row', {hasText: 'Groceries'})
  ).toContainText('₹12,000.00 a month');

  await page.locator('.draft-row', {hasText: 'Groceries'}).click();
  await dialog.getByLabel('Amount').fill('14,000');
  await dialog.getByLabel('Note').fill('Vegetables cost more');
  await dialog.getByRole('button', {name: 'Done'}).click();
  await expect(dialog).toBeHidden();
  const row = page.locator('.draft-row', {hasText: 'Groceries'});
  await expect(row.locator('.was')).toHaveText('₹12,000.00 a month');
  await expect(row).toContainText('₹14,000.00 a month');
  await expect(row).toContainText('Vegetables cost more');
  await expect(page.locator('.draft-check')).toContainText('₹14,000.00');

  await page.getByRole('link', {name: 'Compare'}).click();
  await expect(
    page.getByRole('heading', {name: 'Salary hike, compared with live'})
  ).toBeVisible();
  await expect(
    page
      .locator('.ph-b .kv, .lap-b tr', {hasText: 'Groceries'})
      .locator('visible=true')
  ).toContainText('+₹2,000.00');
  await page.getByRole('link', {name: 'Salary hike'}).click();

  await page.getByRole('button', {name: 'Make live'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'Make Salary hike live?'})
  ).toBeVisible();
  await dialog.getByRole('button', {name: 'Make live'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.lede')).toContainText('Made live');

  await page.goto('/budget');
  await expect(
    page.locator('.notice', {hasText: `From ${month}`})
  ).toContainText('Salary hike, 1 change.');
  await expect(page.locator('.bhead', {hasText: 'Groceries'})).toContainText(
    '₹12,000.00'
  ); // This month keeps its amount.
  await page.locator('.bhead', {hasText: 'Groceries'}).click();
  await expect(
    page.locator('.notice', {hasText: `From ${month}`})
  ).toContainText('₹14,000.00 a month. Salary hike: Vegetables cost more.');
});

test("merging in a draft: Vegetables into Groceries from next month, made live; both heads' pages say so", async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `merge-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByText('Savings', {exact: true}).click();
  await dialog.getByLabel('Name').fill('Salary account');
  await dialog.getByLabel('Balance on the day you start').fill('50,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByLabel('Name').fill('Groceries');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Food');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('12,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Groceries'})).toBeVisible();
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByLabel('Name').fill('Vegetables');
  await dialog.getByLabel('A month').fill('3,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Vegetables'})).toBeVisible();

  const next = new Date();
  next.setDate(1);
  next.setMonth(next.getMonth() + 1);
  const month = next.toLocaleDateString('en-GB', {month: 'long'});
  await page.goto('/budget');
  await page.getByRole('button', {name: /^Plan /}).click();
  await dialog.getByLabel('Reason').fill('Tidy up');
  await dialog.getByRole('button', {name: 'Start the draft'}).click();
  await expect(page.getByRole('heading', {name: 'Tidy up'})).toBeVisible();
  await page.locator('.draft-row', {hasText: 'Vegetables'}).click();
  await dialog.getByRole('button', {name: /^Merge into/}).click();
  await expect(
    dialog.getByRole('heading', {name: 'Merge Vegetables'})
  ).toBeVisible();
  await dialog.getByLabel('Into').selectOption({label: 'Groceries'});
  await dialog.getByRole('button', {name: 'Add to draft'}).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.locator('.draft-row', {hasText: 'Vegetables'})
  ).toContainText('Merges into Groceries');
  await page.getByRole('button', {name: 'Make live'}).click();
  await dialog.getByRole('button', {name: 'Make live'}).click();
  await expect(dialog).toBeHidden();

  await page.goto('/budget');
  await page.locator('.bhead', {hasText: 'Vegetables'}).click();
  await expect(
    page.locator('.notice', {hasText: 'Merges into Groceries'})
  ).toContainText(`from ${month}`);
  await page.goto('/budget');
  await page.locator('.bhead', {hasText: 'Groceries'}).click();
  await expect(
    page.locator('.small-note', {hasText: 'Vegetables goes into it'})
  ).toContainText(`from ${month}`);
});

test('what-if: a scenario with a group by % and the rest to an account, made a draft; the next 12 months from it', async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `whatif-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByText('Savings', {exact: true}).click();
  await dialog.getByLabel('Name').fill('Salary account');
  await dialog.getByLabel('Balance on the day you start').fill('50,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByLabel('Name').fill('Groceries');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Food');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('12,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Groceries'})).toBeVisible();
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByLabel('Name').fill('Vegetables');
  await dialog.getByLabel('A month').fill('3,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Vegetables'})).toBeVisible();

  await page.goto('/budget');
  await page.getByRole('button', {name: 'More'}).click();
  await dialog.getByRole('button', {name: /^The next 12 months/}).click();
  await expect(
    page.getByRole('heading', {name: 'The next 12 months'})
  ).toBeVisible();
  await page.goto('/budget/drafts');
  await page.getByRole('link', {name: 'What-if'}).click();
  await page.getByRole('button', {name: 'Add a scenario'}).click();
  await expect(dialog.getByRole('heading', {name: 'Scenario 1'})).toBeVisible();
  await dialog.getByLabel('Income, a month').fill('20,000');
  await dialog.getByLabel('As').first().selectOption('part');
  await dialog.getByLabel('%', {exact: true}).fill('30');
  await dialog.getByRole('button', {name: 'Add a place'}).click();
  await dialog
    .getByLabel('Place')
    .nth(1)
    .selectOption({label: 'Salary account'});
  await dialog.getByLabel('As').nth(1).selectOption('rest');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('table')).toContainText('30%: ₹6,000.00');
  await expect(page.locator('table')).toContainText('The rest: ₹14,000.00');

  await page
    .getByRole('button', {name: 'Make a draft from Scenario 1'})
    .click();
  await expect(page.getByRole('heading', {name: 'Scenario 1'})).toBeVisible();
  await expect(
    page.locator('.notice', {hasText: 'Not carried: Salary account'})
  ).toBeVisible();
  await expect(
    page.locator('.draft-row', {hasText: 'Groceries'})
  ).toContainText('₹4,800.00 a month');
  await expect(
    page.locator('.draft-row', {hasText: 'Vegetables'})
  ).toContainText('₹1,200.00 a month');
  await page.getByRole('link', {name: 'The next 12 months'}).click();
  await expect(
    page.getByRole('heading', {name: 'Scenario 1: the next 12 months'})
  ).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(12);
});

test("the month's day: changed from the Budget's More to the last working day; next month started early, then undone", async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `monthday-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByText('Savings', {exact: true}).click();
  await dialog.getByLabel('Name').fill('Salary account');
  await dialog.getByLabel('Balance on the day you start').fill('50,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByLabel('Name').fill('Groceries');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Food');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('12,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Groceries'})).toBeVisible();

  // Set the clock of the page to the 27th of the next month. The month after
  // that starts on the 1st, a maximum of 5 days later.
  const d = new Date();
  await page.clock.setFixedTime(
    new Date(d.getFullYear(), d.getMonth() + 1, 27, 12)
  );
  /**
   * Get the name of a month, some months after this month.
   *
   * @param n - The number of months after this month.
   * @returns The name of the month, in English.
   */
  const word = (n: number) =>
    new Date(d.getFullYear(), d.getMonth() + n, 1).toLocaleDateString('en-GB', {
      month: 'long',
    });
  await page.goto('/budget');
  await page.getByRole('button', {name: 'More'}).click();
  await dialog.getByRole('button', {name: /^Month's day/}).click();
  await dialog.getByText('The last working day', {exact: true}).click();
  await dialog.getByLabel('From').selectOption({label: word(3)});
  await expect(dialog.locator('.help').first()).toContainText(
    `${word(2)} runs short`
  );
  await dialog.getByRole('button', {name: 'Save'}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/');
  await expect(
    page.getByText(
      `Changed the month's day to the last working day, from ${word(3)}, by you`
    )
  ).toBeVisible();

  await page.goto('/budget');
  await expect(page.locator('h1')).toContainText(word(1));
  await page.getByRole('button', {name: 'More'}).click();
  await dialog
    .getByRole('button', {name: new RegExp(`^Start ${word(2)} early`)})
    .click();
  await dialog.getByRole('button', {name: `Start ${word(2)}`}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('h1')).toContainText(word(2));
  await page.getByRole('button', {name: 'More'}).click();
  await dialog
    .getByRole('button', {name: new RegExp(`^Undo starting ${word(2)} early`)})
    .click();
  await dialog.getByRole('button', {name: 'Undo'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('h1')).toContainText(word(1));
});

test("income: set once from Budget, the check counting a head in dollars at its rupees, what came in, and last month's leftover put in an account", async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `income-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByText('Savings', {exact: true}).click();
  await dialog.getByLabel('Name').fill('Salary account');
  await dialog.getByLabel('Balance on the day you start').fill('0');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();

  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'Start your month on the 1st?'})
  ).toBeVisible();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByLabel('Name').fill('Groceries');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Everyday');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('8,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Groceries'})).toBeVisible();

  // A budget head in dollars also asks for its amount in rupees.
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByLabel('Name').fill('Cloud storage');
  await dialog.getByRole('button', {name: /^Currency/}).click();
  await dialog.getByLabel('Find a currency').fill('dollar');
  await dialog.getByRole('button', {name: /^US dollar/}).click();
  await dialog.getByLabel('A month').fill('10');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(
    dialog.getByText('Add its amount in Indian rupees')
  ).toBeVisible();
  await dialog.getByLabel('In Indian rupees').fill('850');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(
    page.getByRole('heading', {name: 'Cloud storage'})
  ).toBeVisible();

  const month = new Date().toLocaleDateString('en-GB', {month: 'long'});
  await page.goto('/budget');
  const check = page.locator('.panel.sum');
  await expect(check).toContainText(
    'Set your expected income to check your budget heads against it.'
  );
  await check.getByRole('button', {name: 'Set expected income'}).click();
  await expect(dialog.getByText(`From ${month}`)).toBeVisible();
  await dialog.getByLabel('Expected income').fill('1,20,000');
  await dialog.getByRole('button', {name: 'Save expected income'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'Expect ₹1,20,000.00 each month?'})
  ).toBeVisible();
  await dialog.getByRole('button', {name: 'Save expected income'}).click();
  await expect(dialog).toBeHidden();
  await expect(check).toContainText('Your income is sufficient');
  // This is Groceries, and the rupees of Cloud storage.
  await expect(check.locator('.eq')).toContainText('₹8,850.00');
  await expect(check.locator('.eq')).toContainText('₹1,11,150.00');
  await expect(check).toContainText('No income this month until now.');

  await page
    .getByRole('button', {name: /^Add spend/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Income/}).click();
  await dialog.getByLabel('Amount').fill('1,00,000');
  await dialog.getByRole('button', {name: 'Save income'}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/budget');
  await expect(check).toContainText('Income until now: ₹1,00,000.00, on ');

  // In the next month, Budget asks where the leftover of the last month is.
  // The leftover is the income minus the money that the budget heads got.
  const d = new Date();
  await page.clock.setFixedTime(
    new Date(d.getFullYear(), d.getMonth() + 1, 10, 12)
  );
  await page.goto('/budget');
  await expect(
    dialog.getByRole('heading', {name: `${month}'s leftover`})
  ).toBeVisible();
  await expect(dialog).toContainText('₹91,150.00');
  await dialog.getByText('Salary account', {exact: true}).click();
  await dialog.getByRole('button', {name: 'Save', exact: true}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/');
  await expect(
    page.locator('.log-row', {hasText: `${month}'s leftover`})
  ).toContainText('In Salary account, by you', {timeout: 30_000});
  await page.goto('/budget');
  await expect(page.locator('.panel.sum')).toContainText(
    'Your income is sufficient'
  );
  // The person answered. Thus, the app does not ask again.
  await expect(dialog).toBeHidden();
});

test("a household's first budget head: the month's day, then Home's ratio with its confirm, then the head shared by it", async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `ratio-${browserName}-${Date.now() % 1e7}`);
  await household(page, 'Home');
  const dialog = page.locator('dialog');
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await expect(
    dialog.getByRole('heading', {name: "When does Home's month start?"})
  ).toBeVisible();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await expect(
    dialog.getByRole('heading', {name: "Start Home's month on the 1st?"})
  ).toBeVisible();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'How Home shares its budget heads'})
  ).toBeVisible();
  await expect(dialog.getByLabel('You')).toHaveValue('100');
  await dialog.getByLabel('You').fill('90');
  await dialog.getByRole('button', {name: 'Save the ratio'}).click();
  await expect(dialog).toContainText('The total of the shares must be 100%');
  await dialog.getByLabel('You').fill('100');
  await dialog.getByRole('button', {name: 'Save the ratio'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'Save this ratio?'})
  ).toBeVisible();
  await expect(dialog).toContainText('You 100%.');
  await dialog.getByRole('button', {name: 'Save the ratio'}).click();

  await expect(
    dialog.getByRole('heading', {name: 'Add a budget head'})
  ).toBeVisible();
  await expect(
    dialog.getByRole('heading', {name: 'Shared in Home'})
  ).toBeVisible();
  await expect(dialog.locator('.split')).toContainText('You, 100%');
  await dialog.getByLabel('Name').fill('Rent');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Home bills');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('40,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Rent'})).toBeVisible();

  // The day and the ratio are set only one time. Thus, the next budget head
  // opens its form directly.
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'Add a budget head'})
  ).toBeVisible();
  await dialog.getByRole('button', {name: 'Cancel'}).click();

  await page.goto('/');
  await expect(
    page.locator('.log-row', {hasText: 'Ratio set by you'})
  ).toHaveCount(1);
  await expect(
    page.locator('.log-row', {hasText: 'Month set to start on the 1st, by you'})
  ).toHaveCount(1);
});

test('reconciling: tick to balanced and save it; a difference nobody finds becomes a correction, which can be deleted', async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `reconcile-${browserName}-${Date.now() % 1e7}`);
  await page.goto('/books');
  const dialog = page.locator('dialog');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByLabel('Name').fill('Joint savings');
  await dialog.getByLabel('Balance on the day you start').fill('1,20,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.locator('.entry', {hasText: 'Joint savings'})
  ).toContainText('Not reconciled yet');
  await page
    .getByRole('button', {name: /^Add/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Income/}).click();
  await dialog.getByLabel('Amount').fill('312');
  await dialog.getByText('Interest', {exact: true}).click();
  await dialog.getByRole('button', {name: 'Save income'}).click();
  await expect(dialog).toBeHidden();

  await page.getByRole('link', {name: /Joint savings/}).click();
  await page.getByRole('link', {name: 'Reconcile'}).click();
  await page.getByLabel('What the bank says').fill('1,20,312');
  await expect(page.getByRole('status')).toContainText('₹312.00 apart');
  await page.locator('.tickrow', {hasText: 'Interest'}).click();
  await expect(page.getByRole('status')).toHaveText('1 ticked. It balances.');
  await page.getByRole('button', {name: 'Save as balanced'}).click();
  await expect(
    page.getByRole('heading', {name: 'Joint savings balances'})
  ).toBeVisible();
  await page.getByRole('link', {name: 'Back to Joint savings'}).click();
  await expect(page.locator('.lede')).toContainText('Last balanced');

  await page.getByRole('link', {name: 'Reconcile'}).click();
  await page.getByLabel('What the bank says').fill('1,20,352');
  await expect(page.getByRole('status')).toContainText(
    'No entries since it balanced'
  );
  await page
    .getByRole('button', {name: 'Cannot find it? Record a correction'})
    .click();
  await expect(dialog).toContainText(
    'Joint savings has ₹40.00 more than Tallybound counts'
  );
  await dialog.getByRole('button', {name: 'Record correction'}).click();
  // The app records the correction and saves the balance together.
  await expect(
    page.getByRole('heading', {name: 'Joint savings balances'})
  ).toBeVisible();
  await page.getByRole('link', {name: 'Back to Joint savings'}).click();
  await expect(page.locator('.cause')).toContainText('Includes a correction');
  await page.locator('.entry', {hasText: 'Correction'}).click();
  await dialog.getByRole('button', {name: 'Delete correction'}).click();
  await expect(page.locator('.lede')).toContainText(
    'Changed since it balanced'
  );
});

test('loans: one taken with EMIs; a part-payment from its page; the chart and its numbers; changing the terms', async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `loans-${browserName}-${Date.now() % 1e7}`);
  await page.goto('/books');
  const dialog = page.locator('dialog');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByLabel('Name').fill('Joint savings');
  await dialog.getByLabel('Balance on the day you start').fill('10,00,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();

  const first = `${new Date().getFullYear() + 1}-01-05`;
  await page
    .getByRole('button', {name: /^Add/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Account/}).click();
  await dialog.getByText('Loan taken', {exact: true}).click();
  await expect(
    dialog.getByRole('heading', {name: 'Add a loan taken'})
  ).toBeVisible();
  await dialog.getByLabel('Name').fill('Car loan');
  await dialog.getByLabel('Amount borrowed').fill('6,00,000');
  await expect(
    dialog.getByRole('switch', {name: 'Paid in EMIs'})
  ).toBeChecked();
  await dialog.getByLabel('Rate, in percent').fill('9.00');
  await dialog.getByLabel('Tenure', {exact: true}).fill('5');
  // The unit is months by default, as the design shows.
  await dialog.getByLabel("The tenure's unit").selectOption('y');
  await dialog.getByLabel('First EMI').fill(first);
  await expect(dialog.locator('.cause')).toContainText(
    '60 EMIs of ₹12,455.01, every month, from the rate and tenure.'
  );
  await expect(dialog.getByLabel('Owed on the day you start')).toHaveValue(
    '6,00,000.00'
  );
  await dialog.getByRole('button', {name: 'Add loan'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.entry', {hasText: 'Car loan'})).toContainText(
    'Loan taken. 0 of 60 EMIs paid'
  );

  await page.getByRole('link', {name: /Car loan/}).click();
  await expect(page.locator('.lede')).toContainText(
    'Loan taken. 9.00% a year, 60 EMIs of ₹12,455.01 from Jan'
  );
  await expect(page.locator('.big-amt')).toHaveText('₹6,00,000.00 left');
  await page.getByRole('button', {name: 'Record a part-payment'}).click();
  await expect(dialog.getByLabel('To')).toHaveValue(/./);
  await expect(dialog.getByLabel('To').locator('option:checked')).toHaveText(
    'Car loan'
  );
  await expect(dialog.getByLabel('From').locator('option:checked')).toHaveText(
    'Joint savings'
  );
  await dialog.getByLabel('Amount').fill('50,000');
  await dialog.getByRole('button', {name: 'Save transfer'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.big-amt')).toHaveText('₹5,50,000.00 left');
  await expect(page.locator('.body-t')).toContainText('0 of 60 EMIs paid.');

  const chart = page.getByRole('img', {
    name: /^The remaining amount of Car loan/,
  });
  await expect(chart).toBeVisible();
  await chart.focus();
  await page.keyboard.press('Home');
  await expect(chart.locator('.tip')).toContainText('Planned');
  await page.getByRole('button', {name: 'Show the numbers'}).click();
  await expect(page.locator('.numbers tbody tr')).toHaveCount(60);
  await expect(page.locator('.numbers tbody tr').first()).toContainText(
    '₹7,955.01'
  );
  await page.getByRole('button', {name: 'Hide the numbers'}).click();
  await expect(page.locator('.numbers')).toHaveCount(0);
  // The color of the chart: twelve dots. This device keeps the color for this
  // loan.
  await expect(
    page.getByRole('radiogroup', {name: "The chart's color"}).getByRole('radio')
  ).toHaveCount(12);
  await page.getByRole('radio', {name: 'Indigo'}).check();
  await expect(chart).toHaveAttribute('data-accent', 'indigo');
  await page.reload();
  await expect(page.getByRole('radio', {name: 'Indigo'})).toBeChecked();
  await expect(
    page.getByRole('img', {name: /^The remaining amount of Car loan/})
  ).toHaveAttribute('data-accent', 'indigo');

  await page.getByRole('button', {name: 'Edit account'}).click();
  // A loan stays the same kind of loan.
  await expect(dialog.getByText('Loan taken', {exact: true})).toHaveCount(0);
  await dialog.getByRole('button', {name: 'Change the terms'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'Change the terms'})
  ).toBeVisible();
  await dialog.getByLabel('Rate, in percent').fill('8.75');
  await expect(dialog.locator('.help').last()).toContainText(
    'Keeps the last EMI on 5 Dec'
  );
  await dialog.getByRole('button', {name: 'Change terms'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.lede')).toContainText('8.75% a year');
  await page.goto('/');
  await expect(
    page.locator('.log-row', {hasText: 'Car loan'}).first()
  ).toContainText(
    "Loan's terms changed by you, from EMI 1. Was 9.00% a year, ₹12,455.01 every month"
  );

  // A new amount. The app calculates the EMIs again, and the starting balance
  // changes to the new amount (11b, Q15).
  await page.goto('/books');
  await page.getByRole('link', {name: /Car loan/}).click();
  await page.getByRole('button', {name: 'Edit account'}).click();
  await dialog.getByLabel('Amount borrowed').fill('6,50,000');
  await expect(dialog.getByLabel('Owed on the day you start')).toHaveValue(
    '6,50,000.00'
  );
  await expect(
    dialog.locator('.help', {hasText: 'calculate the EMIs again'})
  ).toHaveText(
    'Tallybound will calculate the EMIs again from this amount. They end on the same day as before.'
  );
  await dialog.getByRole('button', {name: 'Save changes'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.big-amt')).toHaveText('₹6,00,000.00 left');
  await expect(page.locator('.lede')).toContainText('8.75% a year, 60 EMIs of');
  await expect(page.locator('.lede')).not.toContainText('₹12,');

  // A loan given with no EMIs. Then some money comes back. Then EMIs on the
  // amount that is left (12a), and Edit on these EMIs (14a).
  await page.goto('/books');
  await page
    .getByRole('button', {name: /^Add/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Account/}).click();
  await dialog.getByText('Loan given', {exact: true}).click();
  await dialog.getByLabel('Lent to').fill('Friend');
  await dialog.getByLabel('Amount lent').fill('40,000');
  await dialog.getByRole('button', {name: 'Add loan'}).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('link', {name: /Lent to Friend/}).click();
  await page.getByRole('button', {name: 'Record money back'}).click();
  await dialog.getByLabel('Amount').fill('15,000');
  await dialog.getByRole('button', {name: 'Save transfer'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.big-amt')).toHaveText('₹25,000.00 left');
  await page.getByRole('button', {name: 'Edit account'}).click();
  await dialog.getByRole('button', {name: 'Add EMIs'}).click();
  await expect(dialog.getByRole('heading', {name: 'Add EMIs'})).toBeVisible();
  await dialog.getByLabel('Rate, in percent').fill('0');
  await dialog.getByLabel('Tenure', {exact: true}).fill('10');
  await dialog.getByLabel('First EMI').fill(first);
  await expect(
    dialog.getByRole('radio', {name: 'The remaining amount'})
  ).toBeChecked();
  await expect(
    dialog.locator('.help', {hasText: 'the remaining amount today'})
  ).toHaveText('₹25,000.00, the remaining amount today.');
  await expect(dialog.locator('.cause')).toContainText('10 EMIs of ₹2,500.00');
  await dialog.getByRole('radio', {name: 'The amount lent'}).check();
  await expect(dialog.locator('.cause')).toContainText('10 EMIs of ₹4,000.00');
  await dialog.getByRole('radio', {name: 'The remaining amount'}).check();
  await dialog.getByRole('button', {name: 'Add EMIs'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.lede')).toContainText('10 EMIs of ₹2,500.00');
  await page.getByRole('button', {name: 'Edit account'}).click();
  await dialog.getByLabel('Owed to you on the day you start').fill('42,000');
  await expect(
    dialog.locator('.help', {hasText: 'calculate the EMIs again'})
  ).toHaveText(
    /Tallybound will calculate the EMIs again from what was left on \d+ \w+ \d{4}, now ₹27,000\.00\. They end on the same day as before\./
  );
  await dialog.getByRole('button', {name: 'Save changes'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.lede')).toContainText('10 EMIs of ₹2,700.00');
  await page.goto('/');
  const friend = page.locator('.log-row', {hasText: 'Lent to Friend'});
  await expect(friend.first()).toContainText(
    "Loan's terms changed by you, from EMI 1. Was 0.00% a year, ₹2,500.00 every month"
  );
  await expect(friend.nth(1)).toContainText('EMIs added by you');
});

test("a member's account: let Home use your Savings, top up Joint savings with it in Home, and your books show it moved", async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `members-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  /**
   * Go to a workspace, and open its books.
   *
   * @param name - The name of the workspace.
   */
  const to = async (name: string) => {
    await page.locator('.wsbtn').locator('visible=true').click();
    await page.locator('dialog .ws', {hasText: name}).click();
    await page.goto('/books');
  };
  /**
   * Add a savings account in the open sheet.
   *
   * @param name - The name of the account.
   * @param balance - The balance on the start day, as a person types it.
   */
  const addSavings = async (name: string, balance: string) => {
    await dialog.getByText('Savings', {exact: true}).click();
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByLabel('Balance on the day you start').fill(balance);
    await dialog.getByRole('button', {name: 'Add account'}).click();
    await expect(dialog).toBeHidden();
  };
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await addSavings('Savings', '1,40,300');
  await household(page, 'Home');
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await addSavings('Joint savings', '0');

  await to('Personal');
  await page.getByRole('link', {name: /Savings/}).click();
  await page.getByRole('button', {name: 'Let Home use it'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'Let Home use Savings?'})
  ).toBeVisible();
  await expect(dialog).toContainText(
    'Its name, currency and starting day, and what Home records with it'
  );
  await dialog.getByRole('button', {name: 'Let Home use it'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('p.lede').first()).toContainText('Home can use it');

  await to('Home');
  await expect(page.locator('.entry', {hasText: 'Your Savings'})).toContainText(
    'Home sees only what it records with it'
  );
  await page
    .getByRole('button', {name: /^Add/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Transfer/}).click();
  await dialog.getByLabel('Amount').fill('25,000');
  // To already shows Joint savings, which is the only account of Home.
  await dialog.getByLabel('From').selectOption({label: 'Your Savings'});
  await expect(dialog.getByLabel('To')).toHaveValue(/./);
  await dialog.getByRole('button', {name: 'Save transfer'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.totals')).toContainText('₹25,000.00');

  await to('Personal');
  await page.getByRole('link', {name: /Savings/}).click();
  await expect(
    page.locator('.entry', {hasText: 'Moved to Home'})
  ).toContainText('Into Joint savings. Recorded in Home by you', {
    timeout: 30_000,
  });
  await expect(page.locator('.big-amt')).toHaveText('₹1,15,300.00');
  await page.locator('.entry', {hasText: 'Moved to Home'}).click();
  await expect(dialog).toContainText(
    'It is a copy from Home, so it changes only there.'
  );
  await dialog.getByRole('button', {name: 'Close', exact: true}).click();
  await page.getByRole('button', {name: 'Stop letting Home use it'}).click();
  await dialog.getByRole('button', {name: 'Stop letting Home use it'}).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole('button', {name: 'Let Home use it'})
  ).toBeVisible();
});

test("Home and its members: a spend from your Savings in Home, your Home head in your books with the month's day asked first, its page, the copy, and Home's check", async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `home-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  /**
   * Go to a workspace, and open a page in it.
   *
   * @param name - The name of the workspace.
   * @param path - The path of the page.
   */
  const to = async (name: string, path: string) => {
    await page.locator('.wsbtn').locator('visible=true').click();
    await page.locator('dialog .ws', {hasText: name}).click();
    await page.goto(path);
  };
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByText('Savings', {exact: true}).click();
  await dialog.getByLabel('Name').fill('Savings');
  await dialog.getByLabel('Balance on the day you start').fill('1,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();

  await household(page, 'Home');
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Save the ratio'}).click();
  await dialog.getByRole('button', {name: 'Save the ratio'}).click();
  await dialog.getByLabel('Name').fill('Rent');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Home bills');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('40,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Rent'})).toBeVisible();

  await to('Personal', '/books');
  await page.getByRole('link', {name: /Savings/}).click();
  await page.getByRole('button', {name: 'Let Home use it'}).click();
  await dialog.getByRole('button', {name: 'Let Home use it'}).click();
  await expect(dialog).toBeHidden();

  // In Home, a spend that you paid from your account counts as yours, "handed
  // to Home".
  await to('Home', '/budget');
  await page
    .getByRole('button', {name: /^Add spend/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Spend/}).click();
  await dialog.getByLabel('Amount').fill('340');
  await dialog.getByText('Rent', {exact: true}).click();
  await dialog.getByLabel('From').selectOption({label: 'Your Savings'});
  await expect(dialog).toContainText(
    'Your own account, so this counts as yours: handed to Home.'
  );
  await dialog.getByRole('button', {name: 'Save spend'}).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.locator('.sub-h', {hasText: 'Handed to Home this month'})
  ).toBeVisible();
  await expect(page.locator('main')).toContainText(
    'You have ₹39,660.00 to go.',
    {timeout: 30_000}
  );
  await expect(page.locator('.ok-line')).toHaveText(
    "Home's income is sufficient"
  );

  // Your books: first the month's day (17a), then your budget head for Home.
  await to('Personal', '/budget');
  await expect(page.locator('.grp', {hasText: 'Households'})).toContainText(
    'when does your month start?',
    {timeout: 30_000}
  );
  await page.getByRole('button', {name: 'Set the day'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  const row = page.locator('.bhead', {hasText: 'Home'});
  await expect(row).toContainText('₹39,660.00 to give', {timeout: 30_000});
  await expect(row).toContainText('Your 100%');
  await row.click();
  await expect(page.locator('p.lede')).toHaveText(
    "Your 100% of Home's budget heads"
  );
  await expect(page.locator('.group').first()).toContainText('Rent');
  await expect(
    page.locator('.entry', {hasText: 'Rent, paid for Home'})
  ).toContainText('₹340.00');

  await page.goto('/books');
  await page.getByRole('link', {name: /Savings/}).click();
  const copy = page.locator('.entry', {hasText: 'Rent, paid for Home'});
  await expect(copy).toContainText(
    'Out of your budget head for Home. Recorded in Home by you'
  );
  await copy.click();
  await expect(dialog).toContainText(
    'You recorded it in Home, from your Savings. It comes from your budget head for Home.'
  );
  await expect(
    dialog.getByRole('button', {name: 'Change it in Home'})
  ).toBeVisible();
});

test("long-term money: this month's money listed to move, Record transfer for it, and the head's page says where it's held", async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `held-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  for (const [name, balance] of [
    ['Salary account', '1,00,000'],
    ['Liquid fund', '0'],
  ]) {
    if (name !== 'Salary account') {
      await page
        .getByRole('button', {name: /^Add/})
        .locator('visible=true')
        .click();
      await dialog.getByRole('button', {name: /^Account/}).click();
    }
    await dialog.getByText('Savings', {exact: true}).click();
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByLabel('Balance on the day you start').fill(balance);
    await dialog.getByRole('button', {name: 'Add account'}).click();
    await expect(dialog).toBeHidden();
  }

  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByLabel('Name').fill('Emergency fund');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Long-term');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByText('Yearly', {exact: true}).click();
  await dialog.getByLabel('A year').fill('90,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(
    page.getByRole('heading', {name: 'Emergency fund'})
  ).toBeVisible();
  await expect(page.getByText('Held in')).toBeVisible();
  await expect(page.getByText('₹7,500.00 not moved yet.')).toBeVisible();

  // Budget lists the money of this month, which no account holds yet. Thus,
  // Transfer asks where the money goes (6a, 7b).
  await page.goto('/budget');
  await expect(page.getByText('Long-term money to move')).toBeVisible();
  const row = page.locator('.kv.to-move', {hasText: 'Emergency fund'});
  await expect(row).toContainText('₹7,500.00 into an account you pick');
  await expect(
    page.locator('.bhead', {hasText: 'Emergency fund'})
  ).toContainText('₹7,500.00 not moved yet');
  await row.getByRole('button', {name: 'Record transfer'}).click();
  await expect(dialog.getByText('For Emergency fund')).toBeVisible();
  await expect(dialog.getByLabel('Amount')).toHaveValue('7,500.00');
  await dialog.getByLabel('From').selectOption({label: 'Salary account'});
  await dialog.getByLabel('To').selectOption({label: 'Liquid fund'});
  await dialog.getByRole('button', {name: 'Save transfer'}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/budget');
  await expect(page.getByText('Long-term money to move')).toHaveCount(0);

  await page.locator('.bhead', {hasText: 'Emergency fund'}).click();
  await expect(page.locator('.kv', {hasText: 'Liquid fund'})).toContainText(
    '₹7,500.00'
  );
  await expect(page.getByText('The same as the saved amount.')).toBeVisible();

  await page.goto('/books');
  await expect(
    page.getByText(/long-term heads? (is|are) different/)
  ).toHaveCount(0);
  await page.goto('/');
  await expect(
    page.locator('.log-row', {hasText: 'To Liquid fund'})
  ).toContainText('For Emergency fund');
});

test('EMIs: the ones not recorded named, Record an EMI with its split worked out, Change split, and the rows in Books and the Log', async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `emis-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  // The loan started two months before now. Thus, a minimum of two EMIs are
  // due, and no EMI is recorded.
  const now = new Date();
  const back = new Date(now.getFullYear(), now.getMonth() - 2, 1);
  const ym = `${back.getFullYear()}-${String(back.getMonth() + 1).padStart(2, '0')}`;
  const start = `${ym}-01`;
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByLabel('Name').fill('Savings');
  await dialog.getByLabel('Balance on the day you start').fill('10,00,000');
  await dialog.getByLabel('That day').fill(start);
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();

  await page
    .getByRole('button', {name: /^Add/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Account/}).click();
  await dialog.getByText('Loan taken', {exact: true}).click();
  await dialog.getByLabel('Name').fill('Car loan');
  await dialog.getByLabel('Amount borrowed').fill('6,00,000');
  await dialog.getByLabel('Rate, in percent').fill('9.00');
  await dialog.getByLabel('Tenure', {exact: true}).fill('5');
  await dialog.getByLabel("The tenure's unit").selectOption('y');
  await dialog.getByLabel('First EMI').fill(`${ym}-05`);
  await dialog.getByLabel('That day').fill(start);
  await dialog.getByRole('button', {name: 'Add loan'}).click();
  await expect(dialog).toBeHidden();

  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByLabel('Name').fill('Car loan');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Bills');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('12,455.01');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Car loan'})).toBeVisible();

  await page.goto('/books');
  await expect(page.locator('.entry', {hasText: 'Car loan'})).toContainText(
    'Loan taken. 0 of 60 EMIs paid'
  );
  await page.getByRole('link', {name: /Car loan/}).click();
  const notices = page.locator('.notice', {
    hasText: 'Nobody recorded the EMI due',
  });
  await expect(notices.first()).toBeVisible(); // The page of the loan is open.
  const due = await notices.count();
  expect(due).toBeGreaterThanOrEqual(2);
  await expect(notices.first()).toContainText(`Nobody recorded the EMI due 5 `);

  // Record the oldest EMI first. The app calculates its split from the amount
  // that is left (2a, 3a).
  await page.getByRole('button', {name: 'Record an EMI'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'EMI for Car loan'})
  ).toBeVisible();
  await expect(dialog.getByLabel('Amount')).toHaveValue('12,455.01');
  await expect(dialog.locator('.small-note').first()).toContainText(
    '₹7,955.01 lowers what you owe. ₹4,500.00 is interest. Calculated from the remaining amount.'
  );
  await dialog.getByLabel('Budget head').selectOption({label: 'Car loan'});
  await dialog.getByRole('button', {name: 'Save EMI'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.body-t')).toContainText('1 of 60 EMIs paid.');
  await expect(notices).toHaveCount(due - 1);
  await expect(page.locator('.big-amt')).toHaveText('₹5,92,044.99 left');

  // Record the next EMI from its notice. Type the split of the lender (Change
  // split).
  await notices.first().getByRole('button', {name: 'Record it'}).click();
  await dialog.getByRole('button', {name: 'Change split'}).click();
  await dialog.getByLabel('Principal').fill('8,000');
  await dialog.getByLabel('Interest').fill('4,455.01');
  await expect(dialog.locator('.big-amt')).toHaveText('₹12,455.01');
  await dialog.getByRole('button', {name: 'Save EMI'}).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.body-t')).toContainText('2 of 60 EMIs paid.');
  await expect(page.locator('.big-amt')).toHaveText('₹5,84,044.99 left');

  await page.goto('/books');
  await page.getByRole('link', {name: /^Savings/}).click();
  await expect(
    page.locator('.entry', {hasText: 'EMI, Car loan'}).first()
  ).toContainText('On Car loan. Principal ₹8,000.00, interest ₹4,455.01');
  await page.goto('/');
  await expect(
    page.locator('.log-row', {hasText: 'EMI for Car loan'}).first()
  ).toContainText('From Savings, on Car loan');
});

test("import: a bank's file matched, the check, saved; a head given from Budget; the Log's one row, and undo", async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `import-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  const now = new Date();
  const back = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const [yyyy, mm] = [
    String(back.getFullYear()),
    String(back.getMonth() + 1).padStart(2, '0'),
  ];
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByLabel('Name').fill('Savings');
  await dialog.getByLabel('Balance on the day you start').fill('1,00,000');
  await dialog.getByLabel('That day').fill(`${yyyy}-${mm}-01`);
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByLabel('Name').fill('Groceries');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Food');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('8,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Groceries'})).toBeVisible();

  // A file from a bank. The app matches it one time (4a, 5a). The app asks
  // about the dates, and it selects the most probable format (6a).
  await page.goto('/books');
  await page.getByRole('button', {name: 'Import', exact: true}).click();
  await expect(dialog.getByRole('heading', {name: 'Import'})).toBeVisible();
  // The money in has the date of today. Money in from the last month would
  // leave a leftover, and then Budget would ask about the leftover first.
  const today = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
  const csv = `Statement,,,\nTxn Date,Narration,Withdrawal Amt.,Deposit Amt.\n05/${mm}/${yyyy},Monthly stock-up,"3,250.00",\n06/${mm}/${yyyy},Online order,"1,299.00",\n${today},Interest credit,,412.00\n`;
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'statement.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  await expect(
    dialog.getByRole('heading', {name: 'Savings: which column is which?'})
  ).toBeVisible();
  await expect(dialog).toContainText(
    'Monthly stock-up, ₹3,250.00 out. Does that look right?'
  );
  await expect(
    dialog.getByRole('radio', {name: new RegExp(`^05/${mm}/${yyyy} is 5 `)})
  ).toBeChecked();
  await dialog.getByRole('button', {name: 'Next'}).click();

  // The check (8a, 9a). Money out is a spend that has no budget head yet.
  // Money in is income, and it is yours.
  await expect(
    dialog.getByRole('heading', {name: '3 rows from Savings'})
  ).toBeVisible();
  await expect(
    dialog.getByRole('button', {name: /Online order/})
  ).toContainText('Spend, no budget head yet');
  await expect(
    dialog.getByRole('button', {name: /Interest credit/})
  ).toContainText('Income, Other, yours');
  await dialog.getByRole('button', {name: /Monthly stock-up/}).click();
  await dialog.getByLabel('Budget head').selectOption({label: 'Groceries'});
  await expect(
    dialog.getByRole('button', {name: /Monthly stock-up/})
  ).toContainText('Spend, on Groceries');
  await dialog.getByRole('button', {name: 'Save 3 entries'}).click();
  await expect(dialog).toBeHidden();

  // The spend that has no budget head waits in Budget (14a).
  await page.goto('/budget');
  await expect(
    page.locator('.notice', {
      hasText: '1 imported spend must have a budget head.',
    })
  ).toBeVisible();
  await page.getByRole('button', {name: 'Give them heads'}).click();
  await expect(
    dialog.getByRole('heading', {name: 'Needs a budget head'})
  ).toBeVisible();
  await dialog.getByRole('button', {name: 'Groceries'}).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.locator('.notice', {hasText: 'imported spend'})
  ).toHaveCount(0);

  // The Log has one row for the import (2a, 3b). Undo keeps the entries that
  // changed after the import (15a).
  await page.goto('/');
  const row = page.locator('.log-row', {
    hasText: 'Imported 3 entries into Savings',
  });
  await expect(row).toContainText('Undo this import');
  await expect(
    page.locator('.log-row', {hasText: 'Monthly stock-up'})
  ).toHaveCount(0);
  await row.click();
  await expect(
    dialog.getByRole('heading', {name: 'Undo this import?'})
  ).toBeVisible();
  await expect(dialog).toContainText(
    '2 of its 3 entries go. This one was changed since, so it stays:'
  );
  await dialog.getByRole('button', {name: 'Undo the import'}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/');
  await expect(
    page.locator('.log-row', {hasText: 'Imported 3 entries into Savings'})
  ).toContainText('Undone, 2 of 3');
  await expect(
    page.locator('.log-row', {hasText: 'Undid an import into Savings'})
  ).toBeVisible();
});

test("stickers: First entry by the Log's title and on its row; switched off in Settings, none shows", async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `stickers-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  const now = new Date();
  const first = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByLabel('Name').fill('Savings');
  await dialog.getByLabel('Balance on the day you start').fill('50,000');
  await dialog.getByLabel('That day').fill(first);
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByLabel('Name').fill('Groceries');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Food');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('8,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Groceries'})).toBeVisible();
  await page.goto('/budget');
  await page
    .getByRole('button', {name: /^Add spend/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Spend/}).click();
  await dialog.getByLabel('Amount').fill('100');
  await dialog.getByText('Groceries', {exact: true}).click();
  await dialog.getByLabel('Note').fill('First shop');
  await dialog.getByRole('button', {name: 'Save spend'}).click();
  await expect(dialog).toBeHidden();

  // The sticker "First entry" (8a, 8b). The test reads it as text (12a).
  await page.goto('/');
  await expect(page.locator('h1.title .sticker')).toHaveText(
    'Sticker: First entry'
  );
  await expect(
    page.locator('.log-row', {hasText: 'First shop'}).locator('.sticker')
  ).toHaveText('Sticker: First entry');

  // The switch (1a). When it is off, no sticker shows on any screen.
  await page.goto('/settings');
  const sw = page.getByRole('switch', {name: 'Stickers'});
  await expect(sw).toBeChecked();
  await sw.uncheck({force: true});
  await expect(sw).not.toBeChecked();
  await expect(page.locator('main')).toHaveAttribute('aria-busy', 'false', {
    timeout: 30_000,
  });
  await page.goto('/');
  await expect(page.locator('.log-row', {hasText: 'First shop'})).toBeVisible();
  await expect(page.locator('.sticker')).toHaveCount(0);
  await page.goto('/settings');
  await expect(page.getByRole('switch', {name: 'Stickers'})).not.toBeChecked();
});

test("analytics: the wide view's switch, a cell's month into the filtered Log, over and under, a trend's numbers", async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `analytics-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByText('Savings', {exact: true}).click();
  await dialog.getByLabel('Name').fill('Salary account');
  await dialog.getByLabel('Balance on the day you start').fill('50,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByLabel('Name').fill('Groceries');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Food');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('12,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Groceries'})).toBeVisible();
  await page.goto('/budget');
  await page
    .getByRole('button', {name: /^Add spend/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Spend/}).click();
  await dialog.getByLabel('Amount').fill('13,000');
  await dialog.getByText('Groceries', {exact: true}).click();
  await dialog.getByRole('button', {name: 'Save spend'}).click();
  await expect(dialog).toBeHidden();

  const month = new Date().toLocaleDateString('en-GB', {month: 'long'});
  await page
    .locator('.side a, .tabs a')
    .filter({hasText: /^Analytics\b/})
    .locator('visible=true')
    .click();
  await page.getByRole('link', {name: /^Wide view/}).click();
  const wide = page
    .locator('.numbers.wide.lap-b, .ph-b')
    .locator('visible=true')
    .first();
  await expect(wide).toContainText('₹13,000.00');
  await page.getByText('Got', {exact: true}).click();
  await expect(wide).toContainText('₹12,000.00');
  await expect(wide).toContainText('₹1,000.00 over');
  await page
    .getByRole('button', {name: new RegExp(`^Groceries, ${month}|^Groceries`)})
    .locator('visible=true')
    .last()
    .click();
  await expect(
    dialog.getByRole('heading', {name: `Groceries, ${month}`})
  ).toBeVisible();
  await expect(dialog).toContainText('₹13,000.00');
  await expect(dialog).toContainText('Owes');
  await dialog.getByRole('button', {name: 'Open in the Log'}).click();
  await expect(page).toHaveURL(/\/\?head=[0-9a-f]{32}&month=\d{4}-\d{2}$/);
  await expect(page.getByLabel('Month')).not.toHaveValue('');
  await expect(page.getByLabel('Budget head')).not.toHaveValue('');
  await expect(page.locator('.log-row', {hasText: '₹13,000.00'})).toHaveCount(
    1
  );

  await page.goto('/analytics/over');
  await expect(page.locator('.numbers.wide').first()).toContainText(
    '₹1,000.00 over'
  );
  await page.getByText('By year', {exact: true}).click();
  await expect(page.locator('.numbers.wide').first()).toContainText(
    String(new Date().getFullYear())
  );

  await page.goto('/analytics/trends?range=6');
  await expect(page.getByText('Last 6 months', {exact: true})).toBeVisible();
  await page.getByRole('link', {name: /^Groceries/}).click();
  await expect(page).toHaveURL(/\/analytics\/trends\/[0-9a-f]{32}\?range=6$/);
  await page.getByRole('button', {name: 'Show the numbers'}).click();
  await expect(page.locator('.numbers.wide')).toContainText('₹13,000.00');
  // The table starts at the first month that had an entry.
  await expect(page.locator('.numbers.wide tbody tr')).toHaveCount(1);
});

test('tags and saved views: a spend tagged, the Log filtered by a tag, a pivot by tag saved for everyone, a spender opening and copying it', async ({
  profile,
  browserName,
}) => {
  const earner = await (await profile()).newPage();
  await earner.goto('/signup');
  await signUp(earner, `tags-${browserName}-${Date.now() % 1e7}`);
  await household(earner, 'Home');
  const dialog = earner.locator('dialog');
  await earner.goto('/books');
  await earner.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByText('Savings', {exact: true}).click();
  await dialog.getByLabel('Name').fill('Joint savings');
  await dialog.getByLabel('Balance on the day you start').fill('50,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  await earner.goto('/budget');
  await earner.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  // This is the ratio of Home, before its first budget head.
  await dialog.getByRole('button', {name: 'Save the ratio'}).click();
  await dialog.getByRole('button', {name: 'Save the ratio'}).click();
  await dialog.getByLabel('Name').fill('Groceries');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Food');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('12,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(earner.getByRole('heading', {name: 'Groceries'})).toBeVisible();

  // You can type any tag. The app changes it to lower case with hyphens (1a).
  await earner.goto('/budget');
  await earner
    .getByRole('button', {name: /^Add spend/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Spend/}).click();
  await dialog.getByLabel('Amount').fill('4,100');
  await dialog.getByText('Groceries', {exact: true}).click();
  await dialog.getByLabel('Add a tag').fill('Monthly shop');
  await dialog.getByLabel('Add a tag').press('Enter');
  await dialog.getByLabel('Add a tag').fill('diwali');
  await dialog.getByRole('button', {name: 'Save spend'}).click();
  await expect(dialog).toBeHidden();
  await earner
    .getByRole('button', {name: /^Add spend/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Spend/}).click();
  await dialog.getByLabel('Amount').fill('900');
  await dialog.getByText('Groceries', {exact: true}).click();
  // The app suggests this tag from the tags that you used.
  await dialog.getByRole('button', {name: '#monthly-shop'}).click();
  await dialog.getByRole('button', {name: 'Save spend'}).click();
  await expect(dialog).toBeHidden();

  await earner.goto('/');
  await expect(earner.locator('.log-row', {hasText: '4,100.00'})).toContainText(
    '#monthly-shop #diwali'
  );
  await earner.getByLabel('Tag').selectOption({label: '#diwali'});
  await expect(earner).toHaveURL(/[?&]tag=diwali/);
  await expect(earner.locator('.log-row', {hasText: 'Groceries'})).toHaveCount(
    1
  );

  // A pivot by tag. The spend that has two tags shows under each tag, but only
  // one time in the total (6a).
  await earner.goto('/analytics/pivot?rows=tag&cols=none');
  const table = earner.locator('.numbers.wide').first();
  await expect(table.locator('tr', {hasText: '#monthly-shop'})).toContainText(
    '5,000.00'
  );
  await expect(table.locator('tr', {hasText: '#diwali'})).toContainText(
    '4,100.00'
  );
  await expect(table.locator('tfoot')).toContainText('5,000.00');
  await earner.getByRole('button', {name: 'Save view'}).click();
  await dialog.getByLabel('Name').fill('Food by tag');
  await dialog.getByText('Everyone', {exact: true}).click();
  await dialog.getByRole('button', {name: 'Save'}).click();
  await expect(dialog).toBeHidden();
  await expect(earner).toHaveURL(
    /\/analytics\/pivot\?rows=tag&cols=none&view=[0-9a-f]{32}$/
  );
  await expect(earner.locator('.viewbar')).toContainText('Food by tag');

  // A spender opens the saved view from "Shared with you". Then the spender
  // copies it as a saved view of their own (18b).
  await earner.goto('/members');
  await earner.getByRole('button', {name: /Invite someone/}).click();
  await earner.locator('dialog label.choice', {hasText: 'Spender'}).click();
  await earner.getByRole('button', {name: 'Make invite link'}).click();
  await expect(
    earner.getByRole('heading', {name: 'Confirm that it is you'})
  ).toBeVisible();
  await earner.locator('dialog input[name=password]').fill(PASSWORD);
  await earner.getByRole('button', {name: 'Confirm'}).click();
  const link = await earner.locator('dialog input[readonly]').inputValue();
  const spender = await (await profile()).newPage();
  await spender.goto(link);
  await spender.getByRole('link', {name: 'Create an account'}).click();
  await signUp(spender, `tagged-${browserName}-${Date.now() % 1e7}`);
  await spender.getByRole('button', {name: 'Ask to join'}).click();
  await expect(
    spender.getByRole('heading', {name: 'Waiting for approval'})
  ).toBeVisible();
  await earner.reload();
  // The app first asks how Home shares its budget heads with the new member.
  const asking = earner.locator('.panel.asking');
  await asking.locator('input').first().fill('50', {timeout: 30_000});
  await asking.locator('input').last().fill('50');
  await asking.getByRole('button', {name: /^Add to .*'s draft$/}).click();
  await expect(asking).toHaveCount(0);
  await expect(earner.locator('.item a.what')).toHaveCount(1, {
    timeout: 30_000,
  });
  await spender.goto('/');
  await spender.locator('.wsbtn').locator('visible=true').click();
  await spender.locator('dialog .ws', {hasText: 'Home'}).click();
  await spender.goto('/analytics');
  await expect(spender.getByText('Shared with you')).toBeVisible({
    timeout: 30_000,
  });
  await spender.getByRole('link', {name: /^Food by tag/}).click();
  await expect(spender.locator('.viewbar')).toContainText('By ');
  await expect(
    spender.getByRole('button', {name: 'Name and who sees it'})
  ).toHaveCount(0); // Only its maker or an earner has this button.
  await expect(spender.locator('.numbers.wide').first()).toContainText(
    '#diwali'
  );
  await spender.getByRole('button', {name: 'Copy as mine'}).click();
  await spender.locator('dialog').getByLabel('Name').fill('My food by tag');
  await spender.locator('dialog').getByRole('button', {name: 'Save'}).click();
  await expect(spender.locator('.viewbar')).toContainText('My food by tag');
  await spender.goto('/analytics');
  await expect(spender.getByText('Your views')).toBeVisible();
});

test("exports: the whole workspace as CSV from Settings, a database copy, the reminder snoozed, Backups, Backed up, and a trend's numbers", async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `exports-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByText('Savings', {exact: true}).click();
  await dialog.getByLabel('Name').fill('Salary account');
  await dialog.getByLabel('Balance on the day you start').fill('50,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByLabel('Name').fill('Groceries');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Food');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('12,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Groceries'})).toBeVisible();
  await page.goto('/budget');
  await page
    .getByRole('button', {name: /^Add spend/})
    .locator('visible=true')
    .click();
  await dialog.getByRole('button', {name: /^Spend/}).click();
  await dialog.getByLabel('Amount').fill('1,250.50');
  await dialog.getByText('Groceries', {exact: true}).click();
  await dialog.getByRole('button', {name: 'Save spend'}).click();
  await expect(dialog).toBeHidden();

  await page.goto('/settings');
  await page.getByRole('link', {name: 'CSV, JSON or a database'}).click();
  await expect(page.getByRole('heading', {name: /^Export/})).toBeVisible();
  // The reminder shows on the first day of a new month.
  await expect(page.getByText("This month's reminder")).toHaveCount(0);
  await page.locator('a.back').click();
  await page
    .getByRole('link', {name: 'The reminder and automated exports'})
    .click();
  await expect(page.locator('.kv', {hasText: 'Export reminder'})).toContainText(
    'On'
  );
  await page.getByRole('button', {name: 'Do not remind me again'}).click();
  await expect(page.locator('.kv', {hasText: 'Export reminder'})).toContainText(
    'Off for you'
  );
  await page.getByRole('button', {name: 'Start the reminder again'}).click();
  await expect(page.locator('.kv', {hasText: 'Export reminder'})).toContainText(
    'On'
  );
  await page.getByLabel('Every').first().selectOption('month');
  await expect(page.getByLabel('Every').first()).toHaveValue('month');
  await expect(
    page.getByText(
      'Not available now: a later version adds this. Tallybound keeps what you set here.'
    )
  ).toBeVisible();

  await page.getByRole('link', {name: 'Export now'}).click();
  const csv = page.waitForEvent('download');
  await page.getByRole('button', {name: /^CSV files/}).click();
  const zipped = await csv;
  expect(zipped.suggestedFilename()).toMatch(
    /^tallybound-Personal-\d{4}-\d\d-\d\d\.zip$/
  );
  const bytes = await readFile(await zipped.path());
  expect(bytes.subarray(0, 2).toString()).toBe('PK');
  expect(bytes.toString()).toContain('spend,');
  expect(bytes.toString()).toContain('Salary account,1250.50,INR');
  await expect(page.locator('h1 .sticker')).toContainText('Backed up');
  await expect(page.locator('.lede')).toContainText('by you');
  const db = page.waitForEvent('download');
  await page.getByRole('button', {name: /^A database file/}).click();
  expect(
    (await readFile(await (await db).path())).subarray(0, 15).toString()
  ).toBe('SQLite format 3');
  await page.goto('/');
  await expect(
    page.locator('h1 .sticker', {hasText: 'Backed up'})
  ).toBeVisible();

  await page
    .locator('.side a, .tabs a')
    .filter({hasText: /^Analytics\b/})
    .locator('visible=true')
    .click();
  await page.getByRole('link', {name: /^Trends/}).click();
  await page.locator('a.chart').first().click();
  await page
    .locator('.viewbar button:visible', {hasText: /^(Export|…)$/})
    .click();
  const numbers = page.waitForEvent('download');
  await dialog.getByRole('button', {name: /^Numbers \(CSV\)/}).click();
  const n = await readFile(await (await numbers).path(), 'utf8');
  expect(n).toContain('Month,Spent,Got,Currency');
  expect(n).toMatch(/\d{4}-\d\d,1250\.50,12000\.00,INR/);
  await page
    .locator('.viewbar button:visible', {hasText: /^(Export|…)$/})
    .click();
  const picture = page.waitForEvent('download');
  await dialog.getByRole('button', {name: /^Picture \(SVG\)/}).click();
  expect(await readFile(await (await picture).path(), 'utf8')).toMatch(
    /^<svg[^>]*xmlns="http:\/\/www.w3.org\/2000\/svg"/
  );

  const d = new Date();
  await page.clock.setFixedTime(
    new Date(d.getFullYear(), d.getMonth() + 1, 1, 12)
  ); // The first day of the next month.
  await page.goto('/settings/export');
  await expect(page.getByText("This month's reminder")).toBeVisible();
  await page.getByRole('button', {name: 'Snooze a week'}).click();
  await expect(page.getByText("This month's reminder")).toHaveCount(0);
  await page.goto('/settings/backups');
  await expect(page.locator('.kv', {hasText: 'Export reminder'})).toContainText(
    'Snoozed until'
  );
});

test('the SQL console: a query on the copy, a change refused, a variable and a snippet, saved for everyone, and on a phone only its result', async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  await signUp(page, `console-${browserName}-${Date.now() % 1e7}`);
  const dialog = page.locator('dialog');
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByText('Savings', {exact: true}).click();
  await dialog.getByLabel('Name').fill('Salary account');
  await dialog.getByLabel('Balance on the day you start').fill('50,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();

  await page.goto('/analytics');
  await page.getByRole('link', {name: /^SQL console/}).click();
  await expect(
    page.getByText(/A read-only copy of .*, made just now/)
  ).toBeVisible();
  const box = page.locator('.sql-editor .cm-content');
  await expect(box).toBeVisible();
  await expect(page.locator('.sql-editor .cm-editor')).toHaveCSS(
    'display',
    'flex'
  ); // The CSP did not stop its styles.
  await box.click();
  await page.keyboard.type(
    'select name, balance / 100 as rupees from accounts'
  );
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByText('1 row, in')).toBeVisible();
  await expect(page.getByRole('region', {name: 'The result'})).toContainText(
    'Salary account'
  );
  await expect(page.getByRole('region', {name: 'The result'})).toContainText(
    '50000'
  );
  await page.locator('.sql-side summary', {hasText: 'accounts'}).click();
  await expect(page.locator('.sql-side')).toContainText(
    'Whole minor units: 123450 in INR (minor 2) is ₹1,234.50'
  );
  await expect(page.locator('.sql-side')).toContainText('e.g. Salary account');
  await page.getByRole('button', {name: 'The 20 biggest spends'}).click();
  await page.getByRole('button', {name: 'Run', exact: true}).click();
  await expect(page.getByText('0 rows, in')).toBeVisible();

  await box.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('delete from entries');
  await page.getByRole('button', {name: 'Run', exact: true}).click();
  await expect(page.getByRole('alert')).toContainText('You can only read here');
  await box.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('select 1; select 2');
  await page.getByRole('button', {name: 'Run', exact: true}).click();
  await expect(page.getByRole('alert')).toContainText(
    'One statement at a time'
  );

  await page.getByRole('button', {name: 'New snippet'}).click();
  await dialog.getByLabel('Name').fill('rich');
  await dialog.getByLabel('SQL').fill('balance >= {{min}}');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await expect(dialog).toBeHidden();
  await box.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('select name from accounts where {{snippet: rich}}');
  await page.getByRole('button', {name: 'Run', exact: true}).click();
  await expect(page.getByRole('alert')).toContainText('Give a value for min');
  await page.getByLabel("min's type").selectOption('number');
  await page.getByLabel('min', {exact: true}).fill('100000000');
  await page.getByRole('button', {name: 'Run', exact: true}).click();
  await expect(page.getByText('0 rows, in')).toBeVisible();
  await page.getByLabel('min', {exact: true}).fill('1000');
  await page.getByRole('button', {name: 'Run', exact: true}).click();
  await expect(page.getByText('1 row, in')).toBeVisible();

  await page.getByRole('button', {name: 'Save as a view'}).click();
  await dialog.getByLabel('Name').fill('Rich accounts');
  await dialog.getByText('Everyone', {exact: true}).click();
  await dialog.getByRole('button', {name: 'Save'}).click();
  await expect(
    page.getByRole('heading', {name: 'Rich accounts'})
  ).toBeVisible();
  expect(page.url()).toMatch(/\/analytics\/sql\?view=[0-9a-f]{32}$/);
  await page.goto('/analytics');
  await expect(
    page.getByRole('link', {name: /Rich accounts.*A query/})
  ).toBeVisible();

  await page.setViewportSize({width: 390, height: 844});
  await page.getByRole('link', {name: /Rich accounts/}).click();
  await expect(page.getByText('Made with SQL by you')).toBeVisible();
  await expect(page.locator('.cm-content')).toHaveCount(0);
  await expect(page.getByRole('region', {name: 'The result'})).toContainText(
    'Salary account'
  );
  await page.getByText('Show the SQL').click();
  await expect(page.locator('pre.sql')).toHaveText(
    'select name from accounts where {{snippet: rich}}'
  );
});

test("the command palette: ⌘K in a field, an action that adds to a head, a place by the keys, a recent choice, the Log searched, and the phone's button", async ({
  profile,
  browserName,
}) => {
  const context = await profile();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByRole('link', {name: 'Create an account'}).click();
  // Use letters, not digits, in the username. The search of the Log finds the
  // name of the author. A username that contained "340" found all rows.
  await signUp(
    page,
    `palette-${browserName}-${String(Date.now() % 1e7).replace(/\d/g, d => 'abcdefghij'[Number(d)])}`
  );
  const dialog = page.locator('dialog');
  await page.goto('/books');
  await page.getByRole('button', {name: 'Add an account'}).click();
  await dialog.getByRole('button', {name: 'Change'}).click();
  await dialog.getByLabel('Find a currency').fill('rup');
  await dialog.getByRole('button', {name: /^Indian rupee/}).click();
  await dialog.getByRole('button', {name: 'Use Indian rupee'}).click();
  await dialog.getByText('Savings', {exact: true}).click();
  await dialog.getByLabel('Name').fill('Joint savings');
  await dialog.getByLabel('Balance on the day you start').fill('50,000');
  await dialog.getByRole('button', {name: 'Add account'}).click();
  await expect(dialog).toBeHidden();
  await page.goto('/budget');
  await page.getByRole('button', {name: 'Add a budget head'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByRole('button', {name: 'Start on the 1st'}).click();
  await dialog.getByLabel('Name').fill('Groceries');
  await dialog.getByRole('button', {name: /^Group/}).click();
  await dialog.getByRole('button', {name: 'New group'}).click();
  await dialog.getByLabel('Name').fill('Food');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog.getByLabel('A month').fill('12,000');
  await dialog.getByRole('button', {name: 'Add budget head'}).click();
  await expect(page.getByRole('heading', {name: 'Groceries'})).toBeVisible();

  // ⌘K works in a field (6a). Text that you type removes items from the list.
  // The actions are first, and the match has a line below it. Enter does the
  // first item.
  await page.goto('/');
  await page.locator('#log-search').click();
  await page.keyboard.press('ControlOrMeta+k');
  const find = dialog.getByRole('combobox', {
    name: 'Search for an action, a place or a view',
  });
  await expect(find).toBeFocused();
  await find.fill('groc');
  const first = dialog.getByRole('option').first();
  await expect(first).toHaveText(/Add spend to Groceries/);
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await expect(first.locator('u')).toHaveText('Groc');
  await expect(
    dialog.getByRole('option', {name: /^Groceries\s*Budget head, Food/})
  ).toBeVisible();
  await expect(
    dialog.getByRole('option', {name: /^Trends: Groceries/})
  ).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(
    dialog
      .getByRole('radiogroup', {name: 'Budget head'})
      .getByRole('radio', {name: 'Groceries'})
  ).toBeChecked();
  await dialog.getByLabel('Amount').fill('340');
  await dialog.getByRole('button', {name: 'Save spend'}).click();
  await expect(dialog).toBeHidden();

  // Use ↓ to select a place, and Enter to open it. ⌘K does not open over a
  // sheet.
  await page.keyboard.press('ControlOrMeta+k');
  await find.fill('savings');
  const savings = dialog.getByRole('option', {
    name: /^Joint savings\s*Account/,
  });
  // The palette reads the places when it opens. Push ↓ only after the place
  // shows.
  await expect(savings).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(savings).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/books\/[0-9a-f]{32}$/);
  await page
    .getByRole('button', {name: /^Add/})
    .locator('visible=true')
    .first()
    .click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(find).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // Before you type, the list shows the recent choice. The app keeps it by its
  // ID, never by its name (4a). Then the palette searches the Log for the text
  // that you type (3a).
  await page.keyboard.press('ControlOrMeta+k');
  await expect(dialog.getByRole('option').first()).toHaveText(
    /^\s*Joint savings/
  );
  const kept = await page.evaluate(() =>
    Object.entries(localStorage)
      .filter(([k]) => k.startsWith('palette:'))
      .map(([, v]) => v)
      .join('')
  );
  expect(kept).toContain('account:');
  expect(kept).not.toMatch(/Joint|Groceries/);
  await find.fill('340');
  await dialog.getByRole('option', {name: 'Search the Log for "340"'}).click();
  await expect(page.locator('#log-search')).toHaveValue('340');
  await expect(page.locator('.log-row', {hasText: 'Groceries'})).toHaveCount(1);

  // On a phone, the search button at the top opens the command palette in
  // full screen.
  await page.setViewportSize({width: 390, height: 844});
  await page.getByRole('button', {name: 'Search', exact: true}).click();
  await find.fill('budget');
  await expect(
    dialog.getByRole('option', {name: /^Budget\s*Screen/})
  ).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box?.height).toBeGreaterThan(800);
  await dialog.getByRole('button', {name: 'Cancel'}).click();
  await expect(dialog).toBeHidden();
});

declare const tallybound: {
  call: (method: string, ...args: unknown[]) => Promise<unknown>;
};
/**
 * Call a method of the engine through the `tallybound` handle of the page.
 *
 * @param page - The page.
 * @param method - The name of the method.
 * @param args - The arguments for the method.
 * @returns The value that the method gives.
 */
const engine = (page: Page, method: string, ...args: unknown[]) =>
  page.evaluate(([m, a]) => tallybound.call(m, ...a), [method, args] as const);

test('snapshots: a new device says how much of the saved copy it has downloaded, then shows the books', async ({
  profile,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    "holding back a worker's download is Chromium's"
  ); // The line shows only during the download.
  const laptop = await (await profile()).newPage();
  await laptop.goto('/');
  await laptop.waitForFunction(() => typeof tallybound !== 'undefined');
  const username = `snapshot-${browserName}-${Date.now() % 1e7}`;
  await engine(laptop, 'signUp', {
    username,
    password: PASSWORD,
    deviceName: 'Laptop',
    recoveryCode: await engine(laptop, 'newRecoveryCode'),
  });
  const ws = readers.str(
    readers.listOf(await engine(laptop, 'listWorkspaces'), readers.rec)[0].id
  );
  const day = '2026-01-01';
  await engine(laptop, 'setMainCurrency', ws, 'INR');
  const account = await engine(laptop, 'addAccount', ws, {
    name: 'Joint savings',
    type: 'savings',
    currency: 'INR',
    opening: 100000000,
    opened: day,
  });
  await engine(laptop, 'setMonthDay', ws, 1);
  const head = await engine(laptop, 'addHead', ws, {
    name: 'Groceries',
    group: await engine(laptop, 'addGroup', ws, 'Food', 'red'),
    currency: 'INR',
    kind: 'monthly',
    amount: 800000,
    from: day,
  });
  const entries = Array.from({length: 520}, (slot, i) => ({
    type: 'spend',
    fields: {account, head, amount: 1000 + i, date: day, note: `Row ${i}`},
  }));
  let done: unknown = readers.rec(
    await engine(laptop, 'saveImport', ws, {
      accounts: [account],
      entries,
      joins: [],
    })
  ).done;
  while (!done) done = await engine(laptop, 'drain', ws);
  const id = `${ws.slice(0, 8)}-${ws.slice(8, 12)}-${ws.slice(12, 16)}-${ws.slice(16, 20)}-${ws.slice(20)}`;
  await expect
    .poll(
      async () =>
        (
          await (
            await laptop.request.get(`/api/v1/workspaces/${id}/snapshots`)
          ).json()
        ).snapshot?.seq ?? 0,
      {timeout: 60_000}
    )
    .toBeGreaterThan(500);

  const phoneContext = await profile();
  await phoneContext.route(
    /\/api\/v1\/workspaces\/[0-9a-f-]+\/snapshots\/\d+$/,
    async route => {
      // This interval lets a person read the line.
      await new Promise(r => setTimeout(r, 4000));
      await route.continue();
    }
  );
  const phone = await phoneContext.newPage();
  await phone.goto('/');
  await phone.waitForFunction(() => typeof tallybound !== 'undefined');
  const signingIn = engine(phone, 'signIn', {
    username,
    password: PASSWORD,
    deviceName: 'Phone',
  });
  await expect(phone.locator('.notice')).toContainText(
    /Downloading a saved copy of .+: 0\.0 of \d+\.\d MB/,
    {timeout: 30_000}
  );
  expect(await signingIn).toBe('ready');
  await expect(phone.locator('.notice', {hasText: 'Downloading'})).toHaveCount(
    0
  );
  await phone.goto('/books');
  await expect(phone.getByText('Joint savings')).toBeVisible();
});

test("snapshots: Backups' saved copy, and Check this workspace matching the log", async ({
  profile,
  browserName,
}) => {
  const page = await (await profile()).newPage();
  await page.goto('/');
  await page.waitForFunction(() => typeof tallybound !== 'undefined');
  await engine(page, 'signUp', {
    username: `check-${browserName}-${Date.now() % 1e7}`,
    password: PASSWORD,
    deviceName: 'Laptop',
    recoveryCode: await engine(page, 'newRecoveryCode'),
  });
  await page.goto('/settings/backups');
  /**
   * Find a row of the backups page by its label.
   *
   * @param label - A part of the label.
   * @returns The row.
   */
  const kv = (label: string) => page.locator('.kv', {hasText: label});
  await expect(page.locator('p.day', {hasText: 'Saved copy'})).toBeVisible();
  await expect(kv('On the server')).toContainText('None yet');
  await expect(kv("'s copy")).toContainText('Built from the log');
  await expect(kv('Last checked')).toContainText('Not yet');
  await page.getByRole('button', {name: 'Check this workspace'}).click();
  await expect(kv('Last checked')).toContainText('it was the same as the log', {
    timeout: 30_000,
  });
  await expect(
    page.getByText('this laptop also does it once a month')
  ).toBeVisible();
});
