// The app lock. It is an optional lock of the screen on this device.
// It uses a 6-digit PIN, or a face or fingerprint through a passkey for it.
// It covers the app when the app opens and after time away.
// It does not encrypt data. The lock of the device keeps the data on the
// device safe, and Settings tells the user this.
// After 5 incorrect PINs, the user must use the password of the account.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {
  call,
  deviceWord,
  error,
  saved,
  screenState,
  sentence,
  showToggle,
} from '../util.ts';
import {assertionOk, b64, pinHash, unb64} from '../pin.ts';
import * as readers from '../../check.ts';

type Lock = {
  salt: string;
  hash: string;
  after: number;
  wrong: number;
  credential?: string;
  publicKey?: string;
};

/**
 * The state of the locked screen: the PIN that the user typed until now, and
 * the result of the tries.
 */
type Unlocking = {
  pin: string;
  triedPasskey?: boolean;
  checking?: boolean;
  wrong?: number;
  show?: boolean;
};
/**
 * The state for a new PIN. The user types it one time, and then again.
 * The two must be the same.
 */
type Choosing = {pin: string; first?: string; mismatch?: boolean};
const state = screenState<{lock?: Unlocking; choosing?: Choosing}>(() => ({}));

const MAX_WRONG = 5;

/**
 * Read the lock as this device saved it.
 *
 * @param v - The value from storage, after the parse.
 * @returns The lock, or `null` if there is no lock.
 * @throws Malformed if the value is not a lock.
 */
function readLock(v: unknown): Lock | null {
  if (v === null) return null;
  const r = readers.rec(v, 'lock');
  const optStr = readers.opt(readers.str);
  return {
    salt: readers.str(r.salt, 'salt'),
    hash: readers.str(r.hash, 'hash'),
    after: readers.num(r.after, 'after'),
    wrong: readers.num(r.wrong, 'wrong'),
    credential: optStr(r.credential, 'credential'),
    publicKey: optStr(r.publicKey, 'publicKey'),
  };
}

/**
 * Read the setting of the lock on this device.
 *
 * @returns The lock, or `null` if there is no lock or the value is not a lock.
 */
export function lockSetting(): Lock | null {
  try {
    return readLock(JSON.parse(saved.get('lock') ?? 'null'));
  } catch {
    return null;
  }
}

/**
 * Keep the setting of the lock on this device, or remove it.
 *
 * @param lock - The lock, or `null` to remove it.
 */
function store(lock: Lock | null): void {
  saved.set('lock', lock ? JSON.stringify(lock) : null);
}

// --- The time when the app locks --------------------------------------------

let hiddenAt = 0;

/**
 * Lock the app when it opens and when it comes back after `after` minutes away.
 *
 * @param app - The app.
 */
export function watchLock(app: App): void {
  if (lockSetting()) app.locked = true;
  document.addEventListener('visibilitychange', () => {
    const lock = lockSetting();
    if (document.hidden) hiddenAt = Date.now();
    else if (lock && hiddenAt && Date.now() - hiddenAt > lock.after * 60000) {
      app.locked = true;
      app.letGo(true);
      app.requestUpdate();
    }
  });
}

// --- The locked screen -------------------------------------------------------

