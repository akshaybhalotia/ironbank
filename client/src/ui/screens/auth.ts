// The screens for a user who is signed out.
// They are the landing page, the sign-up in 3 steps, and the sign-in.
// A screen to sign in with a reset link is also here.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {
  call,
  deviceName,
  deviceWord,
  error,
  screenState,
  showToggle,
} from '../util.ts';
import {strength, type Strength} from '../lazy.ts';
import {passkeysWork, usePasskey} from '../passkey.ts';
import {
  codeGroups,
  groupsMatch,
  pickGroups,
  usernameProblem,
} from '../words.ts';
import * as readers from '../../check.ts';

/**
 * The state of the signed-out screens.
 *
 * It holds the strength of the password, the steps of the sign-up, and a reset
 * link.
 */
type AuthState = {
  strength?: Strength;
  typed?: string;
  show?: boolean;
  step?: number;
  account?: {username: string; password: string; deviceName: string};
  code?: string;
  copied?: boolean;
  ask?: number[];
  signingUp?: boolean;
  link?: string;
};
const state = screenState<AuthState>(() => ({}));

/**
 * Read a text field of a form.
 *
 * @param form - The values of the form.
 * @param name - The name of the field.
 * @returns The text in the field.
 * @throws Malformed if the form does not have text for the name.
 */
const field = (form: FormData, name: string): string =>
  readers.str(form.get(name), name);

const KEPT = 'tallybound.link';

/**
 * Keep a join link or a pairing link that the user opened while signed out or
 * locked.
 *
 * The app keeps the link for this tab. It opens the link when the app is
 * ready. The secret stays in the `#fragment`. Browsers do not send the
 * fragment to the server.
 */
export function keepLink(): void {
  if (!/^\/(join\/|pair$)/.test(location.pathname)) return;
  try {
    sessionStorage.setItem(KEPT, location.pathname + location.hash);
  } catch {
    // If this fails, this tab can still open the link again.
  }
}

/**
 * Get the link that this tab keeps, and remove it.
 *
 * @returns The path and the fragment of the link. The value is `null` if there
 *   is no link, or if the browser does not let the app read the storage.
 */
export function takeLink(): string | null {
  try {
    const link = sessionStorage.getItem(KEPT);
    sessionStorage.removeItem(KEPT);
    return link;
  } catch {
    return null;
  }
}

/**
 * Tell if this tab keeps a link.
 *
 * @returns `true` if the tab keeps a link. `false` if not, or if the browser
 *   does not let the app read the storage.
 */
const kept = (): boolean => {
  try {
    return sessionStorage.getItem(KEPT) !== null;
  } catch {
    return false;
  }
};

/**
 * Show the top bar of a signed-out screen.
 *
 * @param right - The item on the right side. The default is the host.
 * @returns The top bar.
 */
export function top(
  right: TemplateResult | string = location.host
): TemplateResult {
  return html`<div class="solo-top"><a class="mark" href="/"><ib-logo name="mark"></ib-logo>Tallybound</a>${typeof right === 'string' ? html`<span class="dim">${right}</span>` : right}</div>`;
}

