// The Signed-in devices screen. On this screen, the user can:
// - approve a new device, with a typed code or a scanned link at /pair.
// - sign out a device.
// - report a device lost.
// - finish a sign-out or a report that stopped before the end.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {call, day, error, loadOnce, screenState, sentence} from '../util.ts';
import type {Result} from '../../tallybound.ts';
import {deviceIcon as icon, lastUsed, since} from '../words.ts';
import {codeSheet} from './settings.ts';
import * as readers from '../../check.ts';

/** A signed-in device, as the engine lists it. */
type Device = Result<'devices'>[number];
/**
 * The state of the screens: the devices, and a scanned link with the device
 * that it names.
 */
type DevicesState = {
  loaded?: number;
  devices?: Device[];
  link?: string;
  name?: string;
  done?: string;
};
const state = screenState<DevicesState>(() => ({}));

/**
 * Show the Signed-in devices screen.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function devices(app: App): TemplateResult {
  const v = state(app);
  loadOnce(v, app, () => void load(app));
  const list = v.devices ?? [];
  return html`<div class="head-row">
      <div><h1 class="title">Signed-in devices</h1><p class="lede">All the devices where you are signed in as ${app.me?.username}</p></div>
      <button class="pill" @click=${() => approveByCode(app)}>Approve a new device</button>
    </div>
    <div class="list stack">${list.map(d => row(app, d))}</div>
    ${error(app.error)}`;
}

/**
 * Load the devices again, and show them.
 *
 * If the load fails, the screen shows the error.
 *
 * @param app - The app.
 */
async function load(app: App): Promise<void> {
  try {
    state(app).devices = await call('devices');
  } catch (e) {
    app.error = sentence(e);
  }
  app.requestUpdate();
}

/**
 * Show one device, with its state and its buttons.
 *
 * @param app - The app.
 * @param d - The device.
 * @returns The row.
 */
function row(app: App, d: Device): TemplateResult {
  const meta =
    d.unfinished === 'lost'
      ? html`<span class="meta error-text">Reported lost. Not finished yet</span>`
      : d.unfinished
        ? html`<span class="meta error-text">The sign-out did not finish</span>`
        : d.unlisted
          ? html`<span class="meta error-text">In your workspaces' records, but the server did not list it. If it is not yours, report it lost</span>`
          : d.this_device
            ? html`<span class="meta">Signed in ${day(Date.parse(d.created_at ?? ''))}</span>`
            : d.waiting_since
              ? html`<span class="meta">Waiting for approval, since ${since(d.waiting_since)}</span>`
              : html`<span class="meta">${lastUsed(d.last_seen_at ?? '')}</span>`;
  const acts = d.unfinished
    ? html`<button class="link" @click=${() => (d.unfinished === 'lost' ? reportLost(app, d) : signOutDevice(app, d))}>Finish</button>`
    : d.this_device
      ? html`<span></span>`
      : html`<span class="acts"><button class="link" @click=${() => signOutDevice(app, d)}>Sign out</button>${d.waiting_since ? nothing : html`<button class="link danger" @click=${() => reportLost(app, d)}>Report lost</button>`}</span>`;
  return html`<div class="item"><span class="face device"><ib-icon name=${icon(d.name)}></ib-icon></span>
    <span><span class="what">${d.name}</span>${d.this_device ? html`<span class="tag">This one</span>` : nothing}${meta}</span>${acts}</div>`;
}

/**
 * Sign out a device, then load the devices again.
 *
 * @param app - The app.
 * @param d - The device.
 */
function signOutDevice(app: App, d: Device): void {
  void app.run(async () => {
    await call('revokeDevice', d.id, false);
    await load(app);
  }, 'Type your password to sign a device out.');
}

/**
 * Open the sheet that reports a device lost.
 *
 * @param app - The app.
 * @param d - The device.
 */