/**
 * Show the locked screen.
 *
 * After 5 incorrect PINs, the screen asks for the password. If the lock
 * has a passkey, the screen tries the passkey one time first.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function lockedScreen(app: App): TemplateResult {
  const lock = lockSetting()!;
  const s = state(app);
  const v = (s.lock ??= {pin: ''});
  if (lock.wrong >= MAX_WRONG) return passwordInstead(app, v);
  if (lock.credential && !v.triedPasskey) {
    v.triedPasskey = true;
    void passkeyUnlock(app, lock);
  }
  /**
   * Add a digit to the PIN, or remove the last digit.
   *
   * When the PIN has 6 digits, the function checks it.
   *
   * @param k - A digit, or "del" to remove the last digit.
   */
  const press = async (k: string) => {
    if (v.checking) return; // One try at a time, and each try counts.
    if (k === 'del') v.pin = v.pin.slice(0, -1);
    else if (v.pin.length < 6) v.pin += k;
    app.requestUpdate();
    if (v.pin.length < 6) return;
    const now = lockSetting()!;
    if (now.wrong >= MAX_WRONG) {
      // A different tab used the last try (review A.9).
      app.requestUpdate();
      return;
    }
    v.checking = true;
    // Count the try before the check. If the PIN is correct, clear the count.
    store({...now, wrong: now.wrong + 1});
    try {
      if ((await pinHash(v.pin, unb64(now.salt))) === now.hash) {
        store({...lockSetting()!, wrong: 0});
        unlock(app);
      } else {
        v.pin = '';
        v.wrong = MAX_WRONG - now.wrong - 1;
        app.requestUpdate();
      }
    } finally {
      v.checking = false;
    }
  };
  return html`<div class="solo centre">
    <div class="solo-top"><span class="mark"><ib-logo name="mark"></ib-logo>Tallybound</span><ib-icon name="lock"></ib-icon></div>
    <h1 class="title">Locked</h1>
    <p class="lede">Enter your PIN.</p>
    ${pad(v.pin, press, lock.credential ? () => passkeyUnlock(app, lock) : undefined)}
    ${v.wrong ? html`<p class="error" role="alert">Wrong PIN. ${v.wrong === 1 ? '1 try' : `${v.wrong} tries`} left, then your password.</p>` : nothing}
  </div>`;
}

/**
 * Remove the lock from the screen.
 *
 * @param app - The app.
 */
function unlock(app: App): void {
  app.locked = false;
  state(app).lock = undefined;
  app.requestUpdate();
}

/**
 * Show six dots and a number pad.
 *
 * The user can also type the digits on a keyboard.
 *
 * @param pin - The digits that the user typed.
 * @param press - The function that gets each key.
 * @param passkey - The function that tries the passkey, if the lock has one.
 * @returns The dots and the pad.
 */
function pad(
  pin: string,
  press: (k: string) => unknown,
  passkey?: () => unknown
): TemplateResult {
  /**
   * Send a digit or Backspace from the keyboard to `press`.
   *
   * @param e - The keyboard event.
   */
  const typed = (e: KeyboardEvent) => {
    if (/^[0-9]$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('del');
  };
  return html`<div class="pin" role="img" aria-label="${pin.length} of 6 digits">${[...Array(6).keys()].map(i => html`<i class=${i < pin.length ? 'on' : ''}></i>`)}</div>
    <div class="keys" @keydown=${typed}>${['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(k => html`<button type="button" @click=${() => press(k)}>${k}</button>`)}
      ${passkey ? html`<button type="button" class="plain" aria-label="Use face or fingerprint" @click=${passkey}><ib-icon name="key"></ib-icon></button>` : html`<span></span>`}
      <button type="button" @click=${() => press('0')}>0</button><button type="button" class="plain" @click=${() => press('del')}>Delete</button></div>`;
}

/**
 * Show the screen that asks for the password of the account.
 *
 * The screen comes after 5 incorrect PINs.
 *
 * @param app - The app.
 * @param v - The state of the locked screen.
 * @returns The screen.
 */
function passwordInstead(app: App, v: Unlocking): TemplateResult {
  /**
   * Check the password, then open Settings → App lock to select a new PIN.
   *
   * @param e - The submit event.
   * @throws Malformed if the target of the event is not a form, or if the form
   *   does not have text for the password.
   */
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const password = readers.str(
      new FormData(readers.elementOf(e.target, HTMLFormElement)).get(
        'password'
      ),
      'password'
    );
    void app.run(async () => {
      await call('reauth', password);
      store({...lockSetting()!, wrong: 0});
      unlock(app);
      app.go('/settings/lock');
      // A new PIN comes next. The setting for face or fingerprint stays.
      state(app).choosing = {pin: ''};
      app.requestUpdate();
    });
  };
  return html`<div class="solo">
    <div class="solo-top"><span class="mark"><ib-logo name="mark"></ib-logo>Tallybound</span><ib-icon name="lock"></ib-icon></div>
    <h1 class="title">Enter your password</h1>
    <p class="lede">That was 5 wrong PINs. Your account password unlocks the app instead.</p>
    <form @submit=${submit} novalidate>
      <div class="group"><label class="field"><span>Password for ${app.me?.username}</span><span class="line"><input name="password" type=${v.show ? 'text' : 'password'} autocomplete="current-password" required autofocus>
        ${showToggle(v, app)}</span></label></div>
      ${error(app.error)}
      <button class="pill wide" ?disabled=${app.busy}>Unlock</button>
    </form>
    <p class="note">Then, you choose a new PIN. Tallybound must have a connection to check the password.</p>
  </div>`;
}