/**
 * Show the signed-out screen for the path.
 *
 * At `/`, the landing page comes first if the status of the app is
 * `signed_out`. But this does not occur in these conditions:
 * - The app signed out the user for a cause.
 * - The setup turns off the landing page.
 * - This tab keeps a link.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function signedOut(app: App): TemplateResult {
  if (app.path === '/signup') return signUp(app);
  if (app.path === '/reset-signin') return resetSignIn(app);
  const landingFirst =
    app.path === '/' &&
    app.status === 'signed_out' &&
    !app.signedOutBecause &&
    app.setup.landing !== false &&
    !kept();
  return landingFirst ? landing(app) : signIn(app);
}

// --- the landing page ------------------------------------------------------------------------------------------

// What the app does, grouped by the tasks that people come to do.
// `PROMISES` tells why it is safe to keep money in Tallybound.
const FEATURES: Array<[icon: string, title: string, text: string]> = [
  [
    'tab-budget',
    'Plan the month',
    'Budget heads that are monthly, yearly, every few years or that save toward a target. Each gets its share when the month starts. Plan next month in a draft, see the year ahead, and try what-ifs before anything changes.',
  ],
  [
    'tab-log',
    'Log it as it happens',
    "Spends, refunds, transfers and income in a few taps, or from the command palette (⌘K or Ctrl K). Entries that repeat post by themselves or wait for your yes. Import a bank's CSV: Tallybound reads it on your device and never uploads it.",
  ],
  [
    'cash',
    'Share it with your household',
    "Each member's share of the household's budget lands in their own books. Record what one paid for another and see who owes whom. Roles decide who adds, plans or only looks, and every change keeps its history, ready to restore.",
  ],
  [
    'tab-books',
    'Every account, in any currency',
    'Bank accounts, cards and loans. Cards know their statement and due days. Loans calculate the principal and interest of each EMI. Reconcile against a statement and see how far apart you are, with the likely cause.',
  ],
  [
    'tab-analytics',
    'See where it went',
    "Every budget head month by month, pivots by tag, account or person, and saved views to open again. On a laptop, an SQL console for your own questions. Small stickers when you keep to the month's pace.",
  ],
  [
    'bell',
    'Reminders that keep quiet',
    'An alert on the day an entry waits for your yes, the day before one posts by itself, and before an EMI falls due. Alerts never name anyone or say an amount: the server cannot read them.',
  ],
];
const PROMISES: Array<[title: string, text: string]> = [
  [
    'Only your devices can read it',
    'Tallybound locks your spends, budgets and notes on your phone or laptop. This server keeps them but cannot open them.',
  ],
  [
    'Works offline',
    'Log a spend with no signal. It syncs when you are online again.',
  ],
  [
    'No reset that opens your data',
    'Sign in with a password or a passkey. To add a device, approve it from a device that you have. A recovery code lets you sign in again, and nobody else can do that.',
  ],
  [
    'Take it all with you',
    'Export a workspace as CSV files, as JSON with its history, or as a database for any SQL tool, all made on your device.',
  ],
  [
    'Check the code that runs',
    'Each release has a reproducible build and a signature. Before the app moves to an update, it makes sure that the update is a published release.',
  ],
  [
    'Free and open source',
    'Anyone can read the code, or run a copy on their own server.',
  ],
];

/**
 * Show the landing page.
 *
 * @param app - The app.
 * @returns The page.
 */
function landing(app: App): TemplateResult {
  const join = app.setup.signups_open
    ? html`<a class="pill" href="/signup">Create an account</a>`
    : nothing;
  return html`<div class="solo wide">
    ${top(html`<a class="link top-link" href="/signin">Sign in</a>`)}
    <div class="hero">
      <div>
        <h1>A money diary for your household</h1>
        <p class="lede">Plan each month's money into budget heads and log spends as they happen. Share a budget with the people you live with, and see who owes whom. Tallybound encrypts it on your own devices before it gets to this server.</p>
        ${join === nothing ? nothing : html`<div class="actions">${join}</div>`}
      </div>
      <div class="sample" aria-hidden="true">
        <p class="day">Today, 7 Dec</p>
        <div class="entry"><span class="ico"><ib-icon name="cart"></ib-icon></span><span><span class="what">Groceries</span><span class="meta">Joint savings</span></span><span class="amt">₹1,250.00</span></div>
        <div class="entry"><span class="ico"><ib-icon name="car"></ib-icon></span><span><span class="what">Cabs</span><span class="meta">Partner's card</span></span><span class="amt">₹340.00</span></div>
        <div class="entry"><span class="ico"><ib-icon name="bolt"></ib-icon></span><span><span class="what">Electricity</span><span class="meta">November bill</span></span><span class="amt">₹1,900.00</span></div>
        <span class="stamp">Balanced<small>7 Dec 2026</small></span>
      </div>
    </div>
    <section class="features" aria-labelledby="what-it-does">
      <h2 class="section" id="what-it-does">What it does</h2>
      <div class="grid">${FEATURES.map(([icon, title, text]) => html`<div class="feature"><span class="ico"><ib-icon name=${icon}></ib-icon></span><h3>${title}</h3><p>${text}</p></div>`)}</div>
    </section>
    <section class="points" aria-labelledby="yours">
      <h2 class="section" id="yours">Yours, and only yours</h2>
      <div class="grid">${PROMISES.map(([title, text]) => html`<div><h3>${title}</h3><p>${text}</p></div>`)}</div>
    </section>
    <div class="actions closing">${app.setup.signups_open ? html`<a class="pill" href="/signup">Start your money diary</a>` : nothing}<a class="pill ${app.setup.signups_open ? 'quiet' : ''}" href="/signin">I already have an account</a></div>
    <p class="foot">This copy of Tallybound runs on ${location.host}, set up by whoever owns that address. <a class="link" href="https://github.com/akshaybhalotia/tallybound">About tallybound</a></p>
  </div>`;
}

// --- a new password, with its strength ---------------------------------------------------------------------------