function reportLost(app: App, d: Device): void {
  app.openSheet(() => {
    /**
     * Report the device lost with the password in the form.
     *
     * Then the function loads the devices again and shows the new recovery
     * code.
     *
     * @param e - The submit event.
     * @throws Malformed if the form has no password.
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
        const code = readers.str(
          await call('revokeDevice', d.id, true, password),
          'code'
        );
        await load(app);
        app.openSheet(() =>
          codeSheet(app, code, 'Your new recovery code', true)
        );
      }, 'Type your password to report a device lost.');
    };
    return html`<h2 class="title small">Report ${d.name} lost?</h2>
      <p>tallybound signs it out immediately. tallybound also replaces your keys, and each of your workspaces gets new keys. Thus, the device cannot read the data that members add after this.</p>
      <p class="dim">What it saved before stays on it. Your other devices will ask you to unlock them again, and you will get a new recovery code.</p>
      <form @submit=${submit} novalidate>
        <div class="group"><label class="field"><span>Your password, to lock your new keys</span><input name="password" type="password" autocomplete="current-password" required autofocus></label></div>
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill danger" ?disabled=${app.busy}>${app.busy ? 'Replacing keys…' : 'Report lost and replace keys'}</button></div>
      </form>`;
  });
}

// --- Approve a new device ----------------------------------------------------

const CODE_CHARS = 24; // A pairing code of 15 bytes, in Crockford base32.

/**
 * Open the sheet that approves a new device with a typed code.
 *
 * @param app - The app.
 */
export function approveByCode(app: App): void {
  const v: {code?: string; name?: string; done?: string; error?: string} = {};
  /**
   * Keep the typed code, and find the name of the device that waits.
   *
   * The function finds the name only when the code has 24 characters, without
   * spaces and dashes. If the code changed during the request, the function
   * ignores the result.
   *
   * @param e - The input event.
   * @throws Malformed if the target of the event is not a form field.
   */
  const typed = async (e: Event) => {
    const code = readers.fieldValue(e.target);
    v.code = code;
    v.name = v.done = v.error = undefined;
    if (code.replace(/[\s-]/g, '').length === CODE_CHARS) {
      try {
        const name = await call('waitingDevice', code);
        if (v.code === code) v.name = name;
      } catch (err) {
        if (v.code === code) v.error = sentence(err);
      }
    }
    app.requestUpdate();
  };
  /**
   * Approve the device with the typed code, then load the devices again.
   *
   * @param e - The submit event.
   */
  const approve = (e: SubmitEvent) => {
    e.preventDefault();
    void app.run(async () => {
      v.done = await call('approveDevice', v.code ?? '');
      void load(app);
    }, 'Type your password to approve a new device.');
  };
  app.openSheet(() =>
    v.done
      ? html`<h2 class="title small">Approved: ${v.done}</h2>
      <p class="dim">It opens your data in a moment.</p>
      <div class="actions"><button class="pill" @click=${() => app.closeSheet()}>Done</button></div>`
      : html`<h2 class="title small">Approve a new device</h2>
      <p class="dim">Type the code shown on the new device.</p>
      <form @submit=${approve} novalidate>
        <input class="code-in long" aria-label="Code" autocomplete="off" autocapitalize="characters" spellcheck="false" required autofocus @input=${typed}>
        ${v.name ? html`<div class="matched"><span class="face device"><ib-icon name=${icon(v.name)}></ib-icon></span><p><b>${v.name}</b> is waiting.</p></div>` : nothing}
        <p class="help">If you approve it, it gets your key. It can then read everything that you can, in all your workspaces.</p>
        ${error(v.error ?? app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel <kbd>Esc</kbd></button><button class="pill" ?disabled=${!v.name || app.busy}>Approve <kbd>Enter</kbd></button></div>
      </form>`
  );
}

/**
 * Show the screen that approves a new device from a scanned link.
 *
 * The QR code of the new device opens this screen: /pair#<secret>.<key>.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function approveScanned(app: App): TemplateResult {
  const v = state(app);
  if (!v.link) {
    v.link = location.href;
    // The secret must not stay in the address bar.
    history.replaceState(null, '', '/pair');
    void call('waitingDevice', v.link).then(
      name => {
        v.name = name;
        app.requestUpdate();
      },
      (e: unknown) => {
        app.error = sentence(e);
        app.requestUpdate();
      }
    );
  }
  if (v.done) {
    return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">Approved: ${v.done}</h1>
      <p>It opens your data in a moment.</p><a class="pill quiet" href="/settings/devices">Signed-in devices</a></div>`;
  }
  /**
   * Approve the device of the scanned link.
   *
   * @returns True if the action worked, as `App.run` tells.
   */
  const approve = () =>
    app.run(async () => {
      v.done = await call('approveDevice', v.link ?? '');
    }, 'Type your password to approve a new device.');
  return html`<h1 class="title">Approve a new device?</h1>
    ${v.name ? html`<div class="list stack"><div class="item"><span class="face device"><ib-icon name=${icon(v.name)}></ib-icon></span><span><span class="what">${v.name}</span><span class="meta">Signed in as ${app.me?.username}</span></span><span></span></div></div>` : nothing}
    <p>If you approve it, it gets your key. It can then read everything that you can, in all your workspaces.</p>
    <p class="dim">Approve only a device that you hold or can see. If you did not sign in on a new device immediately before this, do not approve it. Then change your password.</p>
    ${error(app.error)}
    <button class="pill wide" ?disabled=${!v.name || app.busy} @click=${approve}>Approve</button>
    <a class="pill quiet wide" href="/">Do not approve</a>`;
}