// --- Face or fingerprint: a passkey for the lock, checked on this device -----

/**
 * Open the lock with the passkey of the lock.
 *
 * @param app - The app.
 * @param lock - The setting of the lock.
 */
async function passkeyUnlock(app: App, lock: Lock): Promise<void> {
  try {
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const got = await navigator.credentials.get({
      publicKey: {
        challenge,
        allowCredentials: [{type: 'public-key', id: unb64(lock.credential!)}],
        userVerification: 'required',
        timeout: 60000,
      },
    });
    if (
      got instanceof PublicKeyCredential &&
      got.response instanceof AuthenticatorAssertionResponse &&
      (await assertionOk(got.response, challenge, lock.publicKey!))
    )
      unlock(app);
  } catch {
    // The user canceled, or the passkey is not available. The user can also use the PIN.
  }
}

/**
 * Make a passkey for the lock on this device.
 *
 * @param app - The app.
 * @returns The ID of the credential and the public key, or `null` if the
 *   browser did not give them.
 * @throws An error from the browser if it cannot make the passkey.
 */
async function makePasskey(
  app: App
): Promise<{credential: string; publicKey: string} | null> {
  const created = await navigator.credentials.create({
    publicKey: {
      rp: {name: 'Tallybound app lock'},
      user: {
        id: crypto.getRandomValues(new Uint8Array(16)),
        name: `${app.me?.username} (app lock)`,
        displayName: `${app.me?.username}, app lock on this ${deviceWord()}`,
      },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{type: 'public-key', alg: -7}],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'discouraged',
      },
      timeout: 60000,
    },
  });
  const made = created instanceof PublicKeyCredential ? created : null;
  const spki =
    made && made.response instanceof AuthenticatorAttestationResponse
      ? made.response.getPublicKey()
      : null;
  return made && spki
    ? {credential: b64(made.rawId), publicKey: b64(spki)}
    : null;
}

// --- Settings → App lock -----------------------------------------------------

const AFTER: Array<[number, string]> = [
  [1, '1 minute'],
  [5, '5 minutes'],
  [15, '15 minutes'],
  [60, '1 hour'],
];

/**
 * Show the page Settings → App lock.
 *
 * @param app - The app.
 * @returns The page.
 */
