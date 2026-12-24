// The app lock: an optional screen lock on this device (a 6-digit PIN, or face or fingerprint through a passkey made
// for it). It covers the app on opening and after time away. It doesn't encrypt anything: what's saved on the device
// is protected by the device's own lock, and Settings says so. After 5 wrong PINs the account password takes over.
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

/** The locked screen's state: the PIN typed so far, and how trying went. */
type Unlocking = {
  pin: string;
  triedPasskey?: boolean;
  checking?: boolean;
  wrong?: number;
  show?: boolean;
};
/** Choosing a new PIN: typed once, then again to match. */
type Choosing = {pin: string; first?: string; mismatch?: boolean};
const state = screenState<{lock?: Unlocking; choosing?: Choosing}>(() => ({}));

const MAX_WRONG = 5;

/**
 * Read the lock as this device saved it.
 *
 * @param v - The value, parsed from storage.
 * @returns The lock, or null if there's none.
 * @throws Malformed if it isn't a lock.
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

export function lockSetting(): Lock | null {
  try {
    return readLock(JSON.parse(saved.get('lock') ?? 'null'));
  } catch {
    return null;
  }
}

function store(lock: Lock | null): void {
  saved.set('lock', lock ? JSON.stringify(lock) : null);
}

// --- when it locks ---------------------------------------------------------------------------------------------------

let hiddenAt = 0;

// Locked on opening, and when the app comes back after `after` minutes away.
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

// --- the locked screen -----------------------------------------------------------------------------------------------

export function lockedScreen(app: App): TemplateResult {
  const lock = lockSetting()!;
  const s = state(app);
  const v = (s.lock ??= {pin: ''});
  if (lock.wrong >= MAX_WRONG) return passwordInstead(app, v);
  if (lock.credential && !v.triedPasskey) {
    v.triedPasskey = true;
    void passkeyUnlock(app, lock);
  }
  const press = async (k: string) => {
    if (v.checking) return; // one try at a time, each counted
    if (k === 'del') v.pin = v.pin.slice(0, -1);
    else if (v.pin.length < 6) v.pin += k;
    app.requestUpdate();
    if (v.pin.length < 6) return;
    const now = lockSetting()!;
    if (now.wrong >= MAX_WRONG) {
      app.requestUpdate(); // another tab used the last try (review A.9)
      return;
    }
    v.checking = true;
    store({...now, wrong: now.wrong + 1}); // counted before the check, and cleared if it's right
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
    <div class="solo-top"><span class="mark">ironbank</span><ib-icon name="lock"></ib-icon></div>
    <h1 class="title">Locked</h1>
    <p class="lede">Enter your PIN.</p>
    ${pad(v.pin, press, lock.credential ? () => passkeyUnlock(app, lock) : undefined)}
    ${v.wrong ? html`<p class="error" role="alert">Wrong PIN. ${v.wrong === 1 ? '1 try' : `${v.wrong} tries`} left, then your password.</p>` : nothing}
  </div>`;
}

function unlock(app: App): void {
  app.locked = false;
  state(app).lock = undefined;
  app.requestUpdate();
}

// Six dots and a number pad. Typing digits on a keyboard works too.
function pad(
  pin: string,
  press: (k: string) => unknown,
  passkey?: () => unknown
): TemplateResult {
  const typed = (e: KeyboardEvent) => {
    if (/^[0-9]$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('del');
  };
  return html`<div class="pin" role="img" aria-label="${pin.length} of 6 digits">${[...Array(6).keys()].map(i => html`<i class=${i < pin.length ? 'on' : ''}></i>`)}</div>
    <div class="keys" @keydown=${typed}>${['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(k => html`<button type="button" @click=${() => press(k)}>${k}</button>`)}
      ${passkey ? html`<button type="button" class="plain" aria-label="Use face or fingerprint" @click=${passkey}><ib-icon name="key"></ib-icon></button>` : html`<span></span>`}
      <button type="button" @click=${() => press('0')}>0</button><button type="button" class="plain" @click=${() => press('del')}>Delete</button></div>`;
}

function passwordInstead(app: App, v: Unlocking): TemplateResult {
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
      state(app).choosing = {pin: ''}; // a new PIN next; the face-or-fingerprint setting stays
      app.requestUpdate();
    });
  };
  return html`<div class="solo">
    <div class="solo-top"><span class="mark">ironbank</span><ib-icon name="lock"></ib-icon></div>
    <h1 class="title">Enter your password</h1>
    <p class="lede">That was 5 wrong PINs. Your account password unlocks the app instead.</p>
    <form @submit=${submit} novalidate>
      <div class="group"><label class="field"><span>Password for ${app.me?.username}</span><span class="line"><input name="password" type=${v.show ? 'text' : 'password'} autocomplete="current-password" required autofocus>
        ${showToggle(v, app)}</span></label></div>
      ${error(app.error)}
      <button class="pill wide" ?disabled=${app.busy}>Unlock</button>
    </form>
    <p class="note">You'll choose a new PIN next. It needs a connection to check the password.</p>
  </div>`;
}

// --- face or fingerprint: a passkey made for the lock, checked on this device ---------------------------------------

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
    // cancelled, or not available: the PIN still works
  }
}

async function makePasskey(
  app: App
): Promise<{credential: string; publicKey: string} | null> {
  const created = await navigator.credentials.create({
    publicKey: {
      rp: {name: 'ironbank app lock'},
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

// --- Settings → App lock ---------------------------------------------------------------------------------------------

const AFTER: Array<[number, string]> = [
  [1, '1 minute'],
  [5, '5 minutes'],
  [15, '15 minutes'],
  [60, '1 hour'],
];

export function lockSettings(app: App): TemplateResult {
  const lock = lockSetting();
  const v = state(app);
  if (v.choosing) return choosePin(app, v.choosing);
  const turnOn = () =>
    app.run(async () => {
      await call('requireReauth');
      v.choosing = {pin: ''};
    }, 'Turning the lock on needs your password.');
  // Changing how the lock opens, or when, needs your password, as turning it off does (review A.8).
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
          app.error = `Face or fingerprint isn't available here: ${sentence(e)}`;
        }
      }
    }, 'Changing how the lock opens needs your password.');
  const setAfter = async (box: HTMLSelectElement) => {
    const done = await app.run(async () => {
      if (!lock) return;
      await call('requireReauth');
      store({...lock, after: Number(box.value)});
    }, 'Changing when it locks needs your password.');
    if (!done && lock) box.value = String(lock.after); // refused: back to what it was
  };
  const turnOff = () =>
    app.run(async () => {
      await call('requireReauth');
      store(null);
    }, 'Turning the lock off needs your password.');
  const changePin = () =>
    app.run(async () => {
      await call('requireReauth');
      v.choosing = {pin: ''};
    }, 'Changing the PIN needs your password.');
  const note = html`<p class="help">The lock covers the app on this ${deviceWord()}. It doesn't encrypt what's saved here: that's protected by the ${deviceWord()}'s own lock.</p>`;
  if (!lock) {
    return html`<h1 class="title">App lock</h1>
      <p class="lede">Cover ironbank with a PIN, or your face or fingerprint, each time it opens and after time away. It's set on each device.</p>
      ${note}${error(app.error)}
      <button class="pill wide" ?disabled=${app.busy} @click=${turnOn}>Turn on the app lock</button>`;
  }
  return html`<h1 class="title">App lock</h1>
    <p class="day">Unlock with</p>
    <div class="group" role="radiogroup" aria-label="Unlock with">
      <label class="choice"><input type="radio" name="with" .checked=${!!lock.credential} @change=${() => usePasskey(true)}><i></i><b>Face or fingerprint</b><small>Through a passkey on this ${deviceWord()}. The PIN still works</small></label>
      <label class="choice"><input type="radio" name="with" .checked=${!lock.credential} @change=${() => usePasskey(false)}><i></i><b>PIN only</b><small>6 digits</small></label>
    </div>
    <div class="group stack">
      <div class="kv"><span>PIN</span><button class="link" ?disabled=${app.busy} @click=${changePin}>Change</button></div>
      <div class="kv"><span>Lock after</span><select aria-label="Lock after" .value=${String(lock.after)} @change=${(e: Event) => setAfter(readers.elementOf(e.target, HTMLSelectElement))}>${AFTER.map(([m, label]) => html`<option value=${m} ?selected=${lock.after === m}>${label} away</option>`)}</select></div>
    </div>
    ${note}${error(app.error)}
    <button class="pill quiet wide" ?disabled=${app.busy} @click=${turnOff}>Turn off the app lock</button>`;
}

function choosePin(app: App, v: Choosing): TemplateResult {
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
    ${v.mismatch ? html`<p class="error" role="alert">The two didn't match. Choose a PIN again.</p>` : nothing}
    <p class="stack"><button class="link" @click=${() => {
      state(app).choosing = undefined;
      app.requestUpdate();
    }}>Cancel</button></p>
  </div>`;
}
