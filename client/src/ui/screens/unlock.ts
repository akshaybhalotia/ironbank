// The screens for a device that is signed in but locked. This occurs after a
// passkey sign-in, after a reset link, or after another device replaced the
// keys. To unlock, approve this device from a device that is unlocked, or use
// the recovery code.
import {html, nothing, type TemplateResult} from 'lit';
import {unsafeSVG} from 'lit/directives/unsafe-svg.js';
import type {App} from '../app.ts';
import {call, deviceWord, error, screenState, sentence} from '../util.ts';
import {qrSvg} from '../lazy.ts';
import {top} from './auth.ts';
import {signOut} from './sheets.ts';
import {codeGroups} from '../words.ts';
import * as readers from '../../check.ts';

/**
 * Show the unlock screen: by approval, or by recovery code at
 * `/unlock/recovery`.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function locked(app: App): TemplateResult {
  return app.path === '/unlock/recovery' ? recovery(app) : byApproval(app);
}

/**
 * Show the username of the user, with a button to sign out.
 *
 * @param app - The app.
 * @returns The line.
 */
export const signedInAs = (app: App): TemplateResult =>
  html`<span class="dim">Signed in as ${app.me?.username ?? 'you'}. <button class="link" @click=${() => signOut(app)}>Sign out</button></span>`;

/**
 * The state of the unlock by approval: the request for the pairing, and its
 * link, code and QR code after the pairing is ready.
 */
type PairingState = {
  pairing?: Promise<void>;
  link?: string;
  code?: string;
  qr?: string;
};
const state = screenState<PairingState>(() => ({}));

/**
 * Show the screen that unlocks this device by approval from an unlocked
 * device.
 *
 * The first time, the function starts the pairing.
 *
 * @param app - The app.
 * @returns The screen.
 */
function byApproval(app: App): TemplateResult {
  const v = state(app);
  const view = app.view;
  if (!v.pairing) {
    v.pairing = call('startPairing').then(
      async p => {
        Object.assign(v, p, {qr: await qrSvg(p.link)});
        app.requestUpdate();
        void poll(app, view);
      },
      (e: unknown) => {
        app.error = sentence(e);
        app.requestUpdate();
      }
    );
    if (!app.me)
      void call('whoami').then(me => {
        app.me = me;
        app.requestUpdate();
      });
  }
  return html`<div class="solo">
    ${top(signedInAs(app))}
    <h1 class="title">Unlock this ${deviceWord()}</h1>
    <p class="lede">You are signed in. To open your data here, approve this ${deviceWord()} from an unlocked device.</p>
    ${app.keysReplaced ? html`<p class="lede">Your keys were replaced from another device.</p>` : nothing}
    ${
      v.code
        ? html`<div class="pair">
      <div class="qr" role="img" aria-label="QR code for approving this ${deviceWord()}">${unsafeSVG(v.qr)}</div>
      <div>
        <p>Scan this with your phone's camera.</p>
        <p class="dim">Or, on that device, go to Settings, then Signed-in devices, then Approve a new device, and type:</p>
        <div class="code c3 flat" aria-label="Approval code">${codeGroups(v.code).map(g => html`<b>${g}</b>`)}</div>
      </div>
    </div>
    <p class="wait" role="status"><i></i>Waiting for approval</p>`
        : nothing
    }
    ${error(app.error)}
    <p class="centre"><a class="link" href="/unlock/recovery">Use your recovery code instead</a></p>
  </div>`;
}

/**
 * Ask every few seconds if another device approved this device.
 *
 * The function asks while this screen is open. It does not ask while the page
 * is hidden.
 *
 * @param app - The app.
 * @param view - The view that was open when the pairing started.
 */
async function poll(app: App, view: object): Promise<void> {
  while (app.view === view && app.status === 'locked') {
    await new Promise(r => setTimeout(r, 3000));
    if (app.view !== view || document.hidden) continue;
    try {
      if (await call('checkPairing')) return; // Unlocked. The app continues.
    } catch (e) {
      app.error = sentence(e);
      app.requestUpdate();
      return;
    }
  }
}

/**
 * Show the screen that unlocks this device with the recovery code.
 *
 * @param app - The app.
 * @returns The screen.
 */
function recovery(app: App): TemplateResult {
  /**
   * Unlock this device with the recovery code in the form.
   *
   * @param e - The submit event.
   * @throws Malformed if the form has no code.
   */
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const code = readers.str(
      new FormData(readers.elementOf(e.target, HTMLFormElement)).get('code'),
      'code'
    );
    void app.run(async () => {
      await call('unlockWithRecoveryCode', code);
    });
  };
  return html`<div class="solo">
    ${top(html`<a class="link top-link" href="/">Back</a>`)}
    <h1 class="title">Unlock with your recovery code</h1>
    <p class="lede">The 32-character code that you saved when you created your account.</p>
    <form @submit=${submit} novalidate>
      <label class="code-label">Recovery code<input class="code-in long" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" required></label>
      <p class="help">Spaces, dashes and capitals do not matter.</p>
      ${error(app.error)}
      <button class="pill wide" ?disabled=${app.busy}>${app.busy ? 'Unlocking…' : 'Unlock'}</button>
    </form>
  </div>`;
}