/**
 * Show a field for a new password, with its strength.
 *
 * @param app - The app.
 * @param label - The label of the field.
 * @returns The field.
 */
function passwordField(app: App, label: string): TemplateResult {
  const v = state(app);
  const s = v.strength;
  /**
   * Calculate the strength of the typed password, and show it.
   *
   * The field shows the result only if the user did not type more text while
   * the app calculated the strength.
   *
   * @param e - The input event.
   * @throws Malformed if the target of the event is not a form field.
   */
  const check = async (e: Event) => {
    const value = readers.fieldValue(e.target);
    v.typed = value;
    const result = value ? await strength(value) : undefined;
    if (v.typed === value) {
      v.strength = result;
      app.requestUpdate();
    }
  };
  return html`<label class="field"><span>${label}</span>
    <span class="line"><input name="password" type=${v.show ? 'text' : 'password'} autocomplete="new-password" required @input=${check}>
      ${showToggle(v, app)}</span>
    ${
      s
        ? html`<span class="meter ${s.strong ? '' : 'weak'}" aria-hidden="true">${[0, 1, 2, 3].map(i => html`<i class=${i < Math.max(1, s.score) ? 'on' : ''}></i>`)}</span>
      <span class="strength" role="status">${s.line}</span>`
        : nothing
    }
  </label>`;
}

// --- sign-up -----------------------------------------------------------------------------------------------------

/**
 * Show the sign-up screen for the current step.
 *
 * Step 1 asks for the username, the password and a name for this device. If
 * sign-up is closed, the screen tells the user.
 *
 * @param app - The app.
 * @returns The screen.
 */
function signUp(app: App): TemplateResult {
  const v = state(app);
  if (!app.setup.signups_open) return closed();
  if (v.step === 2) return yourCode(app);
  if (v.step === 3) return checkCode(app);
  /**
   * Check step 1, get a recovery code, and go to step 2.
   *
   * @param e - The submit event of the form.
   * @throws Malformed if the target of the event is not a form.
   */
  const next = (e: SubmitEvent) => {
    e.preventDefault();
    const form = new FormData(readers.elementOf(e.target, HTMLFormElement));
    const username = field(form, 'username').trim().toLowerCase();
    const password = field(form, 'password');
    const name = field(form, 'deviceName').trim();
    void app.run(async () => {
      if (usernameProblem(username)) throw new Error(usernameProblem(username));
      if (!(await strength(password)).strong)
        throw new Error(
          'That password is too easy to guess. Add another word or two'
        );
      if (!name || name.length > 60)
        throw new Error(
          `Give this ${deviceWord()} a name, up to 60 characters`
        );
      v.account = {username, password, deviceName: name};
      v.code ??= await call('newRecoveryCode');
      v.step = 2;
    });
  };
  return html`<div class="solo">
    ${top(html`<a class="link top-link" href="/signin">Sign in</a>`)}
    <h1 class="title">Create your account</h1>
    <p class="lede">On ${location.host}</p>
    <form @submit=${next} novalidate>
      <div class="group">
        <label class="field"><span>Username</span><input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required .value=${v.account?.username ?? ''}></label>
        ${passwordField(app, 'Password')}
        <label class="field"><span>Name for this ${deviceWord()}</span><input name="deviceName" required .value=${v.account?.deviceName ?? deviceName()}></label>
      </div>
      <p class="help">Your password never leaves this ${deviceWord()}. Nobody can reset it and open your data, not even the person who runs this server. The recovery code on the next page is for that.</p>
      ${error(app.error)}
      <button class="pill wide" ?disabled=${app.busy}>Next</button>
    </form>
  </div>`;
}

/**
 * Show that sign-up is closed.
 *
 * @returns The screen.
 */
function closed(): TemplateResult {
  return html`<div class="solo">
    ${top(html`<a class="link top-link" href="/signin">Sign in</a>`)}
    <h1 class="title">Sign-up is closed</h1>
    <p class="lede">Whoever runs ${location.host} closed sign-up. Ask them to open it. Or, ask a member for an invite.</p>
  </div>`;
}

/**
 * Show step 2 of the sign-up: the recovery code.
 *
 * @param app - The app.
 * @returns The screen.
 * @throws Malformed if there is no recovery code.
 */