export function lockSettings(app: App): TemplateResult {
  const lock = lockSetting();
  const v = state(app);
  if (v.choosing) return choosePin(app, v.choosing);
  /**
   * Ask for the password, and then start the selection of a PIN.
   *
   * @returns The result of `app.run`.
   */
  const turnOn = () =>
    app.run(async () => {
      await call('requireReauth');
      v.choosing = {pin: ''};
    }, 'Type your password to set the app lock.');
  // The user must give the password to change how the lock opens, or when it
  // locks. The user must also give it to turn off the lock (review A.8).
  /**
   * Add or remove the passkey of the lock, after the password.
   *
   * @param on - True for face or fingerprint, false for the PIN only.
   * @returns The result of `app.run`.
   */
  const usePasskey = (on: boolean) =>
    app.run(async () => {
      if (!lock) return;
      await call('requireReauth');
      if (!on) store({...lock, credential: undefined, publicKey: undefined});
      else {
        try {
          const made = await makePasskey(app);
          if (made) store({...lock, ...made});
        } catch (e) {
          app.error = `Face or fingerprint is not available here: ${sentence(e)}`;
        }
      }
    }, 'Type your password to change how the lock opens.');
  /**
   * Change the time after which the app locks, after the password.
   *
   * @param box - The select box for the time.
   */
  const setAfter = async (box: HTMLSelectElement) => {
    const done = await app.run(async () => {
      if (!lock) return;
      await call('requireReauth');
      store({...lock, after: Number(box.value)});
    }, 'Type your password to change when it locks.');
    // If the app refused the change, show the old value again.
    if (!done && lock) box.value = String(lock.after);
  };
  /**
   * Remove the app lock, after the password.
   *
   * @returns The result of `app.run`.
   */
  const turnOff = () =>
    app.run(async () => {
      await call('requireReauth');
      store(null);
    }, 'Type your password to remove the app lock.');
  /**
   * Ask for the password, and then start the selection of a new PIN.
   *
   * @returns The result of `app.run`.
   */
  const changePin = () =>
    app.run(async () => {
      await call('requireReauth');
      v.choosing = {pin: ''};
    }, 'Type your password to change the PIN.');
  const note = html`<p class="help">The lock covers the app on this ${deviceWord()}. It does not encrypt the data on this ${deviceWord()}. The ${deviceWord()}'s own lock protects that data.</p>`;
  if (!lock) {
    return html`<h1 class="title">App lock</h1>
      <p class="lede">Cover Tallybound with a PIN, or your face or fingerprint, each time it opens and after time away. You set it on each device.</p>
      ${note}${error(app.error)}
      <button class="pill wide" ?disabled=${app.busy} @click=${turnOn}>Set an app lock</button>`;
  }
  return html`<h1 class="title">App lock</h1>
    <p class="day">Unlock with</p>
    <div class="group" role="radiogroup" aria-label="Unlock with">
      <label class="choice"><input type="radio" name="with" .checked=${!!lock.credential} @change=${() => usePasskey(true)}><i></i><b>Face or fingerprint</b><small>Through a passkey on this ${deviceWord()}. You can also use the PIN</small></label>
      <label class="choice"><input type="radio" name="with" .checked=${!lock.credential} @change=${() => usePasskey(false)}><i></i><b>PIN only</b><small>6 digits</small></label>
    </div>
    <div class="group stack">
      <div class="kv"><span>PIN</span><button class="link" ?disabled=${app.busy} @click=${changePin}>Change</button></div>
      <div class="kv"><span>Lock after</span><select aria-label="Lock after" .value=${String(lock.after)} @change=${(e: Event) => setAfter(readers.elementOf(e.target, HTMLSelectElement))}>${AFTER.map(([m, label]) => html`<option value=${m} ?selected=${lock.after === m}>${label} away</option>`)}</select></div>
    </div>
    ${note}${error(app.error)}
    <button class="pill quiet wide" ?disabled=${app.busy} @click=${turnOff}>Remove the app lock</button>`;
}

/**
 * Show the screen where the user selects a new PIN.
 *
 * The user types the PIN two times. If the two are not the same, the user
 * starts again.
 *
 * @param app - The app.
 * @param v - The state for the new PIN.
 * @returns The screen.
 */
function choosePin(app: App, v: Choosing): TemplateResult {
  /**
   * Add a digit to the PIN, or remove the last digit.
   *
   * When the PIN has 6 digits, the function keeps it as the first PIN, or
   * compares it with the first PIN. If the two are the same, the function saves
   * the lock. The new lock keeps the time and the passkey of the old lock.
   *
   * @param k - A digit, or "del" to remove the last digit.
   */
  const press = async (k: string) => {
    if (k === 'del') v.pin = v.pin.slice(0, -1);
    else if (v.pin.length < 6) v.pin += k;
    app.requestUpdate();
    if (v.pin.length < 6) return;
    if (!v.first) {
      Object.assign(v, {first: v.pin, pin: '', mismatch: false});
    } else if (v.pin !== v.first) {
      Object.assign(v, {first: undefined, pin: '', mismatch: true});
    } else {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const old = lockSetting();
      store({
        salt: b64(salt),
        hash: await pinHash(v.pin, salt),
        after: old?.after ?? 5,
        wrong: 0,
        credential: old?.credential,
        publicKey: old?.publicKey,
      });
      state(app).choosing = undefined;
    }
    app.requestUpdate();
  };
  return html`<div class="centre">
    <p class="steps">${v.first ? '2 of 2' : '1 of 2'}</p>
    <h1 class="title">${v.first ? 'Type it again' : 'Choose a PIN'}</h1>
    <p class="lede">6 digits, for this ${deviceWord()} only.</p>
    ${pad(v.pin, press)}
    ${v.mismatch ? html`<p class="error" role="alert">The two PINs did not match. Choose a PIN again.</p>` : nothing}
    <p class="stack"><button class="link" @click=${() => {
      state(app).choosing = undefined;
      app.requestUpdate();
    }}>Cancel</button></p>
  </div>`;
}