function yourCode(app: App): TemplateResult {
  const v = state(app);
  const code = readers.str(v.code);
  /** Copy the recovery code to the clipboard, and show if the copy worked. */
  const copy = async () => {
    await navigator.clipboard.writeText(code).then(
      () => (v.copied = true),
      () => (v.copied = false)
    );
    app.requestUpdate();
  };
  /** Save the recovery code as a text file on the device. */
  const file = () => {
    const text = `Tallybound recovery code for ${v.account?.username} on ${location.host}\n\n${code}\n`;
    const a = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(new Blob([text], {type: 'text/plain'})),
      download: 'tallybound-recovery-code.txt',
    });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  /**
   * Go to step 3, but only if the user ticked the box for a saved code.
   *
   * @param e - The submit event of the form.
   * @throws Malformed if the target of the event is not a form, or if its field
   *   "saved" is not an input.
   */
  const next = (e: SubmitEvent) => {
    e.preventDefault();
    if (
      !readers.elementOf(
        readers
          .elementOf(e.target, HTMLFormElement)
          .elements.namedItem('saved'),
        HTMLInputElement
      ).checked
    ) {
      app.error = 'Save the code, then tick the box.';
      app.requestUpdate();
      return;
    }
    Object.assign(v, {step: 3, ask: pickGroups()});
    app.error = '';
    app.requestUpdate();
  };
  return html`<div class="solo">
    ${top(
      html`<button class="link top-link" @click=${() => {
        v.step = 1;
        app.requestUpdate();
      }}>Back</button>`
    )}
    <p class="steps">2 of 3</p>
    <h1 class="title">Your recovery code</h1>
    <p class="lede">If you forget your password and have no other device, this code is the only way back to your data.</p>
    <div class="code" aria-label="Recovery code">${codeGroups(code).map((g, i) => html`<b>${g}<small>${i + 1}</small></b>`)}</div>
    <div class="actions"><button class="pill quiet" type="button" @click=${copy}>${v.copied ? 'Copied' : 'Copy'}</button><button class="pill quiet" type="button" @click=${file}>Save as a file</button></div>
    <form @submit=${next} novalidate>
      <label class="check"><input type="checkbox" name="saved"><i></i><span>I saved it in a safe place, for example in a password manager or on paper</span></label>
      ${error(app.error)}
      <button class="pill wide">Next</button>
    </form>
    <p class="note">You can see it again later, in Settings.</p>
  </div>`;
}

/**
 * Show step 3 of the sign-up, which checks the recovery code.
 *
 * @param app - The app.
 * @returns The screen.
 * @throws Malformed if there is no recovery code.
 */
function checkCode(app: App): TemplateResult {
  const v = state(app);
  const code = readers.str(v.code);
  /**
   * Check the groups of the recovery code, and make the account.
   *
   * @param e - The submit event of the form.
   * @throws Malformed if the target of the event is not a form.
   */
  const finish = (e: SubmitEvent) => {
    e.preventDefault();
    const form = new FormData(readers.elementOf(e.target, HTMLFormElement));
    const ask = v.ask ?? [];
    const account = v.account;
    void app.run(async () => {
      if (
        !groupsMatch(
          code,
          ask,
          ask.map(i => field(form, `g${i}`))
        )
      )
        throw new Error(
          'Those groups do not match the code. Check them, or show the code again'
        );
      if (!account) throw new readers.Malformed('account: missing');
      v.signingUp = true;
      await call('signUp', {...account, recoveryCode: code});
    });
  };
  return html`<div class="solo">
    ${top(
      html`<button class="link top-link" @click=${() => {
        v.step = 2;
        app.requestUpdate();
      }}>Back</button>`
    )}
    <p class="steps">3 of 3</p>
    <h1 class="title">Check your code</h1>
    <p class="lede">Type two groups from your recovery code, to make sure that you saved it.</p>
    <form @submit=${finish} novalidate>
      <div class="code-pick">${(v.ask ?? []).map(i => html`<label class="code-label">Group ${i + 1}<input class="code-in" name="g${i}" maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" required></label>`)}</div>
      ${error(app.error)}
      <button class="pill wide" ?disabled=${app.busy}>${app.busy ? 'Making your account…' : 'Finish'}</button>
    </form>
    <p class="centre"><button class="link" type="button" @click=${() => {
      v.step = 2;
      app.requestUpdate();
    }}>Show the code again</button></p>
  </div>`;
}

// --- sign-in -----------------------------------------------------------------------------------------------------

/**
 * Show the sign-in screen.
 *
 * @param app - The app.
 * @returns The screen.
 */
function signIn(app: App): TemplateResult {
  const v = state(app);
  const because =
    app.signedOutBecause === 'expired'
      ? `Tallybound signed you out after a long time away. The data on this ${deviceWord()} stays.`
      : app.signedOutBecause === 'revoked'
        ? `You signed out this ${deviceWord()} from another of your devices, and Tallybound erased what was saved on it.`
        : kept()
          ? 'Sign in, or create an account, to continue with the link that you opened.'
          : '';
  /**
   * Sign in with the username and the password.
   *
   * @param e - The submit event of the form.
   * @throws Malformed if the target of the event is not a form.
   */
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const form = new FormData(readers.elementOf(e.target, HTMLFormElement));
    void app.run(async () => {
      app.signedOutBecause = '';
      await call('signIn', {
        username: field(form, 'username'),
        password: field(form, 'password'),
        deviceName: deviceName(),
      });
    });
  };
  /**
   * Open the sheet that tells what to do if the user forgot the password.
   *
   * @returns `undefined`.
   */
  const forgot = () =>
    app.openSheet(
      () => html`<h2 class="title small">Forgot your password?</h2>
      <p>Your password locks your data, so nobody can reset it and open your data for you. You can get access again in two ways:</p>
      <p><b>A passkey,</b> if you added one: sign in with it, then set a new password in Settings.</p>
      <p><b>A reset link</b> from the person who runs ${location.host}. It signs you in with a new password. Then another of your devices, or your recovery code, unlocks your data.</p>
      <div class="actions"><button class="pill" @click=${() => app.closeSheet()}>OK</button></div>`
    );
  return html`<div class="solo">
    ${top()}
    <h1 class="title">Sign in</h1>
    ${because ? html`<p class="lede">${because}</p>` : nothing}
    <form @submit=${submit} novalidate>
      <div class="group">
        <label class="field"><span>Username</span><input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
        <label class="field"><span>Password</span><span class="line"><input name="password" type=${v.show ? 'text' : 'password'} autocomplete="current-password" required>
          ${showToggle(v, app)}</span></label>
      </div>
      ${error(app.error)}
      <button class="pill wide" ?disabled=${app.busy}>${app.busy ? 'Signing in…' : 'Sign in'}</button>
      ${passkeysWork() ? html`<button type="button" class="pill quiet wide" ?disabled=${app.busy} @click=${() => passkeySignIn(app)}><ib-icon name="key"></ib-icon>Sign in with a passkey</button>` : nothing}
    </form>
    <p class="centre"><button class="link" type="button" @click=${forgot}>Forgot your password?</button></p>
    ${app.setup.signups_open ? html`<p class="note">New here? <a class="link" href="/signup">Create an account</a></p>` : nothing}
  </div>`;
}

/**
 * Sign in with a passkey.
 *
 * @param app - The app.
 */
function passkeySignIn(app: App): void {
  void app.run(async () => {
    app.signedOutBecause = '';
    const credential = await usePasskey(await call('passkeyOptions', 'signin'));
    await call('signInWithPasskey', credential, deviceName());
  });
}

// --- a reset link from the server's admin --------------------------------------------------------------------------

/**
 * Show the screen that signs in with a reset link and a new password.
 *
 * @param app - The app.
 * @returns The screen.
 */
function resetSignIn(app: App): TemplateResult {
  const v = state(app);
  const link = (v.link ??= location.href);
  // Remove the token from the address bar.
  if (location.hash) history.replaceState(null, '', '/reset-signin');
  /**
   * Check the new password, and sign in with the reset link.
   *
   * @param e - The submit event of the form.
   * @throws Malformed if the target of the event is not a form.
   */
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const form = new FormData(readers.elementOf(e.target, HTMLFormElement));
    const password = field(form, 'password');
    void app.run(async () => {
      if (!(await strength(password)).strong)
        throw new Error(
          'That password is too easy to guess. Add another word or two'
        );
      await call('resetSignIn', {
        link,
        password,
        deviceName: field(form, 'deviceName').trim() || deviceName(),
      });
    });
  };
  return html`<div class="solo">
    ${top()}
    <h1 class="title">Choose a new password</h1>
    <p class="lede">Whoever runs ${location.host} made this link for you. It works once.</p>
    <form @submit=${submit} novalidate>
      <div class="group">
        ${passwordField(app, 'New password')}
        <label class="field"><span>Name for this ${deviceWord()}</span><input name="deviceName" required .value=${deviceName()}></label>
      </div>
      <p class="help">Your data stays locked until you approve this ${deviceWord()} from another of your devices, or use your recovery code. After that, this password unlocks it too.</p>
      ${error(app.error)}
      <button class="pill wide" ?disabled=${app.busy}>Set password and sign in</button>
    </form>
  </div>`;
}
